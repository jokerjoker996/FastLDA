import type { TokenUsage } from '../types'

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** 读取普通响应与 SSE 共用的 token 用量；旧服务缺少字段时保留 null。 */
export function readTokenUsage(value: unknown): TokenUsage {
  const usage = asRecord(value)
  const promptDetails = asRecord(usage.prompt_tokens_details)
  return {
    promptTokens: readNumber(usage.prompt_tokens),
    completionTokens: readNumber(usage.completion_tokens),
    cachedTokens: readNumber(promptDetails.cached_tokens ?? usage.cached_tokens),
  }
}
