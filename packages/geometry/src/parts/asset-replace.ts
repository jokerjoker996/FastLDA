/**
 * 用户模型替换：7 步校准、许可记录与"保留身份"的替换。
 *
 * 契约（02 §5.3 / §6.4、01 §5.6.1 的 `asset.register` + `asset.replace_component_asset`）：
 * - 替换**必须保留**：部件稳定编号、父级、`frame`、仍有效的参数链接、锚点的角色语义。
 * - 替换**禁止**：把导入模型的包围盒中心自动当安装点；把"原旋翼直径"与"导入模型直径"
 *   直接混用（需显式尺寸映射或等比缩放并记录）。
 * - **缺 `license` 字段的资产一律拒绝入库**（`LICENSE_FIELD_MISSING`），不允许"稍后补"。
 * - 缺锚点**允许保存但标 `bound=false`**（`ANCHOR_MISSING` 告警），不得静默当作装好了。
 *
 * 本文件不读文件、不算 sha256（文件字节哈希由 05 算出后传入），因此可在纯 node 直跑。
 */

import type { Vec3 } from '../shared/math.js'
import { EPS_LENGTH_MM } from '../shared/math.js'
import type { AnchorSet } from '../shared/anchors.js'
import { normalizeAnchor, validateAnchors } from '../shared/anchors.js'
import type { GeometryIssue } from '../shared/issues.js'
import { GeometryError, issue } from '../shared/issues.js'
import type { ComponentLike, MountIntent, ParamRecord, Frame } from './types.js'

// ───────────────────────────── 资产记录 ─────────────────────────────

/** `status` 是闭集且用连字符写法（与 05 §5.5 一致）。 */
export type AssetLicenseStatus = 'project-owned' | 'verified' | 'unknown' | 'restricted'

/**
 * 许可字段。02 表 5-1：01 要求"缺 `name` 或 `author` 仍视为缺许可"；
 * `project-owned` / `verified` 才允许对外 release。
 */
export interface AssetLicense {
  name?: string
  spdx?: string
  author?: string
  url?: string
  status?: AssetLicenseStatus
  redistributable?: boolean
  recordedAt?: string
}

export type SourceUnits = 'm' | 'mm' | 'cm' | 'in'

export interface AssetNormalization {
  sourceUnits: SourceUnits
  sourceUpAxis: string
  sourceForwardAxis: string
  /** mm / sourceUnit，只用于导入时归一化，**不写入 `frame.scale`**。 */
  scaleToMm: number
  rotationToDesignFrameDeg: Vec3
  measured: { bboxMm: Vec3 }
  confirmedByUser: boolean
}

export interface AssetMetrics {
  watertight: boolean
  volumeMm3: number | null
  volumeQuality: 'exact' | 'sum-of-bodies' | 'hull' | 'unavailable'
  hullVolumeMm3?: number | null
  composite?: boolean
  bodyCount?: number
  genus?: number
  nonManifoldEdgeCount?: number
  degenerateTriangleCount?: number
}

export interface AssetBinding {
  bound: boolean
  replacesTemplate: string
  keptLinks: string[]
}

export interface AssetSource {
  file: string
  format: string
  bytes: number
  sha256: string
}

export interface AssetRecord {
  schema: 'fastlda.asset/v1'
  id: string
  category: string
  source: AssetSource
  normalization: AssetNormalization
  anchors: AnchorSet
  binding: AssetBinding
  metrics?: AssetMetrics
  license: AssetLicense
}

/** 支持的文件头识别（真正的解析在 05；这里只做"是否首版可接"的判断）。 */
export const SUPPORTED_ASSET_FORMATS = ['glb', 'gltf', 'stl', 'obj'] as const
/** 首版无 OCCT 内核 → STEP 必须显式 skip，不得静默通过（06 §6.2 测试红线）。 */
export const UNSUPPORTED_ASSET_FORMATS = ['step', 'stp', 'iges', 'igs', 'sldprt'] as const

