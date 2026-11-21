/**
 * 内核返回值解包（`PreviewSession | CommandResult` → 统一的 AI 侧语义）
 *
 * 背景（核心契约 2026-11 对齐）：内核的 `bus.preview()` 在失败时**返回**
 * `CommandResult{ok:false, error}` 而不是抛异常；`bus.rejectPreview()` 也返回 `CommandResult`。
 * 为了让主进程适配层保持"一行透传"，`CommandGatewayPort` 接受这两种返回形态，
 * 解包责任集中在这里，避免每个调用点各写一遍。
 *
 * 判定只看结构：`ok: boolean` 存在 → 它是 `CommandResult`；否则必须是 `PreviewSession`（有 `id` + `commands`）。
 * 内核错误码不会丢失：它进 `AiError.detail.kernelCode`，`conflict` 原样带过去，
 * 因此界面仍然只看一套错误码（04 §8：版本/预览/事务类错误一律用内核码）。
 */

import { AiError } from './errors'
import type { AiErrorCode, AiErrorDetail } from './errors'
import type { CommandErrorLike, CommandResultLike, PreviewSessionLike } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `ok` 是布尔 → 这是 `CommandResult`（成功或失败） */
export function isCommandResultLike(value: unknown): value is CommandResultLike {
  return isRecord(value) && typeof value.ok === 'boolean'
}

/** 有 `id` 字符串与 `commands` 数组、且没有 `ok` → 这是 `PreviewSession` */
export function isPreviewSessionLike(value: unknown): value is PreviewSessionLike {
  if (!isRecord(value)) return false
  if (typeof value.ok === 'boolean') return false
  return typeof value.id === 'string' && Array.isArray(value.commands)
}

/**
 * 内核错误码 → AI 错误码（**只**决定 AI 面板的错误分类；内核码保留在 `detail.kernelCode`）。
 * 版本/预览/事务类错误不在这里"翻译"，而是靠 `conflict` + `kernelCode` 让上层识别。
 */
function aiCodeForKernelError(code: string | undefined): AiErrorCode {
  if (code === undefined) return 'AI_E_VALIDATION_FAILED'
  if (code === 'E_REVISION_CONFLICT' || code === 'E_PREVIEW_STALE' || code === 'E_PREVIEW_NOT_FOUND') {
    return 'AI_E_VALIDATION_FAILED'
  }
  if (code === 'E_UNKNOWN_COMMAND' || code === 'E_UNKNOWN_COMPONENT' || code === 'E_INVALID_PARAM' || code === 'E_SCHEMA') {
    return 'AI_E_PLAN_INVALID'
  }
  return 'AI_E_VALIDATION_FAILED'
}

/** 内核 `CommandError` → `AiError`（保留 kernelCode / conflict / refs） */
export function commandErrorToAiError(error: CommandErrorLike | undefined, fallbackMessage: string): AiError {
  const message = error?.message !== undefined && error.message.length > 0 ? error.message : fallbackMessage
  const detail: AiErrorDetail = {}

  if (typeof error?.code === 'string') detail.kernelCode = error.code
  if (error?.conflict !== undefined) detail.conflict = error.conflict
  if (error?.refs !== undefined) detail.refs = error.refs
  if (error?.code === 'E_REVISION_CONFLICT' || error?.code === 'E_PREVIEW_STALE') {
    detail.hintKey = 'ai.turn.rereadContext'
  } else if (error?.code === 'E_PREVIEW_NOT_FOUND') {
    // 预览句柄失效只需要重新生成预览，**不要求**重读上下文
    detail.hintKey = 'ai.turn.regeneratePreview'
  }

  return new AiError(aiCodeForKernelError(error?.code), message, detail)
}

/**
 * 把网关返回的"预览或失败结果"解开成 `PreviewSessionLike`。
 * 失败时抛 `AiError`（带 `kernelCode` / `conflict`），供上层统一 `catch`。
 */
export function asPreviewSession(
  result: PreviewSessionLike | CommandResultLike,
  fallbackMessage = '内核拒绝生成预览',
): PreviewSessionLike {
  if (isCommandResultLike(result)) {
    if (result.ok) {
      // 内核理论上不会在成功时返回 CommandResult，但适配层可能把 session 包进 result；
      // 这种情况属于契约违例，明确报错而不是"猜"。
      throw new AiError('AI_E_VALIDATION_FAILED', '网关返回了成功的 CommandResult 但没有 PreviewSession（契约违例）')
    }
    throw commandErrorToAiError(result.error, fallbackMessage)
  }
  if (!isPreviewSessionLike(result)) {
    throw new AiError('AI_E_VALIDATION_FAILED', '网关返回的预览结构不符合约定')
  }
  return result
}

/**
 * `rejectPreview` 的返回值：`void` 视为成功；`CommandResult{ok:false}` 返回其 error。
 */
export function readRejectFailure(result: void | CommandResultLike): CommandErrorLike | null {
  if (result === undefined || result === null) return null
  if (!isCommandResultLike(result)) return null
  if (result.ok) return null
  return result.error ?? { code: 'E_INTERNAL', message: '丢弃预览失败' }
}
