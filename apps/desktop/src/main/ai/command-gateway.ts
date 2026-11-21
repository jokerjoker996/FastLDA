/**
 * `CommandBus` → `CommandGatewayPort` 适配器（主进程）
 *
 * 为什么需要它：AI 侧与核心契约侧对"失败"的表达方式不同——
 * - 内核 `preview()` **返回** `PreviewSession | CommandResult`（失败不抛异常）；
 * - AI 侧希望失败能被统一 `catch`，并保留内核错误码与 `conflict`。
 *
 * 这一层只做**形状映射**，不做任何语义改写：
 * - 成功：`PreviewSession` → `PreviewSessionLike`（丢弃 `shadowDocument`，它是给视口渲染的候选文档）；
 * - 失败：`CommandResult{ok:false}` 原样透传成 `CommandResultLike`，由 `packages/ai` 的
 *   `asPreviewSession()` 解包成 `AiError`（`detail.kernelCode` / `detail.conflict` 保真）。
 *
 * 约束：
 * - **不 import `@fastlda/core`**：用结构类型描述 `CommandBus`，避免跨包编译耦合
 *   （也保证 `packages/ai` 依旧零依赖；本文件属于主进程，允许 `node:*`，但这里连 `node:*` 都不需要）。
 * - `diff[].path` 的段可能是 **number**（数组下标，决策 D4），一律**保持原样**，
 *   绝不当成 RFC-6901 字符串拼接。
 */

import { isCommandResultLike } from '@fastlda/ai'
import type {
  CommandErrorLike,
  CommandGatewayPort,
  CommandResultLike,
  CommandWarningLike,
  DesignCommand,
  PreviewSessionLike,
  RevisionConflict,
} from '@fastlda/ai'

/* ────────────────────────── 内核侧结构（鸭子类型） ────────────────────────── */

export interface CoreWarningLike {
  code: string
  message: string
  refs?: Record<string, unknown>
}

export interface CoreErrorLike {
  code: string
  message: string
  refs?: Record<string, unknown>
  conflict?: RevisionConflict
}

export interface CorePreviewDiffEntry {
  componentId: string
  path: readonly (string | number)[]
  before: unknown
  after: unknown
}

export interface CorePreviewSessionLike {
  id: string
  baseRevision: number
  commands: readonly DesignCommand[]
  affectedIds: readonly string[]
  warnings?: readonly CoreWarningLike[]
  diff?: readonly CorePreviewDiffEntry[]
  /** D13：预览的 shadow document（给视口渲染用；AI 侧忽略） */
  shadowDocument?: unknown
}

export interface CoreCommandResultLike {
  ok: boolean
  revision: number
  transactionId?: string
  affectedIds?: readonly string[]
  warnings?: readonly CoreWarningLike[]
  error?: CoreErrorLike
}

export interface CoreCommandBusLike {
  preview(
    commands: readonly DesignCommand[],
    opts: { source: string; baseRevision?: number; label?: string },
  ): CorePreviewSessionLike | CoreCommandResultLike
  applyPreview(previewId: string, expectedRevision: number, opts?: { label?: string }): CoreCommandResultLike
  /** 返回 `undefined` 表示"实现不回报结果"（视为成功） */
  rejectPreview(previewId: string): CoreCommandResultLike | undefined
}

/* ────────────────────────── 形状映射 ────────────────────────── */

function toWarnings(warnings: readonly CoreWarningLike[] | undefined): CommandWarningLike[] {
  if (warnings === undefined) return []
  return warnings.map((warning) => ({
    code: String(warning.code),
    message: String(warning.message),
    ...(warning.refs === undefined
      ? {}
      : { refs: warning.refs as unknown as CommandWarningLike['refs'] }),
  }))
}

export function toPreviewSessionLike(session: CorePreviewSessionLike): PreviewSessionLike {
  const diff = (session.diff ?? []).map((entry) => ({
    componentId: String(entry.componentId),
    // number 段保持 number（数组下标），不转字符串、不拼 RFC-6901
    path: entry.path.map((segment) => (typeof segment === 'number' ? segment : String(segment))),
    before: entry.before,
    after: entry.after,
  }))

  return {
    id: session.id,
    baseRevision: session.baseRevision,
    commands: session.commands.map((command) => ({ ...command })),
    affectedIds: session.affectedIds.map(String),
    warnings: toWarnings(session.warnings),
    diff,
  }
}

export function toCommandResultLike(result: CoreCommandResultLike): CommandResultLike {
  const error: CommandErrorLike | undefined =
    result.error === undefined
      ? undefined
      : {
          code: result.error.code,
          message: result.error.message,
          ...(result.error.refs === undefined ? {} : { refs: result.error.refs as unknown as CommandErrorLike['refs'] }),
          ...(result.error.conflict === undefined ? {} : { conflict: result.error.conflict }),
        }

  return {
    ok: result.ok,
    revision: result.revision,
    ...(result.transactionId === undefined ? {} : { transactionId: result.transactionId }),
    affectedIds: (result.affectedIds ?? []).map(String),
    warnings: toWarnings(result.warnings),
    ...(error === undefined ? {} : { error }),
  }
}

/**
 * 组装适配器。用法（`main/index.ts`）：
 * ```ts
 * const ai = await createElectronAiModule({
 *   appDataDir: app.getPath('appData'),
 *   gateway: createCommandGateway(bus),
 *   lookup: createDesignLookup(bus),
 * })
 * ```
 */
export function createCommandGateway(bus: CoreCommandBusLike): CommandGatewayPort {
  return {
    preview(commands, opts) {
      const raw = bus.preview(commands, {
        source: opts.source,
        baseRevision: opts.baseRevision,
        ...(opts.label === undefined ? {} : { label: opts.label }),
      })
      // 内核用 `ok` 区分"结果"与"预览会话"：成功 → PreviewSession；失败 → CommandResult
      return isCommandResultLike(raw)
        ? toCommandResultLike(raw as CoreCommandResultLike)
        : toPreviewSessionLike(raw as CorePreviewSessionLike)
    },

    applyPreview(previewId, expectedRevision, opts) {
      const raw = bus.applyPreview(
        previewId,
        expectedRevision,
        opts === undefined || opts.label === undefined ? undefined : { label: opts.label },
      )
      return toCommandResultLike(raw)
    },

    rejectPreview(previewId) {
      const raw = bus.rejectPreview(previewId)
      // void 实现：视为成功；CommandResult：失败时由 AiService 识别 E_PREVIEW_NOT_FOUND
      return raw === undefined ? undefined : toCommandResultLike(raw)
    },
  }
}