export function normalizeFormat(format: string): string {
  return format.trim().toLowerCase().replace(/^\./, '')
}

export function isFormatSupported(format: string): boolean {
  return (SUPPORTED_ASSET_FORMATS as readonly string[]).includes(normalizeFormat(format))
}

// ───────────────────────────── 许可校验 ─────────────────────────────

/** 许可字段齐全性：缺 `name`/`author` 或整个 `license` 缺失都是 error。 */
export function validateLicense(license: AssetLicense | undefined, locator = 'license'): GeometryIssue[] {
  const issues: GeometryIssue[] = []
  if (!license || typeof license !== 'object') {
    issues.push(
      issue(
        'LICENSE_FIELD_MISSING',
        'error',
        locator,
        '资产缺少 license 字段，拒绝入库：无许可字段的资产不允许进入项目（01 §5.3 / 02 §5.1）'
      )
    )
    return issues
  }
  const hasName = typeof license.name === 'string' && license.name.trim().length > 0
  const hasAuthor = typeof license.author === 'string' && license.author.trim().length > 0
  if (!hasName || !hasAuthor) {
    issues.push(
      issue(
        'LICENSE_FIELD_MISSING',
        'error',
        locator,
        `许可字段不完整：${!hasName ? '缺少 name；' : ''}${!hasAuthor ? '缺少 author；' : ''}缺任一项仍视为"缺许可"`
      )
    )
  }
  if (license.status !== undefined && !isLicenseStatus(license.status)) {
    issues.push(
      issue(
        'ASSET_LICENSE_UNKNOWN',
        'warning',
        `${locator}/status`,
        `license.status=\`${String(license.status)}\` 不在闭集 project-owned|verified|unknown|restricted 内`
      )
    )
  }
  if (license.status === 'unknown' || license.status === 'restricted') {
    issues.push(
      issue(
        'ASSET_LICENSE_UNKNOWN',
        'warning',
        `${locator}/status`,
        '来源不详/受限资产：允许本地使用，但默认不随项目包分发，且导出包清单必须列告警'
      )
    )
  }
  return issues
}

function isLicenseStatus(value: string): value is AssetLicenseStatus {
  return value === 'project-owned' || value === 'verified' || value === 'unknown' || value === 'restricted'
}

// ───────────────────────────── 校准 ─────────────────────────────

export interface CalibrationInput {
  format: string
  bytes: number
  /** 原始单位下的包围盒尺寸；未知时传 `null`（第 3 步要求用户指定单位或已知尺寸）。 */
  bboxSizeMm: Vec3 | null
  declaredUnits?: SourceUnits
  /** 用户给出的"这上面某个特征是 X mm"（第 3 步的替代输入）。 */
  knownDimension?: { axis: 0 | 1 | 2; valueMm: number; measuredValue: number }
}

export interface CalibrationProbe {
  format: string
  supported: boolean
  /** 探测到的单位；未声明时为 `null`（**不允许"未知"直接入库**）。 */
  units: SourceUnits | null
  /** 无法从文件头判定轴系，必须由用户在六视图里选（第 4 步）。 */
  upAxis: string | null
  forwardAxis: string | null
  bboxSizeMm: Vec3 | null
  /** 网格有效性由 05 检查；本包不做文件解析，因此返回 `null` 而非猜。 */
  watertight: boolean | null
  suggestedScaleToMm: number | null
}

export interface CalibrationPlan {
  probe: CalibrationProbe
  /** 7 步流程的当前建议动作（中文，直接显示在面板上）。 */
  suggestedSteps: string[]
  issues: GeometryIssue[]
}

export interface CalibrationPlan {
  probe: CalibrationProbe
  /** 7 步流程的当前建议动作（中文，直接显示在面板上）。 */
  suggestedSteps: string[]
  issues: GeometryIssue[]
}

