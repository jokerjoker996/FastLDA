/**
 * 校验上下文装配：把设计文档摊平成"可判定的部件视图"（05 §5.5）。
 *
 * 关键约定（不可让步）：
 * - **只用文档里声明的值 + 02 提供的测量值**；缺失就降级/跳过，**绝不从网格反推转轴**；
 * - 锚点两种落盘形态都读（`Vec3` / `{position,direction,role}`），归一化后只认一种；
 * - 世界变换沿父链合成（`R = Rz·Ry·Rx`），与 `math/transform` 同一套公式。
 */

import { asFiniteNumber, asVec3, isRecord, type PlainRecord } from '../util/guards'
import {
  composeAffine,
  rotationMatrixFromEulerDeg,
  type Aabb,
  type Affine,
  type Vec3
} from '../math/transform'
import type {
  AnchorMap,
  FastLDADocument,
  NormalizedAnchors,
  PartAsset,
  PartMetrics
} from '../design/types'
import { ROTATING_TYPES } from '../design/types'

export type SpinAxisSource = 'metrics' | 'component-anchor' | 'asset' | 'params' | 'default-z' | 'missing'

export interface ComponentView {
  id: string
  type: string
  name: string
  parentId: string | null
  position: Vec3
  rotationDeg: Vec3
  params: PlainRecord
  assetId?: string
  asset?: PartAsset
  mount?: {
    parentAnchor?: string
    ownAnchor?: string
    mode?: 'free' | 'anchored'
    toleranceMm?: number
    unbound?: boolean
  }
  anchors: NormalizedAnchors
  /** 转轴：**只认声明值**；缺失时为 undefined（由 CHK-AXIS-03 报出） */
  spinAxis?: Vec3
  spinAxisSource: SpinAxisSource
  bboxMm?: Aabb
  tipPathRadiusMm?: number
  metrics?: PartMetrics
  world: Affine
}

export interface ValidationModel {
  document: FastLDADocument
  components: ComponentView[]
  byId: Map<string, ComponentView>
  /** 引用完整性问题的部件/资产编号（例如父级缺失、资产缺失） */
  missingParents: string[]
  missingAssets: string[]
  /** 文档级别的单位问题（CHK-UNIT-00） */
  unitIssues: string[]
}

const DEFAULT_SPIN_AXIS: Vec3 = [0, 0, 1]

/** 锚点归一化：兼容 `Vec3` 与 `{position,direction,role}`（05 §5.5 第 5 条：数据不丢）。 */
export function normalizeAnchors(input: AnchorMap | undefined): NormalizedAnchors {
  const out: NormalizedAnchors = {}
  if (!input) return out
  for (const [key, value] of Object.entries(input)) {
    if (Array.isArray(value)) {
      const position = asVec3(value)
      if (position) out[key] = { position }
      continue
    }
    if (isRecord(value)) {
      const position = asVec3(value['position'])
      if (!position) continue
      const direction = asVec3(value['direction'])
      const role = typeof value['role'] === 'string' ? (value['role'] as string) : undefined
      out[key] = {
        position,
        ...(direction === undefined ? {} : { direction }),
        ...(role === undefined ? {} : { role })
      }
    }
  }
  return out
}

function asAabb(value: unknown): Aabb | undefined {
  if (!Array.isArray(value) || value.length !== 6) return undefined
  const numbers = value.map((item) => (typeof item === 'number' && Number.isFinite(item) ? item : NaN))
  if (numbers.some((item) => Number.isNaN(item))) return undefined
  return numbers as unknown as Aabb
}

function paramNumber(params: PlainRecord, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = params[key]
    const number = asFiniteNumber(value)
    if (number !== undefined && number > 0) return number
  }
  return undefined
}

