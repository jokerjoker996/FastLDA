/**
 * 桌面桥：渲染进程访问主进程能力的**唯一**入口。
 *
 * 对接 `apps/desktop/src/preload/api.ts` 的 `window.fastlda`（工程交付所有，纯类型模块）。
 * 硬约束（06 §5.4 R-E / R-F）：
 * - 渲染进程**不得**引入 Node 的 fs / path 模块，也不得引入写文件库：保存、打开、导出全部经 preload 白名单通道；
 * - preload 缺失（浏览器里预览界面 / E2E 未注入）时**优雅降级**为「文件功能不可用」，不抛异常、不白屏；
 * - 只在类型层面依赖 preload，运行期按结构探测——这样 preload 的类型声明与本文件不会互相覆盖。
 */

import type { FastLdaApi, IpcEnvelope } from '../../../preload/api'
// 泛型一律标**域返回类型**（`IoResult<T>`），不标内层数据：标内层等于向编译器保证"value 不是容器"，
// 于是把领域层的 `{ok:false,error}` 藏起来 → 运行期变成"假成功"（tsc 不会救）。
import type { ExportBinaryResponse, IoResult, PreparedExport, SaveProjectRequest } from '@fastlda/io'
import type { AiAgentState, AiCapabilities, AiConsultRecord, AiEvidenceSnapshot, AiMemoryRecord, AiMemorySettings, AiPlanCard, AiTerminalOutput, AiTerminalSession, AiCheckpointDetail, AiCheckpointSummary, AiPort, AiRunEvent, AiSessionData, AiSessionSummary, AiUsageHistory, McpServerState, DesktopPort, DocumentLike, FileDialogResult } from '@fastlda/ui'
import { prepareGlbExport, prepareStlExport } from './exchange'
import { analyzeAttachments, type IncomingAttachmentLike } from './attachments'
import type { CoreBackend } from './core'

type Bridge = FastLdaApi

interface BridgeCache {
  appVersion: string
  electron: string | null
  aiConfigured: boolean
  aiStatusKnown: boolean
}

const cache: BridgeCache = { appVersion: '1.0.0', electron: null, aiConfigured: false, aiStatusKnown: false }

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/** 取 preload 暴露的桥；找不到返回 null（离线/浏览器预览时属正常状态）。
 *
 * 类型来自工程交付的 `preload/global.d.ts`（`Window.fastlda`）——本文件**不重复声明**
 * 全局类型，只做运行期结构校验：纯浏览器预览时它是 `undefined`，不能因此白屏。
 */
export function getDesktopBridge(): Bridge | null {
  if (typeof window === 'undefined') return null
  const candidate = window.fastlda as unknown
  const record = asRecord(candidate)
  if (!record) return null
  const hasInvoke = typeof record['invoke'] === 'function'
  const hasDesign = typeof asRecord(record['design'])?.['saveProject'] === 'function'
  return hasInvoke || hasDesign ? (candidate as Bridge) : null
}

function unwrap(envelope: unknown): { ok: true; value: unknown } | { ok: false; message: string; code: string } {
  const record = asRecord(envelope)
  if (!record) return { ok: false, message: '主进程返回格式无法识别', code: 'E_ENVELOPE_MALFORMED' }
  if (record['ok'] === true) return { ok: true, value: record['value'] }
  const error = asRecord(record['error'])
  return {
    ok: false,
    code: typeof error?.['code'] === 'string' ? (error['code'] as string) : 'E_IPC',
    message: typeof error?.['message'] === 'string' ? (error['message'] as string) : '操作未完成',
  }
}

async function callBridge(run: (api: Bridge) => Promise<unknown>): Promise<{ ok: true; value: unknown } | { ok: false; message: string; code: string }> {
  const api = getDesktopBridge()
  if (!api) return { ok: false, message: '文件功能不可用', code: 'E_BRIDGE_UNAVAILABLE' }
  try {
    return unwrap(await run(api))
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), code: 'E_IPC' }
  }
}

/** 把主进程返回值归一为 `FileDialogResult`（字段名以交换校验的实现为准，这里只做容错读取）。 */
interface FileResultOut {
  ok: boolean
  path?: string
  canceled?: boolean
  code?: string
  message?: string
  document?: DocumentLike
  /** 主进程返回的其它字段（readOnly / migrationNotes / uiState / files …），界面按需读取。 */
  data?: unknown
}

