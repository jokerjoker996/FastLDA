/**
 * 主进程 IO 通道的**载荷契约**（渲染进程 / preload / 主进程三方共用）。
 *
 * 为什么不放在 `apps/desktop/src/main/public/channels.ts`：通道**名字**归工程交付，
 * 载荷**语义**归本领域（06 §5.1 表：通道名由工程交付定、载荷由各领域定）。
 *
 * 返回约定（重要）：
 * 预期的失败（磁盘满、目标被占用、包损坏…）**不抛异常**，而是返回
 * `{ ok: false, error: { code, message, details?, helpAnchor? } }`。
 * 原因：`ipc-router` 会把抛出的异常统一收敛成 `E_HANDLER_FAILED`，
 * 界面就再也拿不到 `E_DISK_FULL` / `E_FILE_BUSY` 这类**稳定错误码**（05 §5.9.2 要求按码分支）。
 * 因此：业务失败 → `ok:false`；程序错误（bug）→ 抛异常（仍会被路由兜住）。
 */

import type { IoError } from '../errors'
import type { FastLDADocument, PartMetrics } from '../design/types'
import type { ExportManifest } from '../exchange/manifest'
import type { ExchangeFormat } from '../exchange/sniff'
import type { ValidateReport } from '../validate/report'
import type { VerifyExpected, VerifyIssue } from '../exchange/verify'

/** 所有通道返回的统一结果形态。 */
export type IoResult<T> = { ok: true; value: T } | { ok: false; error: IoError & { helpAnchor?: string } }

export function ok<T>(value: T): IoResult<T> {
  return { ok: true, value }
}

export function fail(code: string, message: string, details?: unknown): IoResult<never> {
  return {
    ok: false,
    error: details === undefined ? { code, message } : { code, message, details }
  }
}

/**
 * 判定"领域调用成功"。
 *
 * ⚠ 调用方**必须**分清两层（这是最容易抄错的一处）：
 * 1. **IPC 信封**（`preload` 的 `IpcEnvelope`）：`{ ok, value | error }` —— 管通道存在性、白名单、载荷上限；
 * 2. **领域结果**（本文件的 `IoResult`）：`{ ok, value | error }` —— 管 `E_DISK_FULL` / `E_FILE_BUSY` 这类业务码。
 *
 * 因此正确形态是 `env.ok && env.value.ok`，成功后数据在 `env.value.value`。
 */
export function isIoSuccess<T>(result: IoResult<T>): result is { ok: true; value: T } {
  return result.ok === true
}

export function isIoFailure<T>(
  result: IoResult<T>
): result is { ok: false; error: IoError & { helpAnchor?: string } } {
  return result.ok === false
}

/**
 * 与 `preload` 的 `IpcEnvelope` **结构同形**（本包不 import preload，避免内核依赖宿主）。
 * 只声明我们需要的字段，便于纯逻辑包与渲染进程共用同一套收窄逻辑。
 */
export type IpcEnvelopeLike<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string; details?: unknown } }

/** 把两层 `ok`（IPC 信封 → 领域结果）压成一层，调用方只需判一次。 */
export function unwrapIoEnvelope<T>(
  envelope: IpcEnvelopeLike<IoResult<T>>
): IoResult<T> {
  if (envelope.ok === false) {
    // 通道级失败（通道不存在 / 载荷超限 / handler 抛异常）也收敛成领域错误形态，
    // 这样界面只处理一种失败结构，不会出现 `env.value.value` 这类嵌套取值的脚枪。
    return {
      ok: false,
      error: {
        code: envelope.error.code,
        message: envelope.error.message,
        ...(envelope.error.details === undefined ? {} : { details: envelope.error.details })
      }
    }
  }
  return envelope.value
}

// ───────────── 保存 / 打开项目 ─────────────

