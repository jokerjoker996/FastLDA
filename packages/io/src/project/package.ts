/**
 * 项目包（`fastlda.project/v1`，ZIP + `meta.json` 清单）。
 *
 * **布局决策（与 06 §5.5③ 对齐，同时满足 05 §5.7B 的清单要求）**：
 * 包内只有 06 规定的六项 —— `design.json`、`meta.json`、`ui.json`、`assets/**`、
 * `preview.png`、`LICENSE-THIRD-PARTY.txt`。05 要求"必须有清单"，因此**清单放在
 * `meta.json` 里**（`fileList[{path,bytes,sha256}]`），而不是再加一个 `manifest.json`
 * ——06 的验收里"包内出现未知条目即失败"，两处要求只能这样同时满足。
 *
 * 安全与不变量（05 §5.7 B、AC-03/08/09、06 A21）：
 * - 解包侧拒绝绝对路径 / `..` / 反斜杠 / 符号链接 / 不支持的压缩方法；
 * - 单项 ≤ 50 MB、总量 ≤ 1 GB、条目数有上限（防 zip-bomb）；
 * - 逐文件 sha256 校验（**内容级**，不是"文件在就算过"）；
 * - 许可门禁：不可再分发资产在"对外分享"包里必须阻断（CHK-LIC-01）。
 *
 * 本模块是**纯函数**：不写盘、不读时钟。写盘由主进程的原子协议负责。
 */

import { PROJECT_ENTRY as CONTRACT_PROJECT_ENTRY, PROJECT_META_SCHEMA } from '@fastlda/contracts'
import { utf8Decode, utf8Encode } from '../util/bytes'
import { stableJsonText } from '../util/canonical-json'
import { sha256Digest } from '../util/sha256'
import { readZip, writeZip, type ZipReadLimits, type ZipEntryInput } from '../util/zip'
import { isRecord } from '../util/guards'
import { parseDesign, serializeDesign, type ParsedDesign } from '../design/codec'
import type { FastLDADocument } from '../design/types'

/**
 * 包家族标识。**条目名与 meta 家族以 `@fastlda/contracts` 为唯一真相**
 * （`PROJECT_ENTRY` / `PROJECT_META_SCHEMA`），本领域只负责校验与读写实现，
 * 不另立一套文件名（否则会出现"core 写 design.json、io 读 design_v1.json"这类分叉）。
 */
export const PROJECT_PACKAGE_SCHEMA = 'fastlda.project/v1'
export const PROJECT_FORMAT_VERSION = 1
export const PROJECT_PACKAGE_EXTENSION = '.fastlda'

/** 包内必需/允许的路径（白名单：其它条目一律视为损坏包） */
export const PROJECT_ENTRY = {
  design: CONTRACT_PROJECT_ENTRY.design,
  meta: CONTRACT_PROJECT_ENTRY.meta,
  ui: CONTRACT_PROJECT_ENTRY.ui,
  preview: CONTRACT_PROJECT_ENTRY.preview,
  license: CONTRACT_PROJECT_ENTRY.licenses,
  assetsPrefix: CONTRACT_PROJECT_ENTRY.assetsDir
} as const

export interface ProjectFileEntry {
  path: string
  bytes: number
  /** `sha256:<hex>` */
  sha256: string
}

export interface ProjectAssetLicense {
  assetId: string
  name?: string
  spdx?: string
  status?: string
  redistributable?: boolean
}