function toFileResult(
  result: { ok: true; value: unknown } | { ok: false; message: string; code: string },
  fallbackDocument?: DocumentLike,
): FileDialogResult & { document?: DocumentLike } {
  const asResult = (out: FileResultOut): FileDialogResult & { document?: DocumentLike } =>
    out as unknown as FileDialogResult & { document?: DocumentLike }

  if (!result.ok) return asResult({ ok: false, message: result.message, code: result.code })
  const record = asRecord(result.value)
  if (!record) {
    // 有的实现直接回 `{path}` 或字符串路径：都视为成功。
    return typeof result.value === 'string' ? asResult({ ok: true, path: result.value }) : asResult({ ok: true })
  }
  // 领域层失败（`IoResult`）：错误码/文案在 `record.error` 里，**绝不能**当成功继续走。
  if (record['ok'] === false) {
    const err = asRecord(record['error'])
    return asResult({
      ok: false,
      code: typeof err?.['code'] === 'string' ? (err['code'] as string) : 'E_IO',
      message: typeof err?.['message'] === 'string' ? (err['message'] as string) : '操作未完成',
    })
  }
  // 成功时数据在**下一层**：`path` / `bytes` / `warnings` 都在 `record.value` 里。
  const payload = record['ok'] === true ? (asRecord(record['value']) ?? record) : record
  const out: FileResultOut = { ok: true }
  if (payload['canceled'] === true) out.canceled = true
  if (typeof payload['path'] === 'string') out.path = payload['path']
  const document = asRecord(payload['document']) ?? asRecord(payload['design'])
  if (document) out.document = document as unknown as DocumentLike
  else if (fallbackDocument) out.document = fallbackDocument
  if (payload['warnings'] !== undefined) out.data = { warnings: payload['warnings'] }
  return asResult(out)
}

/** 打开项目：返回值里除 `document` 外还有 `readOnly` / `migrationNotes` / `uiState`，统一放进 `data`。 */
function toOpenResult(
  result: { ok: true; value: unknown } | { ok: false; message: string; code: string },
): FileDialogResult & { document?: DocumentLike } {
  const asResult = (out: FileResultOut): FileDialogResult & { document?: DocumentLike } =>
    out as unknown as FileDialogResult & { document?: DocumentLike }
  if (!result.ok) return asResult({ ok: false, message: result.message, code: result.code })
  // 两层 ok：IPC 信封 → 领域 `IoResult` → 数据（`document`/`path`/`readOnly` 都在第三层）。
  const domain = asRecord(result.value)
  if (domain && domain['ok'] === false) {
    const err = asRecord(domain['error'])
    return asResult({
      ok: false,
      code: typeof err?.['code'] === 'string' ? (err['code'] as string) : 'E_IO',
      message: typeof err?.['message'] === 'string' ? (err['message'] as string) : '打开失败',
    })
  }
  const record = asRecord(domain && 'value' in domain ? domain['value'] : result.value)
  if (!record) return asResult({ ok: true })
  const out: FileResultOut = { ok: true, data: record }
  if (typeof record['path'] === 'string') out.path = record['path']
  const document = asRecord(record['document'])
  if (document) out.document = document as unknown as DocumentLike
  return asResult(out)
}

/**
 * 导出：主进程返回 `{files[], manifestPath, totalBytes, verification}`。
 * **回读校验不通过时按失败返回**（05 §5.7A 第 5 条）——不能因为"文件已写出"就报成功。
 */
function toExportResult(
  result: { ok: true; value: unknown } | { ok: false; message: string; code: string },
  partCount: number,
): FileDialogResult {
  if (!result.ok) return { ok: false, message: result.message, code: result.code }
  // **两层 ok**：IPC 信封（`callBridge` 已解一层）→ 领域 `IoResult` → 数据。
  // 泛型若只标 `ExportBinaryResponse`，`files`/`verification` 会被藏到 `value.value` 里，
  // 于是"领域失败"会被误判成成功（这正是泛型标错最危险的地方）。
  const domain = asRecord(result.value)
  if (domain && domain['ok'] === false) {
    const err = asRecord(domain['error'])
    return {
      ok: false,
      code: typeof err?.['code'] === 'string' ? (err['code'] as string) : 'E_IO',
      message: typeof err?.['message'] === 'string' ? (err['message'] as string) : '导出失败',
    }
  }
  const record = asRecord(domain && 'value' in domain ? domain['value'] : result.value)
  if (!record) return { ok: true }
  const files = Array.isArray(record['files']) ? (record['files'] as unknown[]) : []
  const first = files.length > 0 ? asRecord(files[0]) : null
  const verification = asRecord(record['verification'])
  if (verification && verification['ok'] === false) {
    return { ok: false, message: '导出回读校验未通过', code: 'E_VERIFY_FAILED' }
  }
  const out: FileResultOut = {
    ok: true,
    data: {
      files,
      manifestPath: record['manifestPath'] ?? null,
      totalBytes: record['totalBytes'] ?? null,
      partCount,
    },
  }
  const path = first?.['path']
  if (typeof path === 'string') out.path = path
  return out as unknown as FileDialogResult
}