/** 装配校验模型：一次遍历父链，避免每条规则都重算世界矩阵。 */
export function buildValidationModel(
  document: FastLDADocument,
  metrics: Record<string, PartMetrics> | undefined
): ValidationModel {
  const componentsRaw = isRecord((document as { components?: unknown }).components)
    ? ((document as { components: Record<string, unknown> }).components as Record<string, unknown>)
    : {}
  const assetsRaw = isRecord((document as { assets?: unknown }).assets)
    ? ((document as { assets: Record<string, unknown> }).assets as Record<string, unknown>)
    : {}

  const missingParents: string[] = []
  const missingAssets: string[] = []
  const unitIssues: string[] = []

  const units = isRecord((document as { units?: unknown }).units)
    ? ((document as { units: PlainRecord }).units as PlainRecord)
    : {}
  if (units['length'] !== 'mm') unitIssues.push(`units.length=${String(units['length'])}`)

  const byId = new Map<string, ComponentView>()
  const rawParents = new Map<string, string | null>()

  for (const [id, value] of Object.entries(componentsRaw)) {
    if (!isRecord(value)) continue
    // 结构与语义校验已在 `design/validate-document.ts` 做过；这里只做**只读投影**，
    // 因此统一从原始对象（PlainRecord）取字段，不再对 `Component` 做二次窄化转型。
    const rawComponent: PlainRecord = value
    const frame = isRecord(rawComponent['frame']) ? (rawComponent['frame'] as PlainRecord) : {}
    const position = asVec3(frame['position']) ?? [0, 0, 0]
    const rotationDeg = asVec3(frame['rotationDeg']) ?? [0, 0, 0]
    const params = isRecord(rawComponent['params']) ? (rawComponent['params'] as PlainRecord) : {}
    const rawAssetId = rawComponent['assetId']
    const assetId = typeof rawAssetId === 'string' ? rawAssetId : undefined
    const asset = assetId && isRecord(assetsRaw[assetId]) ? (assetsRaw[assetId] as unknown as PartAsset) : undefined
    if (assetId && !asset) missingAssets.push(assetId)

    const metric = metrics?.[id]
    const anchorSource: AnchorMap | undefined = metric?.anchors ?? asset?.anchors
    const anchors = normalizeAnchors(anchorSource)

    // 转轴：只认声明值（05 §5.5 第 2 条）。顺序：测量 > 部件锚点 > 资产 > 参数 > 默认 +Z（并记录来源）
    let spinAxis: Vec3 | undefined
    let spinAxisSource: SpinAxisSource = 'missing'
    const fromMetrics = asVec3(metric?.spinAxis)
    if (fromMetrics) {
      spinAxis = fromMetrics
      spinAxisSource = 'metrics'
    } else if (anchors['shaft']?.direction) {
      spinAxis = anchors['shaft'].direction
      spinAxisSource = 'component-anchor'
    } else if (asVec3(asset?.spinAxis)) {
      spinAxis = asVec3(asset?.spinAxis)
      spinAxisSource = 'asset'
    } else if (asVec3(params['spinAxis'])) {
      spinAxis = asVec3(params['spinAxis'])
      spinAxisSource = 'params'
    }

    const mountRaw = isRecord(rawComponent['mount']) ? (rawComponent['mount'] as PlainRecord) : undefined
    const mount = mountRaw
      ? {
          ...(typeof mountRaw['parentAnchor'] === 'string' ? { parentAnchor: mountRaw['parentAnchor'] as string } : {}),
          ...(typeof mountRaw['ownAnchor'] === 'string' ? { ownAnchor: mountRaw['ownAnchor'] as string } : {}),
          ...(mountRaw['mode'] === 'free' || mountRaw['mode'] === 'anchored'
            ? { mode: mountRaw['mode'] as 'free' | 'anchored' }
            : {}),
          ...(asFiniteNumber(mountRaw['toleranceMm']) === undefined
            ? {}
            : { toleranceMm: asFiniteNumber(mountRaw['toleranceMm']) as number }),
          ...(mountRaw['unbound'] === true ? { unbound: true } : {})
        }
      : undefined

    const rawType = rawComponent['type']
    const rawName = rawComponent['name']
    const rawParentId = rawComponent['parentId']
    const view: ComponentView = {
      id,
      type: typeof rawType === 'string' ? rawType : 'misc',
      name: typeof rawName === 'string' ? rawName : id,
      parentId: typeof rawParentId === 'string' ? rawParentId : null,
      position,
      rotationDeg,
      params,
      ...(assetId === undefined ? {} : { assetId }),
      ...(asset === undefined ? {} : { asset }),
      ...(mount === undefined ? {} : { mount }),
      anchors,
      ...(spinAxis === undefined ? {} : { spinAxis }),
      spinAxisSource,
      ...(asAabb(metric?.bboxAabbMm) === undefined ? {} : { bboxMm: asAabb(metric?.bboxAabbMm) }),
      ...(metric?.tipPathRadiusMm === undefined
        ? {}
        : { tipPathRadiusMm: metric.tipPathRadiusMm > 0 ? metric.tipPathRadiusMm : undefined }),
      ...(metric === undefined ? {} : { metrics: metric }),
      world: { rotation: rotationMatrixFromEulerDeg(rotationDeg), translation: position }
    }
    if (view.parentId && !componentsRaw[view.parentId]) missingParents.push(id)
    byId.set(id, view)
    rawParents.set(id, view.parentId)
  }

  // 世界变换：沿父链合成（含环保护）
  for (const view of byId.values()) {
    const chain: ComponentView[] = []
    const seen = new Set<string>([view.id])
    let cursor = view.parentId
    while (cursor) {
      if (seen.has(cursor)) break
      const parent = byId.get(cursor)
      if (!parent) break
      chain.unshift(parent)
      seen.add(cursor)
      cursor = parent.parentId
    }
    let world: Affine = { rotation: rotationMatrixFromEulerDeg(view.rotationDeg), translation: view.position }
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      const parent = chain[index] as ComponentView
      const parentAffine: Affine = {
        rotation: rotationMatrixFromEulerDeg(parent.rotationDeg),
        translation: parent.position
      }
      world = composeAffine(parentAffine, world)
    }
    view.world = world
  }

  return {
    document,
    components: [...byId.values()],
    byId,
    missingParents,
    missingAssets,
    unitIssues
  }
}

