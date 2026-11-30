import { AiError } from '../errors'
import type { ReadableBodyLike, ToolCallLike } from '../types'

export interface StreamedCompletion {
  content: string
  toolCalls: ToolCallLike[]
  finishReason: string | null
  usage: { promptTokens: number | null; completionTokens: number | null }
}

/** OpenAI 兼容 SSE：正文增量与 tool_calls 分片分别聚合。 */
export async function readCompletionStream(body: ReadableBodyLike, onToken: (text: string) => void): Promise<StreamedCompletion> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let content = ''
  let finishReason: string | null = null
  const calls = new Map<number, ToolCallLike>()
  let usage: { promptTokens: number | null; completionTokens: number | null } = { promptTokens: null, completionTokens: null }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = /\r?\n\r?\n/.exec(buffer)
      while (boundary) {
        const event = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        boundary = /\r?\n\r?\n/.exec(buffer)
        for (const line of event.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') continue
          let parsed: Record<string, unknown>
          try { parsed = JSON.parse(data) as Record<string, unknown> }
          catch (error) { throw new AiError('AI_E_BAD_RESPONSE', `流式响应包含非法 JSON：${error instanceof Error ? error.message : '未知解析错误'}`) }
          if (parsed.error) throw new AiError('AI_E_SERVER', '流式模型返回错误')
          if (parsed.usage && typeof parsed.usage === 'object') {
            const record = parsed.usage as Record<string, unknown>
            usage = {
              promptTokens: typeof record.prompt_tokens === 'number' ? record.prompt_tokens : null,
              completionTokens: typeof record.completion_tokens === 'number' ? record.completion_tokens : null,
            }
          }
          const choices = Array.isArray(parsed.choices) ? parsed.choices : []
          for (const choiceValue of choices) {
            if (typeof choiceValue !== 'object' || choiceValue === null) continue
            const choice = choiceValue as Record<string, unknown>
            const delta = typeof choice.delta === 'object' && choice.delta !== null ? choice.delta as Record<string, unknown> : {}
            const text = typeof delta.content === 'string' ? delta.content : ''
            if (text) { content += text; onToken(text) }
            if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason
            const deltas = Array.isArray(delta.tool_calls) ? delta.tool_calls : []
            for (const item of deltas) {
              if (typeof item !== 'object' || item === null) continue
              const call = item as Record<string, unknown>
              const index = typeof call.index === 'number' ? call.index : 0
              const existing = calls.get(index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } }
              if (typeof call.id === 'string') existing.id = call.id
              const fn = typeof call.function === 'object' && call.function !== null ? call.function as Record<string, unknown> : {}
              if (typeof fn.name === 'string') existing.function.name += fn.name
              if (typeof fn.arguments === 'string') existing.function.arguments += fn.arguments
              calls.set(index, existing)
            }
          }
        }
      }
      if (buffer.length > 8 * 1024 * 1024) throw new AiError('AI_E_BAD_RESPONSE', '流式事件超过 8 MB 上限')
    }
  } finally { reader.releaseLock?.() }
  return {
    content,
    toolCalls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([index, call]) => ({ ...call, id: call.id || `call_${index}` })),
    finishReason,
    usage,
  }
}