export interface PrimeResult {
  available: boolean
  appVersion: string
  electron: string | null
  aiConfigured: boolean
}

/**
 * 启动时预热：应用版本 + AI 是否已配置。
 * 这两个值界面需要**同步**读取（工具栏/面板显示），所以用缓存 + 一次异步探活。
 */
export async function primeDesktopBridge(): Promise<PrimeResult> {
  const api = getDesktopBridge()
  if (!api) return { available: false, appVersion: cache.appVersion, electron: null, aiConfigured: false }

  const info = unwrap(await Promise.resolve(api.app.info()).catch(() => ({ ok: false as const, error: { code: 'E_IPC', message: '' } })))
  if (info.ok) {
    const value = asRecord(info.value)
    if (value && typeof value['appVersion'] === 'string') cache.appVersion = value['appVersion']
    if (value && typeof value['electron'] === 'string') cache.electron = value['electron']
  }

  const status = unwrap(await Promise.resolve(api.ai.status()).catch(() => ({ ok: false as const, error: { code: 'E_IPC', message: '' } })))
  if (status.ok) {
    const value = asRecord(status.value)
    const configuredKeys = ['configured', 'configuredProvider', 'hasCredential', 'ready', 'enabled']
    const found = configuredKeys
      .map((key) => value?.[key])
      .find((v) => typeof v === 'boolean' || typeof v === 'string' || typeof v === 'object')
    cache.aiConfigured =
      typeof found === 'boolean'
        ? found
        : typeof found === 'string'
          ? found.length > 0
          : found !== undefined && found !== null
    cache.aiStatusKnown = true
  }
  return { available: true, appVersion: cache.appVersion, electron: cache.electron, aiConfigured: cache.aiConfigured }
}

/** `DesktopPort`：桥缺失时返回明确错误码，绝不假装成功。 */
export function createDesktopPort(): DesktopPort {
  return {
    saveProject(document: DocumentLike, session: unknown, path?: string): Promise<FileDialogResult> {
      // 载荷契约见 `@fastlda/io` 的 `SaveProjectRequest`：`uiState`（不是 session）、`revision`。
      const payload: SaveProjectRequest = {
        document: document as unknown as SaveProjectRequest['document'],
        revision: document.revision,
        ...(session === undefined ? {} : { uiState: session }),
        ...(path ? { filePath: path } : {}),
      }
      // 主进程是唯一写盘者：渲染进程只交快照（06 R-F）。
      return callBridge((api) => api.design.saveProject<unknown>(payload)).then((r) => toFileResult(r, document))
    },
    openProject(): Promise<FileDialogResult & { document?: DocumentLike }> {
      // `OpenProjectRequest.filePath` 省略 = 由主进程弹打开对话框。
      return callBridge((api) => api.design.openProject<unknown>({})).then((r) => toOpenResult(r))
    },
    exportGlb(request: { document: DocumentLike; includeHidden: boolean; hiddenIds?: readonly string[] }): Promise<FileDialogResult> {
      // 05 §6.4 / 06 §5.4 R-F：几何→顶点→**序列化**都在渲染进程（`prepareExportPayload`
      // 产出的请求已带 `bytes` + `snapshot` + `expected`），主进程只做语义级回读校验与写盘。
      let prepared: PreparedExport
      try {
        prepared = prepareGlbExport(request.document, {
          includeHidden: request.includeHidden,
          ...(request.hiddenIds === undefined ? {} : { hiddenIds: request.hiddenIds }),
        })
      } catch (error) {
        return Promise.resolve({
          ok: false,
          message: `几何序列化失败：${error instanceof Error ? error.message : String(error)}`,
          code: 'E_SERIALIZE_FAILED',
        })
      }
      if (prepared.summary.partCount === 0) {
        return Promise.resolve({ ok: false, message: '没有可导出的部件', code: 'E_NOTHING_TO_EXPORT' })
      }
      // 泛型标**域返回类型** `IoResult<...>`：`ipc-router` 会把领域结果再包一层信封，
      // 标成内层数据就等于向编译器保证"value 不是容器"，错误会被藏成运行期"假成功"。
      return callBridge((api) => api.io.exportBinary<IoResult<ExportBinaryResponse>>(prepared.request)).then((r) =>
        toExportResult(r, prepared.summary.partCount),
      )
    },
    exportStl(request: { document: DocumentLike; includeHidden: boolean; hiddenIds?: readonly string[] }): Promise<FileDialogResult> {
      let prepared: PreparedExport
      try {
        prepared = prepareStlExport(request.document, {
          includeHidden: request.includeHidden,
          ...(request.hiddenIds === undefined ? {} : { hiddenIds: request.hiddenIds }),
        })
      } catch (error) {
        return Promise.resolve({
          ok: false,
          message: `STL 序列化失败：${error instanceof Error ? error.message : String(error)}`,
          code: 'E_SERIALIZE_FAILED',
        })
      }
      if (prepared.summary.partCount === 0) {
        return Promise.resolve({ ok: false, message: '没有可导出的部件', code: 'E_NOTHING_TO_EXPORT' })
      }
      return callBridge((api) => api.io.exportBinary<IoResult<ExportBinaryResponse>>(prepared.request)).then((r) =>
        toExportResult(r, prepared.summary.partCount),
      )
    },
    async exportStep(request: { document: DocumentLike }): Promise<FileDialogResult> {
      try {
        const { buildStepFromDocument } = await import('./step')
        const built = await buildStepFromDocument(request.document)
        const result = await callBridge((api) => api.io.exportStep({
          bytes: built.bytes,
          snapshot: { revision: request.document.revision },
          fileNameBase: request.document.meta.name || 'FastLDA模型',
        }))
        const file = toFileResult(result, request.document)
        if (file.ok) file.data = { exactPartIds: built.exactPartIds, meshPartIds: built.meshPartIds, warnings: built.warnings }
        return file
      } catch (error) {
        return { ok: false, message: `STEP 生成失败：${error instanceof Error ? error.message : String(error)}`, code: 'E_STEP_SERIALIZE_FAILED' }
      }
    },
    exportDesignData(request: {
      document: DocumentLike
      format: 'document-json' | 'tree-json' | 'components-csv' | 'airfoil-polars-json'
      airfoilPolars?: Record<string, import('@fastlda/ui').AeroAirfoilPolarData>
    }): Promise<FileDialogResult> {
      return callBridge(api => api.io.exportDesignData({
        document: request.document,
        format: request.format,
        airfoilPolars: request.airfoilPolars,
      })).then(result => toFileResult(result, request.document))
    },
    appInfo() {
      return cache.electron ? { version: cache.appVersion, electron: cache.electron } : { version: cache.appVersion }
    },
  }
}