/** 旋转类部件判定（rotor/prop/duct）。 */
export function isRotating(view: ComponentView): boolean {
  return (ROTATING_TYPES as readonly string[]).includes(view.type)
}

/** 是否已绑定安装（`mount.unbound === true` 表示未绑定）。 */
export function isBound(view: ComponentView): boolean {
  return view.mount?.unbound !== true
}

/**
 * 桨盘半径：优先用 02 的 `tipPathRadiusMm`（05 §5.5 第 1 条明确**不用** diameter/2 另算），
 * 缺失时退回 `params.diameter / 2` 并标注来源（供报告里说明证据级别）。
 */
export function discRadius(view: ComponentView): { radiusMm: number; source: 'tipPathRadius' | 'params.diameter' } | null {
  if (view.tipPathRadiusMm !== undefined && view.tipPathRadiusMm > 0) {
    return { radiusMm: view.tipPathRadiusMm, source: 'tipPathRadius' }
  }
  const diameter = paramNumber(view.params, ['diameter', 'rotorDiameterMm', 'discDiameter', 'propDiameter'])
  if (diameter !== undefined) return { radiusMm: diameter / 2, source: 'params.diameter' }
  return null
}

/** 桨盘法向：声明轴归一化；缺失时用 +Z 并标注 'default-z'（**不因此判通过**）。 */
export function discNormal(view: ComponentView): { normal: Vec3; source: SpinAxisSource } {
  const axis = view.spinAxis
  if (!axis) return { normal: DEFAULT_SPIN_AXIS, source: 'default-z' }
  const length = Math.hypot(axis[0], axis[1], axis[2])
  if (!Number.isFinite(length) || length <= 1e-12) return { normal: DEFAULT_SPIN_AXIS, source: 'default-z' }
  return {
    normal: [axis[0] / length, axis[1] / length, axis[2] / length],
    source: view.spinAxisSource
  }
}

/**
 * 涵道内半径：**优先消费 02 `measurePart` 的 `innerRadiusMm`**（05 §5.5 第 1 条：
 * 只消费几何侧的标准化输出，不另设第二套读取路径）。
 *
 * 02 明确"只有 duct 有值，其余为 null"：为 null 时**不得**退回 `params` 去猜——
 * 猜出来的间隙比会让 `CHK-DUCT-01` 变成假结论。因此：
 * - `innerRadiusMm` 是有限正数 → 用它；
 * - `innerRadiusMm === null` → 直接返回 null（由规则降级为"未计算"）；
 * - 没有 `innerRadiusMm` 字段（旧数据/未接几何）→ 才退回参数，并在报告里标注证据级别。
 */
export function ductInnerRadius(view: ComponentView): number | null {
  const measured = view.metrics?.innerRadiusMm
  if (typeof measured === 'number') {
    return Number.isFinite(measured) && measured > 0 ? measured : null
  }
  if (measured === null) return null
  const radius = paramNumber(view.params, ['innerRadius', 'ductInnerRadius', 'ductInnerRadiusMm'])
  if (radius !== undefined) return radius
  const diameter = paramNumber(view.params, ['innerDiameter', 'ductInnerDiameter', 'ductInnerDiameterMm'])
  if (diameter !== undefined) return diameter / 2
  return null
}

/** 涵道内半径是否来自几何测量（决定报告 `evidenceLevel`）。 */
export function ductInnerRadiusFromMetrics(view: ComponentView): boolean {
  const measured = view.metrics?.innerRadiusMm
  return typeof measured === 'number' && Number.isFinite(measured) && measured > 0
}

export function paramNumberOrUndefined(params: PlainRecord, key: string): number | undefined {
  return asFiniteNumber(params[key])
}