export interface SaveProjectRequest {
  /** 设计文档（只读使用；本模块绝不修改它） */
  document: FastLDADocument
  /** 指定目标路径；省略时由主进程弹保存对话框 */
  filePath?: string
  /** 包内资产：相对路径（`assets/x.glb`）→ 字节 */
  assets?: Record<string, Uint8Array>
  previewPng?: Uint8Array
  uiState?: unknown
  licenseText?: string
  /** 对外分享：许可不可再分发的资产将被**阻断**（CHK-LIC-01） */
  shareable?: boolean
  appVersion?: string
  /** 资产实测哈希（用于 CHK-VER-02） */
  assetHashes?: Record<string, string>
  /**
   * `@fastlda/core` 的 `docHash` 指纹（`fnv1a64Hex`，非加密、无 `sha256:` 前缀）。
   * 本模块**不生成也不改写**它，只写进 `meta.json.snapshot.docHash` 并原样回传。
   */
  docHash?: string
  /** 省略时取 `document.revision` */
  revision?: number
}

export interface SaveProjectResponse {
  /** 最终写入的包路径 */
  path: string
  bytes: number
  /** 整个包文件的 `sha256:<hex>` */
  sha256: string
  /** `design.json` 的逐字节 `sha256:<hex>`（本领域口径，写入后已回读核对） */
  contentHash: string
  /** core 的 `docHash`（若调用方提供） */
  docHash?: string
  /** 非阻断提示（许可告警等） */
  warnings: { code: string; message: string }[]
}

export interface OpenProjectRequest {
  /** 指定文件；省略时弹打开对话框 */
  filePath?: string
}

export interface OpenProjectResponse {
  path: string
  bytes: number
  sha256: string
  /** 解析 + 迁移 + 结构校验后的文档 */
  document: FastLDADocument
  revision: number
  /** `design.json` 的逐字节 `sha256:<hex>`（本领域口径，已与包清单核对） */
  contentHash: string
  /** 包清单里 core 的 `docHash`（透传，交由核心契约在加载后校验） */
  docHash?: string
  schemaVersion: number
  /** 迁移说明（文件是旧版本时非空） */
  migrationNotes: string[]
  /** 结构告警（不阻断打开） */
  warnings: { code: string; message: string }[]
  /** 文件版本高于本程序：只能只读打开（CHK-VER-03） */
  readOnly: boolean
  /** 包内资产（包格式才有） */
  assets?: Record<string, Uint8Array>
  uiState?: unknown
  previewPng?: Uint8Array
}

// ───────────── 自动保存 / 崩溃恢复 ─────────────

export interface AutosaveRequest {
  document: FastLDADocument
  /** 会话状态（可丢弃，失败不阻塞） */
  uiState?: unknown
  /** 触发原因（写日志用；不影响行为） */
  reason?: 'command' | 'preview' | 'manual' | 'exit'
}

export interface AutosaveResponse {
  documentId: string
  revision: number
  /** 滚动快照路径 `<userData>/sessions/<id>/design.<rev>.json` */
  snapshotPath: string
  /** 兜底副本路径 */
  latestPath: string
  /** 恢复指针路径 */
  pointerPath: string
  bytes: number
  sha256: string
  /** 本次因超过 5 份上限被删除的旧快照数 */
  pruned: number
}

export interface RecoveryEntry {
  documentId: string
  revision: number
  updatedAtMs: number
  /** 项目名（来自文档 meta.name） */
  name?: string
  /** 恢复快照路径 */
  path: string
  /** 主文件路径（指针里记录过才有） */
  documentPath?: string
}

export interface ListRecoveryResponse {
  entries: RecoveryEntry[]
}

export interface LoadRecoveryRequest {
  documentId: string
  /** 指定要读的版本；省略时读 latest 指针 / design.latest.json */
  revision?: number
}

export interface LoadRecoveryResponse {
  documentId: string
  revision: number
  document: FastLDADocument
  /** 恢复快照的逐字节 `sha256:<hex>`（本领域口径，**不是** core 的 docHash） */
  contentHash: string
  path: string
  updatedAtMs: number
  warnings: { code: string; message: string }[]
  /**
   * 本次恢复的校验强度。
   * 当前实现为 `structural-only`（本领域结构校验）：迁移与内核不变量校验尚未接入，
   * 属**已知偏差**（核心契约 2026 要求的"降级必须可见"）。接入 `loadDesignDocument` 后改为 `full`。
   */
  validation?: 'structural-only' | 'full'
  /** `validation !== 'full'` 时为 true：界面与日志都应显示"该校验较弱，不等价于完整加载" */
  degradedValidation?: boolean
}