function previewFromValue(value: unknown, fallbackRevision: number): { id: string; baseRevision: number; commands: { type: string; payload: Record<string, unknown> }[]; summary: string; affectedIds: string[] } | null {
  const record = asRecord(value)
  if (!record) return null
  const preview = asRecord(record['preview']) ?? record
  const commands = Array.isArray(preview['commands']) ? (preview['commands'] as unknown[]) : []
  const normalizedCommands: { type: string; payload: Record<string, unknown> }[] = []
  for (const command of commands) {
    const entry = asRecord(command)
    if (!entry) continue
    const type = typeof entry['type'] === 'string' ? entry['type'] : ''
    if (!type) continue
    const payload = asRecord(entry['payload']) ?? {}
    normalizedCommands.push({ type, payload })
  }
  const previewId = typeof preview['previewId'] === 'string' ? preview['previewId'] : typeof preview['id'] === 'string' ? (preview['id'] as string) : ''
  return {
    id: previewId,
    baseRevision: typeof preview['baseRevision'] === 'number' ? (preview['baseRevision'] as number) : fallbackRevision,
    commands: normalizedCommands,
    summary: typeof preview['summary'] === 'string' ? preview['summary'] : typeof preview['intent'] === 'string' ? preview['intent'] : '',
    affectedIds: Array.isArray(preview['affectedIds']) ? (preview['affectedIds'] as string[]) : [],
  }
}