/**
 * 第 1–4 步的规划：识别格式、给出单位/轴系待确认项，并在用户给出已知尺寸时反推 `scaleToMm`。
 *
 * **注意（AC-17 单一换算点护栏）**：本函数**不含任何单位换算常量**（没有 `mm/unit` 查表，
 * 也没有 `×1000` 之类算式）。`sourceUnits → mm` 的换算常量属于 05 的
 * `src/exchange/unitAxes.ts`，本包只记录用户声明的单位与由已知尺寸反推出的比例，
 * 真正的换算由 05 单点执行。
 */
export function planCalibration(input: CalibrationInput): CalibrationPlan {
  const format = normalizeFormat(input.format)
  const supported = isFormatSupported(format)
  const issues: GeometryIssue[] = []
  const suggestedSteps: string[] = []

  if (!supported) {
    issues.push(
      issue(
        'ASSET_FORMAT_UNSUPPORTED',
        'error',
        'source/format',
        `格式 \`${format}\` 在首版不可直接导入（STEP/IGES/SLDPRT 需要 OCCT 内核）；该用例必须显式 skip，不得静默通过`
      )
    )
  }
  if (input.bytes <= 0) {
    issues.push(issue('ASSET_FORMAT_UNSUPPORTED', 'error', 'source/bytes', '文件字节数为 0，拒绝导入'))
  }

  const units = input.declaredUnits ?? null
  if (!units) {
    issues.push(
      issue(
        'CALIBRATION_UNITS_MISSING',
        'error',
        'normalization/sourceUnits',
        '无法从文件头确定单位：必须在第 3 步由用户指定单位或给出一个已知尺寸（STL 无单位，不接受按文件名猜）'
      )
    )
  }

  // 只从"已知尺寸 / 实测值"反推比例；声明单位到 mm 的换算由 05 的 unitAxes 单点负责。
  let suggestedScaleToMm: number | null = null
  if (input.knownDimension && input.knownDimension.measuredValue > EPS_LENGTH_MM) {
    suggestedScaleToMm = deriveScaleToMm(input.knownDimension.valueMm, input.knownDimension.measuredValue)
    if (suggestedScaleToMm === null) {
      issues.push(
        issue('MEASURED_DIMENSION_MISMATCH', 'error', 'normalization/scaleToMm', '已知尺寸无效，无法反推缩放')
      )
    }
  }

  suggestedSteps.push(
    '① 选型：确认部件用途（旋翼/电机/桨毂/机臂/机身…），系统不按文件名猜类型',
    '② 检查：确认三角网格有效性、法向朝向、非流形与零体积警告（由 05 的网格检查给出）',
    '③ 单位：确认 sourceUnits，或给出一个已知尺寸反推 scaleToMm（单位换算常量只在 05 的 unitAxes 里）',
    '④ 轴系：在六视图缩略里选 +Up 轴与 +Forward 轴（未确认前不生成资产）',
    '⑤ 锚点：在视口拾取 mount.position/direction，旋转类还需 shaft',
    '⑥ 预览叠合：叠加在原标准件位置，核对尺寸差与姿态差',
    '⑦ 入库替换：写资产记录（含 sha256/许可/校准）→ 发 asset.replace_component_asset'
  )

  return {
    probe: {
      format,
      supported,
      units,
      upAxis: null,
      forwardAxis: null,
      bboxSizeMm: input.bboxSizeMm,
      watertight: null,
      suggestedScaleToMm
    },
    suggestedSteps,
    issues
  }
}