export interface DiscardRecoveryRequest {
  documentId: string
}

export interface DiscardRecoveryResponse {
  documentId: string
  removed: number
}

// ───────────── 导出 ─────────────

export interface ExportPartFile {
  /** 建议文件名（不含目录），例如 `rot_01.stl` */
  name: string
  bytes: Uint8Array
  /** 部件编号（写进清单，便于把问题定位回部件） */
  partId?: string
}

export interface ExportBinaryRequest {
  format: 'glb' | 'stl' | 'obj'
  /** 单文件导出（GLB / 合并 STL / OBJ） */
  bytes?: Uint8Array
  /** 分部件导出（STL 默认模式，05 §4.2 第 2 条） */
  parts?: ExportPartFile[]
  /** 目标文件（单文件）或目标目录（分部件）；省略则弹保存对话框 */
  filePath?: string
  /** 导出所针对的快照（版本守卫的基准） */
  snapshot: { revision: number; docHash?: string; nodeNames?: string[] }
  /** 由主进程**纯数学**推出的期望值（`bboxM`/`partCount`/`nodeNames`…） */
  expected?: VerifyExpected
  /** 是否包含隐藏部件（默认 true，按 `H` 不改变导出内容） */
  includeHidden?: boolean
  /** 是否写旁车清单（默认 true） */
  writeManifest?: boolean
  appVersion?: string
  /** 已存在时是否覆盖（默认 false：交给界面确认后再发一次 true） */
  overwrite?: boolean
}

export interface ExportedFileInfo {
  path: string
  bytes: number
  sha256: string
}

export interface ExportBinaryResponse {
  format: ExportBinaryRequest['format']
  files: ExportedFileInfo[]
  /** 旁车清单路径（未写时为 null） */
  manifestPath: string | null
  totalBytes: number
  verification: { ok: boolean; issues: VerifyIssue[] }
}

// ───────────── 导入 ─────────────

export interface ImportBinaryRequest {
  /** 指定文件；省略时弹打开对话框 */
  filePath?: string
  /** 允许的格式（默认按嗅探结果判断） */
  allowedFormats?: ExchangeFormat[]
  /** 单文件字节上限（默认 64 MB，与 IPC 上限一致） */
  maxBytes?: number
}

export interface ImportProbe {
  format: ExchangeFormat
  valid: boolean
  issues: VerifyIssue[]
  bboxMm?: readonly [number, number, number, number, number, number] | null
  triCount?: number
  vertexCount?: number
  faceCount?: number
  nodeNames?: string[]
  /** 建议的源单位候选（仅供界面提示；**绝不自动套用**） */
  unitHint?: { declaredFromName?: string; suggestedFactor?: number }
}

export interface ImportBinaryResponse {
  path: string
  /** 扩展名 */
  extension: string
  format: ExchangeFormat
  bytes: number
  sha256: string
  /** 原始字节（渲染进程负责解析成网格；主进程只做格式级校验） */
  data: Uint8Array
  probe: ImportProbe
}

// ───────────── 文件校验（构建产物/资产的"内容级解析"） ─────────────

export interface VerifyFilesRequest {
  files: { path: string; format?: ExchangeFormat }[]
}

export interface VerifyFileResult {
  path: string
  format: ExchangeFormat
  ok: boolean
  bytes: number
  sha256: string
  issues: VerifyIssue[]
  triCount?: number
  bboxMm?: readonly [number, number, number, number, number, number] | null
}

export interface VerifyFilesResponse {
  results: VerifyFileResult[]
  /** 全部通过 */
  allOk: boolean
}

// ───────────── 装配校验 ─────────────

export interface ValidateDesignRequest {
  snapshot: { document: FastLDADocument; revision: number }
  context: {
    currentRevision?: number
    /** 02 的测量结果（缺失即降级，绝不静默通过） */
    metrics?: Record<string, PartMetrics>
    assetHashes?: Record<string, string>
    expectedDocHash?: string
    groundZMm?: number
    shareable?: boolean
  }
  level?: 'quick' | 'commit' | 'deep'
  checks?: string[]
  profileName?: string
}

export interface ValidateDesignResponse {
  report: ValidateReport
}

export type { ExportManifest }