/** `AiPort`：密钥永远不经渲染进程；预览由当前编辑器的唯一命令总线签发。 */
export function createAiPort(backend?: CoreBackend): AiPort {
  const readCapabilities = (value: unknown): AiCapabilities | null => {
    const record = asRecord(value)
    if (!record || typeof record.workspaceRoot !== 'string' || !Array.isArray(record.tools) || !Array.isArray(record.skills) || !Array.isArray(record.plugins)) return null
    return record as unknown as AiCapabilities
  }
  const extensionResult = async (result: { ok: true; value: unknown } | { ok: false; message: string; code: string }) => {
    if (!result.ok) return { ok: false as const, message: result.message }
    const record = asRecord(result.value)
    const capabilities = readCapabilities(asRecord(record?.capabilities) ?? result.value)
    return capabilities ? { ok: true as const, capabilities, ...(record?.canceled === true ? { canceled: true } : {}) } : { ok: false as const, message: '扩展状态返回格式无效' }
  }
  return {
    isConfigured: () => cache.aiStatusKnown && cache.aiConfigured,
    async configure(input) {
      const result = await callBridge(api => api.ai.setCredential(input))
      if (!result.ok) return { ok: false, message: result.message, code: result.code }
      const primed = await primeDesktopBridge()
      return primed.aiConfigured ? { ok: true } : { ok: false, message: '模型配置尚未生效', code: 'AI_E_NOT_CONFIGURED' }
    },
    async requestDesign(input) {
      const rawDocument = asRecord(backend?.rawDocument())
      const document = input.includeDesign === false && rawDocument
        ? { schema: rawDocument.schema, revision: rawDocument.revision, documentId: rawDocument.documentId, meta: { name: '未提供设计上下文' }, components: {} }
        : rawDocument
      const result = await callBridge((api) => api.ai.suggestCommands({
        prompt: input.prompt,
        selection: input.includeDesign === false ? [] : input.selection,
        revision: input.revision,
        document,
        webSearch: input.webSearch === true,
        webSearchQuery: input.searchQuery ?? input.prompt,
        mode: input.mode ?? 'approval',
        ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.enabledTools ? { enabledTools: input.enabledTools } : {}),
        ...(input.history ? { history: input.history } : {}),
        ...(input.attachmentContext ? { attachmentContext: input.attachmentContext } : {}),
      }))
      if (!result.ok) return { ok: false, message: result.message, code: result.code }
      const response = asRecord(result.value)
      const aiRunId = typeof response?.aiRunId === 'string' ? response.aiRunId : undefined
      const plan = asRecord(response?.plan) && typeof asRecord(response?.plan)?.id === 'string' ? response?.plan as AiPlanCard : undefined
      const planField = plan ? { plan } : {}
      const assistantText = typeof response?.assistantText === 'string' ? response.assistantText.trim() : ''
      const status = typeof response?.status === 'string' ? response.status : ''
      const candidateText = typeof response?.candidateText === 'string' ? response.candidateText : ''
      if (candidateText) return { ok: true, candidateText, ...(assistantText ? { answer: assistantText } : {}), ...(aiRunId ? { aiRunId } : {}), ...planField }
      if (response?.ok === false) {
        if (assistantText && status !== 'invalid_plan') return { ok: true, answer: assistantText, ...(aiRunId ? { aiRunId } : {}), ...planField }
        const degraded = asRecord(response.degraded)
        const issues = Array.isArray(response.issues) ? response.issues : []
        const issueMessage = issues.map(issue => asRecord(issue)?.message).find(message => typeof message === 'string')
        const baseMessage = typeof degraded?.message === 'string' ? degraded.message : 'AI 未能完成任务'
        return {
          ok: false,
          message: typeof issueMessage === 'string' ? `${baseMessage}：${issueMessage}` : baseMessage,
          code: typeof degraded?.code === 'string' ? degraded.code : 'AI_E_TURN_FAILED',
          ...(typeof degraded?.hint === 'string' ? { hint: degraded.hint } : {}),
        }
      }
      const preview = previewFromValue(result.value, input.revision)
      if (!preview || preview.commands.length === 0) {
        if (assistantText) return { ok: true, answer: assistantText, ...(aiRunId ? { aiRunId } : {}), ...planField }
        return { ok: false, message: 'AI 未返回可执行内容', code: 'E_PREVIEW_NOT_FOUND' }
      }
      const session = backend?.commandBus.preview?.(preview.commands, { source: 'ai', baseRevision: input.revision, label: preview.summary })
      if (session && 'ok' in session) return { ok: false, message: session.error?.message ?? '当前设计不接受这组命令', code: session.error?.code ?? 'E_PREVIEW_NOT_FOUND' }
      if (session) {
        preview.id = session.id
        preview.baseRevision = session.baseRevision
        preview.affectedIds = [...(session.affectedIds ?? [])]
      }
      if (!preview.id) return { ok: false, message: '当前命令层无法创建预览', code: 'E_PREVIEW_NOT_FOUND' }
      return {
        ok: true, ...(aiRunId ? { aiRunId } : {}), ...planField,
        preview: {
          previewId: preview.id, baseRevision: preview.baseRevision, summary: preview.summary,
          affectedIds: preview.affectedIds, commands: preview.commands,
          ...(session && !('ok' in session) && session.diff ? { diff: session.diff } : {}),
        },
      }
    },
    async getCapabilities() {
      const result = await callBridge(api => api.ai.capabilities())
      if (!result.ok) return { ok: false, message: result.message, code: result.code }
      const capabilities = readCapabilities(result.value)
      return capabilities ? { ok: true, capabilities } : { ok: false, message: '能力清单格式无效', code: 'E_CAPABILITY_MALFORMED' }
    },
    async testConnection() {
      const result = await callBridge(api => api.ai.testConnection())
      if (!result.ok) return { ok: false, message: result.message, code: result.code }
      const record = asRecord(result.value)
      const probe = asRecord(record?.probe)
      const learned = asRecord(record?.learned)
      return {
        ok: record?.ok === true && probe?.ok === true,
        message: typeof learned?.message === 'string' ? learned.message : typeof probe?.message === 'string' ? probe.message : record?.ok === true ? '连接正常' : '连接测试失败',
        ...(typeof probe?.latencyMs === 'number' ? { latencyMs: probe.latencyMs } : {}),
        ...(typeof probe?.errorCode === 'string' ? { code: probe.errorCode } : {}),
      }
    },
    subscribe(listener: (event: AiRunEvent) => void) {
      if (!getDesktopBridge()) return () => undefined
      let active = true
      let timer: ReturnType<typeof setTimeout> | null = null
      const poll = async (): Promise<void> => {
        const result = await callBridge(api => api.ai.events())
        if (result.ok) {
          const events = asRecord(result.value)?.events
          if (Array.isArray(events)) for (const event of events) {
            if (asRecord(event) && typeof asRecord(event)?.type === 'string') listener(event as AiRunEvent)
          }
        }
        if (active) timer = setTimeout(() => void poll(), 120)
      }
      void poll()
      return () => { active = false; if (timer) clearTimeout(timer) }
    },
    async resolveApproval(approvalId, approved) {
      const result = await callBridge(api => api.ai.approve({ approvalId, approved }))
      return result.ok && asRecord(result.value)?.resolved === true
    },
    async cancel(aiRunId) {
      const result = await callBridge(api => api.ai.cancel({ aiRunId }))
      return result.ok && asRecord(result.value)?.cancelled === true
    },
    async respondNative(callId, result) {
      const response = await callBridge(api => api.ai.nativeResponse({ callId, result }))
      return response.ok && asRecord(response.value)?.resolved === true
    },
    async setWorkspace() { return extensionResult(await callBridge(api => api.ai.setWorkspace({}))) },
    async setExtension(kind, id, enabled) { return extensionResult(await callBridge(api => api.ai.setExtension({ kind, id, enabled }))) },
    async installSkill() { return extensionResult(await callBridge(api => api.ai.installSkill())) },
    async installPlugin() { return extensionResult(await callBridge(api => api.ai.installPlugin())) },
    async saveSession(session) {
      const result = await callBridge(api => api.ai.session({ action: 'save', session }))
      return result.ok
    },
    async getUsageHistory(query = {}) {
      const result = await callBridge(api => api.ai.session({ action: 'usageHistory', ...query }))
      if (!result.ok) throw new Error(result.message)
      const history = asRecord(asRecord(result.value)?.history)
      if (!history || !Array.isArray(history.entries) || !asRecord(history.coverage)) throw new Error('历史用量响应格式无效')
      return history as unknown as AiUsageHistory
    },
    async listSessions() {
      const result = await callBridge(api => api.ai.session({ action: 'list' }))
      const sessions = asRecord(result.ok ? result.value : null)?.sessions
      return Array.isArray(sessions) ? sessions as AiSessionSummary[] : []
    },
    async loadSession(id) {
      const result = await callBridge(api => api.ai.session(id ? { action: 'load', id } : { action: 'latest' }))
      const session = asRecord(result.ok ? result.value : null)?.session
      return session ? session as AiSessionData : null
    },
    async renameSession(id, title) {
      const result = await callBridge(api => api.ai.session({ action: 'rename', id, title }))
      return result.ok && Boolean(asRecord(result.value)?.session)
    },
    async deleteSession(id) {
      const result = await callBridge(api => api.ai.session({ action: 'delete', id }))
      return result.ok && asRecord(result.value)?.removed === true
    },
    async setSessionPinned(id, pinned) {
      const result = await callBridge(api => api.ai.session({ action: 'pin', id, pinned }))
      return result.ok && Boolean(asRecord(result.value)?.session)
    },
    async duplicateSession(id) {
      const newId = `session_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      const result = await callBridge(api => api.ai.session({ action: 'duplicate', id, newId }))
      const session = asRecord(result.ok ? result.value : null)?.session as AiSessionSummary | undefined
      return session ? { id: session.id, title: session.title, updatedAtMs: session.updatedAtMs, messageCount: Array.isArray((session as unknown as AiSessionData).messages) ? (session as unknown as AiSessionData).messages.length : 0 } : null
    },
    async consultSession(input) {
      const result = await callBridge(api => api.ai.session({ action: 'consult', ...input }))
      const consultation = asRecord(result.ok ? result.value : null)?.consultation
      if (consultation) return { ok: true, consultation: consultation as AiConsultRecord }
      return { ok: false, message: result.ok ? '咨询响应格式无效' : result.message, code: result.ok ? 'E_CONSULT_MALFORMED' : result.code }
    },
    async listConsultations(sessionId) {
      const result = await callBridge(api => api.ai.session({ action: 'consultations', sessionId }))
      const consultations = asRecord(result.ok ? result.value : null)?.consultations
      return Array.isArray(consultations) ? consultations as AiConsultRecord[] : []
    },
    async respondConsultation(id) {
      const result = await callBridge(api => api.ai.session({ action: 'respondConsultation', id }))
      const consultation = asRecord(result.ok ? result.value : null)?.consultation
      return consultation ? consultation as AiConsultRecord : null
    },
    async cancelConsultation(id) {
      const result = await callBridge(api => api.ai.session({ action: 'cancelConsultation', id }))
      const consultation = asRecord(result.ok ? result.value : null)?.consultation
      return consultation ? consultation as AiConsultRecord : null
    },
    async listCheckpoints(runId) {
      const result = await callBridge(api => api.ai.checkpoints({ action: 'list', ...(runId ? { runId } : {}) }))
      const checkpoints = asRecord(result.ok ? result.value : null)?.checkpoints
      return Array.isArray(checkpoints) ? checkpoints as AiCheckpointSummary[] : []
    },
    async getCheckpoint(id) {
      const result = await callBridge(api => api.ai.checkpoints({ action: 'get', id }))
      const checkpoint = asRecord(result.ok ? result.value : null)?.checkpoint
      return checkpoint ? checkpoint as AiCheckpointDetail : null
    },
    async restoreCheckpoint(input, sessionId) {
      const result = await callBridge(api => api.ai.checkpoints({ action: 'restore', ...input, sessionId }))
      const outcome = asRecord(asRecord(result.ok ? result.value : null)?.result)
      return { ok: result.ok && outcome?.ok !== false, ...(outcome?.message ? { message: String(outcome.message) } : {}) }
    },
    async listMcpServers() {
      const result = await callBridge(api => api.ai.mcp({ action: 'list' }))
      const servers = asRecord(result.ok ? result.value : null)?.servers
      return Array.isArray(servers) ? servers as McpServerState[] : []
    },
    async addMcpServer(server) {
      const result = await callBridge(api => api.ai.mcp({ action: 'add', server }))
      const servers = asRecord(result.ok ? result.value : null)?.servers
      return { ok: result.ok, servers: Array.isArray(servers) ? servers as McpServerState[] : [], ...(!result.ok ? { message: result.message } : {}) }
    },
    async connectMcp(id) {
      const result = await callBridge(api => api.ai.mcp({ action: 'connect', id }))
      const listed = result.ok ? await this.listMcpServers?.() ?? [] : []
      return { ok: result.ok, servers: listed, ...(!result.ok ? { message: result.message } : {}) }
    },
    async removeMcp(id) {
      const result = await callBridge(api => api.ai.mcp({ action: 'remove', id }))
      const servers = asRecord(result.ok ? result.value : null)?.servers
      return Array.isArray(servers) ? servers as McpServerState[] : []
    },
    async setMcpEnabled(id, enabled) {
      const result = await callBridge(api => api.ai.mcp({ action: 'enable', id, enabled }))
      const servers = asRecord(result.ok ? result.value : null)?.servers
      return Array.isArray(servers) ? servers as McpServerState[] : []
    },
    async updatePlan(id, status) {
      const result = await callBridge(api => api.ai.plan({ action: 'status', id, status }))
      const plan = asRecord(result.ok ? result.value : null)?.plan
      return plan ? plan as AiPlanCard : null
    },
    async listTerminals() {
      const result = await callBridge(api => api.ai.terminal({ action: 'list' }))
      const terminals = asRecord(result.ok ? result.value : null)?.terminals
      return Array.isArray(terminals) ? terminals as AiTerminalSession[] : []
    },
    async openTerminal(title) {
      const result = await callBridge(api => api.ai.terminal({ action: 'open', ...(title ? { title } : {}) }))
      const terminal = asRecord(result.ok ? result.value : null)?.terminal
      return terminal ? terminal as AiTerminalSession : null
    },
    async readTerminal(id, offset = 0) {
      const result = await callBridge(api => api.ai.terminal({ action: 'read', id, offset }))
      return result.ok ? result.value as AiTerminalOutput : null
    },
    async writeTerminal(id, data) {
      const result = await callBridge(api => api.ai.terminal({ action: 'write', id, data }))
      return result.ok && asRecord(result.value)?.written === true
    },
    async closeTerminal(id) {
      const result = await callBridge(api => api.ai.terminal({ action: 'close', id }))
      return result.ok && asRecord(result.value)?.closed === true
    },
    async listAgents(sessionId) {
      const result = await callBridge(api => api.ai.agents({ action: 'list', sessionId }))
      const agents = asRecord(result.ok ? result.value : null)?.agents
      return Array.isArray(agents) ? agents as AiAgentState[] : []
    },
    async launchAgent(role, task, sessionId, mode) {
      const result = await callBridge(api => api.ai.agents({ action: 'launch', role, task, sessionId, mode, document: backend?.rawDocument() }))
      const agent = asRecord(result.ok ? result.value : null)?.agent
      return agent ? agent as AiAgentState : null
    },
    async postAgent(to, body, sessionId) {
      const result = await callBridge(api => api.ai.agents({ action: 'post', to, body, sessionId }))
      return result.ok && Boolean(asRecord(result.value)?.message)
    },
    async cancelAgent(id) {
      const result = await callBridge(api => api.ai.agents({ action: 'cancel', id }))
      return result.ok && asRecord(result.value)?.cancelled === true
    },
    async getAgentEvidence(sessionId) {
      const result = await callBridge(api => api.ai.agents({ action: 'evidence', sessionId }))
      const value = asRecord(result.ok ? result.value : null)
      return {
        graphs: Array.isArray(value?.graphs) ? value.graphs as AiEvidenceSnapshot['graphs'] : [],
        artifacts: Array.isArray(value?.artifacts) ? value.artifacts as AiEvidenceSnapshot['artifacts'] : [],
      }
    },
    async listMemory(includeArchived = false) {
      const result = await callBridge(api => api.ai.memory({ action: 'list', includeArchived }))
      const records = asRecord(result.ok ? result.value : null)?.records
      return Array.isArray(records) ? records as AiMemoryRecord[] : []
    },
    async searchMemory(query) {
      const result = await callBridge(api => api.ai.memory({ action: 'search', query }))
      const records = asRecord(result.ok ? result.value : null)?.records
      return Array.isArray(records) ? records as AiMemoryRecord[] : []
    },
    async rememberMemory(input) {
      const result = await callBridge(api => api.ai.memory({ action: 'remember', ...input }))
      const record = asRecord(result.ok ? result.value : null)?.record
      return record ? record as AiMemoryRecord : null
    },
    async updateMemory(id, patch) {
      const result = await callBridge(api => api.ai.memory({ action: 'update', id, ...patch }))
      const record = asRecord(result.ok ? result.value : null)?.record
      return record ? record as AiMemoryRecord : null
    },
    async setMemoryPinned(id, pinned) {
      const result = await callBridge(api => api.ai.memory({ action: 'pin', id, pinned }))
      const record = asRecord(result.ok ? result.value : null)?.record
      return record ? record as AiMemoryRecord : null
    },
    async setMemoryArchived(id, archived) {
      const result = await callBridge(api => api.ai.memory({ action: 'archive', id, archived }))
      const record = asRecord(result.ok ? result.value : null)?.record
      return record ? record as AiMemoryRecord : null
    },
    async deleteMemory(id) {
      const result = await callBridge(api => api.ai.memory({ action: 'delete', id }))
      return result.ok && asRecord(result.value)?.removed === true
    },
    async getMemorySettings() {
      const result = await callBridge(api => api.ai.memory({ action: 'getSettings' }))
      const settings = asRecord(result.ok ? result.value : null)?.settings
      if (!settings) throw new Error(result.ok ? '记忆设置格式无效' : result.message)
      return settings as AiMemorySettings
    },
    async updateMemorySettings(patch) {
      const result = await callBridge(api => api.ai.memory({ action: 'settings', ...patch }))
      const settings = asRecord(result.ok ? result.value : null)?.settings
      if (!settings) throw new Error(result.ok ? '记忆设置格式无效' : result.message)
      return settings as AiMemorySettings
    },
    async memoryStats() {
      const result = await callBridge(api => api.ai.memory({ action: 'stats' }))
      const stats = asRecord(result.ok ? result.value : null)?.stats
      return stats ? stats as { active: number; archived: number; corrupted: number } : { active: 0, archived: 0, corrupted: 0 }
    },
    async importAttachments(files, document) {
      const result = await callBridge(api => api.ai.importAttachments(files ? { files } : {}))
      if (!result.ok) return { ok: false, message: result.message, code: result.code }
      if (!Array.isArray(result.value)) return { ok: false, message: '附件收件结果格式无效', code: 'E_ATTACHMENT_MALFORMED' }
      try {
        const current = document ?? backend?.rawDocument() as DocumentLike | undefined
        if (!current) return { ok: false, message: '当前设计不可用', code: 'E_DOCUMENT_UNAVAILABLE' }
        return { ok: true, attachments: await analyzeAttachments(result.value as IncomingAttachmentLike[], current) }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error), code: 'E_ATTACHMENT_ANALYSIS_FAILED' }
      }
    },
  }
}

/** 供"关于/帮助"面板与 E2E 断言用：当前是否连上主进程。 */
export function isDesktopBridgeAvailable(): boolean {
  return getDesktopBridge() !== null
}

export type { IpcEnvelope }