/** 归一化校验：单位必填、缩放为正、`bbox` 非零、用户已确认。 */
export function validateNormalization(normalization: AssetNormalization | undefined): GeometryIssue[] {
  const issues: GeometryIssue[] = []
  if (!normalization || typeof normalization !== 'object') {
    issues.push(issue('CALIBRATION_UNITS_MISSING', 'error', 'normalization', '缺少 normalization 记录：单位/轴系无法追溯'))
    return issues
  }
  if (!normalization.sourceUnits) {
    issues.push(issue('CALIBRATION_UNITS_MISSING', 'error', 'normalization/sourceUnits', 'sourceUnits 必填，不允许"未知"直接入库'))
  }
  if (!normalization.sourceUpAxis) {
    issues.push(issue('CALIBRATION_UNITS_MISSING', 'error', 'normalization/sourceUpAxis', 'sourceUpAxis 必填（GLB 一般为 +Y）'))
  }
  if (!(normalization.scaleToMm > 0) || !Number.isFinite(normalization.scaleToMm)) {
    issues.push(
      issue('CALIBRATION_NON_UNIFORM', 'error', 'normalization/scaleToMm', `scaleToMm 必须为正的有限值，收到 ${normalization.scaleToMm}`)
    )
  }
  if (!normalization.confirmedByUser) {
    issues.push(
      issue('CALIBRATION_UNCONFIRMED', 'error', 'normalization/confirmedByUser', '用户尚未确认校准结果，不允许入库')
    )
  }
  const bbox = normalization.measured?.bboxMm
  if (!bbox || !(bbox[0] > 0) || !(bbox[1] > 0) || !(bbox[2] > 0)) {
    issues.push(
      issue('CALIBRATION_UNCONFIRMED', 'error', 'normalization/measured/bboxMm', 'measured.bboxMm 必须三向为正，用于尺寸差核对')
    )
  }
  return issues
}

// ───────────────────────────── 入库与替换 ─────────────────────────────

export interface BuildAssetResult {
  asset: AssetRecord
  issues: GeometryIssue[]
}

/**
 * 第 7 步：把校准结果固化成 `fastlda.asset/v1`。
 * **缺许可字段直接抛 `GeometryError`**：不允许产生"半成品资产"（AC-12）。
 */