export interface ProjectMeta {
  /** meta.json 家族（权威常量在 `@fastlda/contracts` 的 `PROJECT_META_SCHEMA`） */
  schema: typeof PROJECT_META_SCHEMA
  /** 包家族标识（本领域定义，便于将来区分打包格式） */
  packageSchema: typeof PROJECT_PACKAGE_SCHEMA
  formatVersion: number
  projectName: string
  appVersion?: string
  generatedAt?: string
  /**
   * 快照绑定（05 §5.2 / 06 A21）：
   * - `contentHash` = **本领域**算的 `sha256:<hex>`，覆盖 `design.json` 的**逐字节内容**（可验证）；
   * - `docHash` = 调用方（`@fastlda/core`）的 `fnv1a64Hex` 指纹，**不透明透传**，本领域既不生成也不改写。
   * 两者语义不同，字段名必须分开（核心契约 2026 明确）。
   */
  snapshot: { revision: number; contentHash: string; docHash?: string }
  /** 压缩包内主文档路径（固定 design.json，留字段便于将来兼容） */
  entry: string
  fileList: ProjectFileEntry[]
  assetLicenses: ProjectAssetLicense[]
  /** 分享意图：true 时许可门禁升级为阻断 */
  shareable: boolean
  /** 显式声明：项目包内不含任何密钥/服务配置（05 §4.3） */
  secretsIncluded: false
  /** 是否包含可丢弃的会话状态 */
  includesUiState: boolean
  notes: string[]
}

export interface ProjectPackageInput {
  document: FastLDADocument
  /** 包内资产：相对路径（`assets/xxx.glb`）→ 字节 */
  assets?: Record<string, Uint8Array>
  previewPng?: Uint8Array
  /** 会话状态（可丢弃；写入失败/损坏都不得阻塞打开） */
  uiState?: unknown
  /** 第三方许可文本（覆盖包内资产与 CC-BY 署名，06 R33） */
  licenseText?: string
  revision: number
  appVersion?: string
  /** ISO 时间（注入） */
  generatedAt?: string
  shareable?: boolean
  assetHashes?: Record<string, string>
  /** 调用方（core）算好的 `docHash` 指纹；给了就写进清单，**本领域不改写** */
  docHash?: string
}

export interface ProjectPackageIssue {
  code: string
  message: string
  path?: string
  ruleId?: string
}

export interface ProjectPackageResult {
  bytes: Uint8Array
  meta: ProjectMeta
  /** `design.json` 的逐字节 sha256（`sha256:<hex>`） */
  contentHash: string
  /** 调用方提供的 core 指纹（透传，可能缺省） */
  docHash?: string
  /** 非阻断提示（许可告警、转轴未校准等） */
  warnings: ProjectPackageIssue[]
}

export type BuildProjectPackageOutcome =
  | { ok: true; value: ProjectPackageResult }
  | { ok: false; issues: ProjectPackageIssue[] }

/** 资产许可是否允许再分发（05 §5.5 第 6 条 / CHK-LIC-01）。 */
export function isAssetRestricted(asset: unknown): boolean {
  if (!isRecord(asset)) return false
  const license = asset['license']
  if (!isRecord(license)) return true
  const status = license['status']
  const redistributable = license['redistributable']
  if (redistributable === false) return true
  return status === 'unknown' || status === 'restricted'
}

function packageAssetLicenses(document: FastLDADocument): ProjectAssetLicense[] {
  const assets = isRecord((document as { assets?: unknown }).assets)
    ? ((document as { assets: Record<string, unknown> }).assets as Record<string, unknown>)
    : {}
  return Object.entries(assets).map(([assetId, raw]) => {
    const license = isRecord(raw) && isRecord(raw['license']) ? raw['license'] : {}
    return {
      assetId,
      ...(typeof license['name'] === 'string' ? { name: license['name'] as string } : {}),
      ...(typeof license['spdx'] === 'string' ? { spdx: license['spdx'] as string } : {}),
      ...(typeof license['status'] === 'string' ? { status: license['status'] as string } : {}),
      ...(typeof license['redistributable'] === 'boolean'
        ? { redistributable: license['redistributable'] as boolean }
        : {})
    }
  })
}

function isAllowedEntryPath(path: string): boolean {
  if (path === PROJECT_ENTRY.design || path === PROJECT_ENTRY.meta) return true
  if (path === PROJECT_ENTRY.ui || path === PROJECT_ENTRY.preview) return true
  if (path === PROJECT_ENTRY.license) return true
  if (path.startsWith(PROJECT_ENTRY.assetsPrefix) && path.length > PROJECT_ENTRY.assetsPrefix.length) return true
  return false
}