export function buildAsset(record: AssetRecord, options: { requiredAnchors?: readonly string[] } = {}): BuildAssetResult {
  const issues: GeometryIssue[] = []
  issues.push(...validateLicense(record.license))
  issues.push(...validateNormalization(record.normalization))

  if (!isFormatSupported(record.source.format)) {
    issues.push(
      issue('ASSET_FORMAT_UNSUPPORTED', 'error', 'source/format', `格式 \`${record.source.format}\` 首版不可接`)
    )
  }
  if (!record.source.sha256 || record.source.sha256.trim().length === 0) {
    issues.push(issue('CALIBRATION_UNCONFIRMED', 'error', 'source/sha256', '缺少文件哈希：无法做"项目锁版本"与重复导入检测'))
  }

  const normalizedAnchors: AnchorSet = {}
  const anchorIssues: GeometryIssue[] = []
  for (const [name, raw] of Object.entries(record.anchors ?? {})) {
    const normalized = normalizeAnchor(raw)
    if (!normalized) {
      anchorIssues.push(issue('ANCHOR_MISSING', 'warning', `anchors/${name}`, `锚点 \`${name}\` 结构无法解析，已忽略`))
      continue
    }
    normalizedAnchors[name] = normalized
  }
  issues.push(...anchorIssues)

  const required = options.requiredAnchors ?? ['mount']
  const missing = required.filter((name) => !normalizedAnchors[name])
  if (missing.length > 0) {
    issues.push(
      issue(
        'ANCHOR_MISSING',
        'warning',
        `anchors`,
        `缺少必需锚点 ${missing.map((n) => `\`${n}\``).join(', ')}：允许保存但必须标 bound=false，不得静默当作装好`
      )
    )
  }
  issues.push(...validateAnchors(normalizedAnchors, [], 'anchors'))

  const hasBlocking = issues.some((i) => i.severity === 'error')
  if (hasBlocking) {
    const first = issues.find((i) => i.severity === 'error') as GeometryIssue
    throw new GeometryError(first.code, first.detail, issues, first.locator ?? '')
  }

  const asset: AssetRecord = {
    ...record,
    anchors: normalizedAnchors,
    binding: {
      bound: missing.length === 0,
      replacesTemplate: record.binding?.replacesTemplate ?? '',
      keptLinks: record.binding?.keptLinks ?? []
    }
  }
  return { asset, issues }
}

export interface ReplaceOptions {
  /** 用户重新绑定锚点后由命令一起写入的安装意图。 */
  mount?: MountIntent
  /** 替换后仍然有效的参数链接键（由 core 从 `links` 里算出后传入）。 */
  keptLinks?: readonly string[]
  requiredAnchors?: readonly string[]
}

export interface ReplaceResult {
  component: ComponentLike
  assetId: string
  /** 替换后是否已绑定安装点；`false` 时界面必须显式提示。 */
  bound: boolean
  issues: GeometryIssue[]
}

/**
 * `asset.replace_component_asset` 的几何侧纯函数：
 * 只改 `assetId` 与 `mount`，**不动** `id` / `parentId` / `frame` / `params`。
 * 这样撤销一次（逆补丁）就能完整回到"原标准模板"，不需要额外的 `originalAssetId` 字段。
 */
export function replaceComponentAsset(
  component: ComponentLike,
  asset: AssetRecord,
  options: ReplaceOptions = {}
): ReplaceResult {
  const issues: GeometryIssue[] = []
  const required = options.requiredAnchors ?? ['mount']
  const missing = required.filter((name) => !asset.anchors || !asset.anchors[name])
  const bound = missing.length === 0
  if (!bound) {
    issues.push(
      issue(
        'ANCHOR_MISSING',
        'warning',
        `component/${component.id}/mount`,
        `替换资产缺少锚点 ${missing.map((n) => `\`${n}\``).join(', ')}，部件标为"未绑定"`
      )
    )
  }

  const mount: MountIntent = {
    ...(component.mount ?? {}),
    ...(options.mount ?? {}),
    unbound: !bound
  }

  const next: ComponentLike = {
    ...component,
    assetId: asset.id,
    mount,
    geometry: {
      // 模板身份保留：撤销替换后仍能按标准模板重建（AC-11）。
      templateId: component.geometry?.templateId ?? '',
      generatorVersion: component.geometry?.generatorVersion ?? ''
    }
  }

  return { component: next, assetId: asset.id, bound, issues }
}

/** `revert_component_to_template` 的几何侧：清掉 `assetId` 与"未绑定"标记，其余原样保留。 */
export function revertComponentToTemplate(component: ComponentLike): ComponentLike {
  const next: ComponentLike = { ...component }
  delete (next as { assetId?: string }).assetId
  if (next.mount) {
    const mount: MountIntent = { ...next.mount }
    delete mount.unbound
    next.mount = mount
  }
  return next
}

/** 由"已知尺寸 + 实测值"反推缩放（AC-09：用户给出"定子直径 28.4 mm"）。 */
export function deriveScaleToMm(knownDimensionMm: number, measuredValue: number): number | null {
  if (!(knownDimensionMm > 0) || !(measuredValue > EPS_LENGTH_MM)) return null
  return knownDimensionMm / measuredValue
}

/** 尺寸差核对：替换后世界坐标与父级不变（误差 <0.1 mm 属 05 的验收项）。 */
export function bboxSizeDifference(before: Vec3, after: Vec3): Vec3 {
  return [after[0] - before[0], after[1] - before[1], after[2] - before[2]]
}

/** `ComponentLike.frame` 的只读快照（替换必须保留它；此处仅供测试断言）。 */
export function frameSnapshot(frame: Frame): string {
  return JSON.stringify({
    position: frame.position,
    rotationDeg: frame.rotationDeg,
    scale: frame.scale ?? null
  })
}

/** 参数键集合快照（用于断言"替换不改 params"）。 */
export function paramsKeys(params: ParamRecord): string[] {
  return Object.keys(params).sort()
}