/** 构建项目包（纯内存）。失败返回结构化 issues，**不产出半成品**。 */
export function buildProjectPackage(input: ProjectPackageInput): BuildProjectPackageOutcome {
  const issues: ProjectPackageIssue[] = []
  const warnings: ProjectPackageIssue[] = []
  const shareable = input.shareable === true

  const serialized = serializeDesign(input.document)
  // `contentHash` = 真正写进包里的 design.json 字节的 sha256（可回读验证）
  const designBytes = utf8Encode(serialized.text)
  const contentHash = sha256Digest(designBytes)
  const computedRevision = (input.document as { revision?: unknown }).revision
  if (typeof computedRevision === 'number' && computedRevision !== input.revision) {
    issues.push({
      code: 'E_REVISION_CONFLICT',
      message: `文档 revision ${computedRevision} 与打包声明 ${input.revision} 不一致（快照不是同一版本）`
    })
  }

  // 许可门禁（先判，避免"包写出来才发现不可分享"）
  const assets = isRecord((input.document as { assets?: unknown }).assets)
    ? ((input.document as { assets: Record<string, unknown> }).assets as Record<string, unknown>)
    : {}
  for (const [assetId, asset] of Object.entries(assets)) {
    if (!isAssetRestricted(asset)) continue
    const issue: ProjectPackageIssue = {
      code: 'CHK-LIC-01',
      message: `资产 ${assetId} 的许可不可再分发（status=${String(
        isRecord(asset) && isRecord(asset['license']) ? asset['license']['status'] : '未标注'
      )}）`,
      ruleId: 'CHK-LIC-01'
    }
    if (shareable) issues.push(issue)
    else warnings.push({ ...issue, message: `${issue.message}（本地保存允许，分享前需替换）` })
  }

  // 资产哈希一致性（CHK-VER-02）：调用方给的实测哈希必须与文档声明一致
  if (input.assetHashes) {
    for (const [assetId, actual] of Object.entries(input.assetHashes)) {
      const asset = assets[assetId]
      const declared = isRecord(asset) ? asset['contentHash'] : undefined
      if (typeof declared === 'string' && declared !== actual) {
        issues.push({
          code: 'E_ASSET_CHANGED',
          message: `资产 ${assetId} 的内容哈希与文档记录不一致（模型文件被替换过）`,
          ruleId: 'CHK-VER-02'
        })
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues }

  // 资产路径白名单：必须在 assets/ 下且路径安全
  const zipEntries: ZipEntryInput[] = []
  const fileList: ProjectFileEntry[] = []

  const pushEntry = (path: string, data: Uint8Array): void => {
    zipEntries.push({ path, data })
    fileList.push({ path, bytes: data.byteLength, sha256: sha256Digest(data) })
  }

  pushEntry(PROJECT_ENTRY.design, designBytes)

  for (const [path, data] of Object.entries(input.assets ?? {})) {
    const normalized = path.replace(/\\/g, '/')
    if (!normalized.startsWith(PROJECT_ENTRY.assetsPrefix)) {
      return {
        ok: false,
        issues: [
          {
            code: 'E_IO_BAD_REQUEST',
            message: `资产路径必须位于 ${PROJECT_ENTRY.assetsPrefix} 下：${path}`
          }
        ]
      }
    }
    pushEntry(normalized, data)
  }

  if (input.previewPng) pushEntry(PROJECT_ENTRY.preview, input.previewPng)
  if (input.licenseText) pushEntry(PROJECT_ENTRY.license, utf8Encode(input.licenseText))

  const includesUiState = input.uiState !== undefined
  if (includesUiState) {
    pushEntry(PROJECT_ENTRY.ui, utf8Encode(stableJsonText(input.uiState)))
  }

  const meta: ProjectMeta = {
    schema: PROJECT_META_SCHEMA,
    packageSchema: PROJECT_PACKAGE_SCHEMA,
    formatVersion: PROJECT_FORMAT_VERSION,
    projectName: String((input.document as { meta?: { name?: unknown } }).meta?.name ?? '未命名设计'),
    ...(input.appVersion === undefined ? {} : { appVersion: input.appVersion }),
    ...(input.generatedAt === undefined ? {} : { generatedAt: input.generatedAt }),
    snapshot: {
      revision: input.revision,
      contentHash,
      ...(input.docHash === undefined ? {} : { docHash: input.docHash })
    },
    entry: PROJECT_ENTRY.design,
    // 注意：`fileList` **不包含 meta.json 自身**——否则哈希会自指（改哈希→改内容→哈希又变）。
    // meta.json 的完整性由 ZIP 条目的 CRC32 保证，其余文件由下面的逐文件 sha256 保证。
    fileList,
    assetLicenses: packageAssetLicenses(input.document),
    shareable,
    secretsIncluded: false,
    includesUiState,
    notes: [
      '项目包内不含命令历史（D10：历史不随项目保存）',
      '包内不含任何 API 密钥或服务配置（secretsIncluded=false）',
      '许可证信息见 LICENSE-THIRD-PARTY.txt 与 meta.json 的 assetLicenses',
      'meta.json 自身不在 fileList 内（避免哈希自指），其完整性由 ZIP CRC32 保证'
    ]
  }

  const metaBytes = utf8Encode(stableJsonText(meta))
  zipEntries.push({ path: PROJECT_ENTRY.meta, data: metaBytes })

  let bytes: Uint8Array
  try {
    bytes = writeZip(zipEntries)
  } catch (err) {
    return {
      ok: false,
      issues: [{ code: 'E_EXPORT_FAILED', message: err instanceof Error ? err.message : String(err) }]
    }
  }

  // 自校验：写出来的包必须能按同一套规则读回（05 §5.7 A 第 5 条）
  const readback = readProjectPackage(bytes, { skipDocumentParse: true })
  if (!readback.ok) {
    return {
      ok: false,
      issues: readback.issues.map((issue) => ({
        code: issue.code,
        message: `项目包自校验失败：${issue.message}`,
        ...(issue.path === undefined ? {} : { path: issue.path })
      }))
    }
  }

  return {
    ok: true,
    value: {
      bytes,
      meta,
      contentHash,
      ...(input.docHash === undefined ? {} : { docHash: input.docHash }),
      warnings
    }
  }
}

export interface ReadProjectPackageOptions {
  /** 跳过 design.json 的深度解析（自校验时用，避免重复解析大文档） */
  skipDocumentParse?: boolean
  limits?: ZipReadLimits
}

export interface ReadProjectPackageResult {
  ok: true
  meta: ProjectMeta
  document: FastLDADocument | null
  parsed: ParsedDesign | null
  /** `design.json` 的逐字节 sha256（本领域口径，已与清单核对） */
  contentHash: string
  /**
   * `design.json` 的原文（UTF-8 解码后）。
   * **内容级加载的唯一入口是 `@fastlda/core` 的 `loadDesignDocument`**（迁移表只在 core 一处），
   * 所以本领域只把原文交出去，不在这里构造"可编辑文档"（`skipDocumentParse:true` 时 `document/parsed` 为 null）。
   */
  designText: string
  /** 清单里 core 的指纹（透传，未在本领域重算） */
  docHash?: string
  /** 包内资产（路径 → 字节） */
  assets: Record<string, Uint8Array>
  previewPng?: Uint8Array
  licenseText?: string
  uiState?: unknown
  warnings: ProjectPackageIssue[]
}

export type ReadProjectPackageOutcome =
  | ReadProjectPackageResult
  | { ok: false; issues: ProjectPackageIssue[] }

/** 读取并校验项目包（严格：清单缺失、哈希不符、未知条目、路径不安全都判失败）。 */
export function readProjectPackage(
  bytes: Uint8Array,
  options: ReadProjectPackageOptions = {}
): ReadProjectPackageOutcome {
  const zip = readZip(bytes, options.limits)
  const issues: ProjectPackageIssue[] = zip.issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    ...(issue.path === undefined ? {} : { path: issue.path }),
    ruleId: 'CHK-FILE-04'
  }))
  if (!zip.ok) return { ok: false, issues }

  const entries = new Map<string, Uint8Array>()
  for (const entry of zip.entries) entries.set(entry.path, entry.data)

  for (const entry of zip.entries) {
    if (!isAllowedEntryPath(entry.path)) {
      issues.push({
        code: 'CHK-FILE-04',
        message: `项目包内含未知条目 ${entry.path}（只允许 design.json / meta.json / ui.json / assets/** / preview.png / LICENSE-THIRD-PARTY.txt）`,
        path: entry.path,
        ruleId: 'CHK-FILE-04'
      })
    }
  }

  const metaBytes = entries.get(PROJECT_ENTRY.meta)
  if (!metaBytes) {
    issues.push({
      code: 'CHK-FILE-04',
      message: '项目包缺少 meta.json（清单与哈希都在这里）',
      path: PROJECT_ENTRY.meta,
      ruleId: 'CHK-FILE-04'
    })
    return { ok: false, issues }
  }

  let meta: ProjectMeta
  try {
    meta = JSON.parse(utf8Decode(metaBytes)) as ProjectMeta
  } catch (err) {
    return {
      ok: false,
      issues: [
        {
          code: 'CHK-FILE-04',
          message: `meta.json 无法解析：${err instanceof Error ? err.message : String(err)}`,
          path: PROJECT_ENTRY.meta,
          ruleId: 'CHK-FILE-04'
        }
      ]
    }
  }

  if (meta.schema !== PROJECT_META_SCHEMA) {
    issues.push({
      code: 'CHK-FILE-04',
      message: `meta.json schema 必须是 ${PROJECT_META_SCHEMA}，实际 ${String(meta.schema)}`,
      path: PROJECT_ENTRY.meta,
      ruleId: 'CHK-FILE-04'
    })
  }

  // 逐文件哈希（内容级校验）
  if (Array.isArray(meta.fileList)) {
    for (const item of meta.fileList) {
      if (!item || typeof item.path !== 'string') continue
      const data = entries.get(item.path)
      if (!data) {
        issues.push({
          code: 'CHK-FILE-04',
          message: `清单声明了 ${item.path}，但包里没有该文件`,
          path: item.path,
          ruleId: 'CHK-FILE-04'
        })
        continue
      }
      const actual = sha256Digest(data)
      if (typeof item.sha256 === 'string' && item.sha256 !== actual) {
        issues.push({
          code: 'CHK-FILE-04',
          message: `文件 ${item.path} 的 sha256 与清单不符（期望 ${item.sha256}，实际 ${actual}）`,
          path: item.path,
          ruleId: 'CHK-FILE-04'
        })
      }
      if (typeof item.bytes === 'number' && item.bytes > 0 && item.bytes !== data.byteLength) {
        issues.push({
          code: 'CHK-FILE-04',
          message: `文件 ${item.path} 的字节数与清单不符（期望 ${item.bytes}，实际 ${data.byteLength}）`,
          path: item.path,
          ruleId: 'CHK-FILE-04'
        })
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues }

  const designBytes = entries.get(PROJECT_ENTRY.design)
  if (!designBytes) {
    return {
      ok: false,
      issues: [
        {
          code: 'E_IO_PACKAGE_INCOMPLETE',
          message: '项目包缺少 design.json',
          path: PROJECT_ENTRY.design
        }
      ]
    }
  }

  const warnings: ProjectPackageIssue[] = []
  const actualContentHash = sha256Digest(designBytes)
  // 内容级校验（CHK-FILE-04）：design.json 的逐字节 sha256 必须与清单一致。
  // 注意：这里的 `contentHash` 是**本领域**的 sha256；清单里的 `docHash` 是 core 的
  // 非加密指纹（本领域不生成、也不重算，只透传），两者不得互相当作对方的校验依据。
  if (typeof meta.snapshot?.contentHash === 'string') {
    if (meta.snapshot.contentHash !== actualContentHash) {
      issues.push({
        code: 'CHK-FILE-04',
        message: `design.json 的内容哈希与清单不符（期望 ${meta.snapshot.contentHash}，实际 ${actualContentHash}）`,
        path: PROJECT_ENTRY.design,
        ruleId: 'CHK-FILE-04'
      })
    }
  } else {
    warnings.push({
      code: 'CHK-VER-01',
      message: '清单缺少 snapshot.contentHash：无法做 design.json 的内容级校验（旧版包或外部生成）',
      path: PROJECT_ENTRY.meta,
      ruleId: 'CHK-VER-01'
    })
  }
  if (issues.length > 0) return { ok: false, issues }

  let parsed: ParsedDesign | null = null
  if (!options.skipDocumentParse) {
    const outcome = parseDesign(designBytes)
    if (!outcome.ok) {
      return {
        ok: false,
        issues: [
          {
            code: outcome.error.code,
            message: outcome.error.message,
            path: PROJECT_ENTRY.design
          }
        ]
      }
    }
    parsed = outcome.value
    if (parsed.readOnly) {
      warnings.push({
        code: 'CHK-VER-03',
        message: parsed.readOnlyReason ?? '文件版本高于本程序，只能只读打开',
        path: PROJECT_ENTRY.design,
        ruleId: 'CHK-VER-03'
      })
    }
    // 快照版本一致性：包清单声明的 revision 必须等于文档 revision
    if (typeof meta.snapshot?.revision === 'number') {
      const docRevision = (parsed.document as { revision?: unknown }).revision
      if (typeof docRevision === 'number' && docRevision !== meta.snapshot.revision) {
        warnings.push({
          code: 'CHK-VER-00',
          message: `包清单 revision ${meta.snapshot.revision} 与 design.json 的 ${docRevision} 不一致`,
          ruleId: 'CHK-VER-00'
        })
      }
    }
    if (typeof meta.snapshot?.docHash === 'string') {
      warnings.push({
        code: 'CHK-VER-01',
        message: `清单携带 core 指纹 docHash=${meta.snapshot.docHash}（本领域不做重算，交由核心契约在加载后校验）`,
        ruleId: 'CHK-VER-01'
      })
    }
  }

  const assets: Record<string, Uint8Array> = {}
  for (const [path, data] of entries) {
    if (path.startsWith(PROJECT_ENTRY.assetsPrefix)) assets[path] = data
  }

  const uiBytes = entries.get(PROJECT_ENTRY.ui)
  let uiState: unknown
  if (uiBytes) {
    try {
      uiState = JSON.parse(utf8Decode(uiBytes))
    } catch {
      // ui.json 允许丢弃：解析失败就重建默认，绝不因为 UI 状态坏了而阻止打开项目（06 §5.5①）
      warnings.push({
        code: 'E_IO_UI_STATE_CORRUPT',
        message: 'ui.json 无法解析，已忽略（会话状态可丢弃）',
        path: PROJECT_ENTRY.ui
      })
    }
  }

  return {
    ok: true,
    meta,
    document: parsed?.document ?? null,
    parsed,
    /** `design.json` 的逐字节 sha256（本领域口径） */
    contentHash: actualContentHash,
    designText: utf8Decode(designBytes),
    ...(typeof meta.snapshot?.docHash === 'string' ? { docHash: meta.snapshot.docHash } : {}),
    assets,
    ...(entries.has(PROJECT_ENTRY.preview) ? { previewPng: entries.get(PROJECT_ENTRY.preview) as Uint8Array } : {}),
    ...(entries.has(PROJECT_ENTRY.license)
      ? { licenseText: utf8Decode(entries.get(PROJECT_ENTRY.license) as Uint8Array) }
      : {}),
    ...(uiState === undefined ? {} : { uiState }),
    warnings
  }
}

/** 项目包嗅探：ZIP 魔数 + PK 结尾（用于"打开"入口分流 .fastlda / .json）。 */
export function looksLikeProjectPackage(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}
