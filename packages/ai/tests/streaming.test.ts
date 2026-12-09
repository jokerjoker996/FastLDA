import { describe, expect, it } from 'vitest'
import { compactHistory, createModelClient, parseCompletion, readCompletionStream } from '../src/index'
import { createFakeClock, createScriptedFetch, createSelectiveTimers, makeProfile, silentLogger } from './helpers'
import type { FetchLike, ReadableBodyLike } from '../src/types'

function bodyFrom(chunks: string[]): ReadableBodyLike {
  return { getReader: () => {
    let index = 0
    return { read: async () => index < chunks.length ? { done: false, value: new TextEncoder().encode(chunks[index++]!) } : { done: true } }
  } }
}

describe('SSE 与上下文压缩 · AAA', () => {
  it('AAA: 分片 SSE 聚合正文和 tool_calls，兼容 CRLF', async () => {
    // Arrange
    const chunks = [
      'data: {"model":"step-5-stream","choices":[{"delta":{"content":"你"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"好","tool_calls":[{"index":0,"id":"call_1","function":{"name":"design__","arguments":"{\\"a\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"get_state","arguments":"1}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":6}}}\n\ndata: [DONE]\n\n',
    ]
    const tokens: string[] = []
    // Act
    const result = await readCompletionStream(bodyFrom(chunks), token => tokens.push(token))
    // Assert
    expect(tokens).toEqual(['你', '好'])
    expect(result.content).toBe('你好')
    expect(result.toolCalls[0]).toMatchObject({ id: 'call_1', function: { name: 'design__get_state', arguments: '{"a":1}' } })
    expect(result.finishReason).toBe('tool_calls')
    expect(result.responseModel).toBe('step-5-stream')
    expect(result.usage).toEqual({ promptTokens: 9, completionTokens: 2, cachedTokens: 6 })
  })

  it('AAA: 非流式和流式 reasoning_content 与回答正文分别保留', async () => {
    // Arrange
    const nonStream = parseCompletion(JSON.stringify({
      choices: [{ message: { content: '最终答案', reasoning_content: '先分析，再验证。' }, finish_reason: 'stop' }],
    }), 'step-5')
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"先分析","content":""}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"，再验证。","content":"最终答案"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ]
    const reasoning: string[] = []
    // Act
    const streamed = await readCompletionStream(bodyFrom(chunks), () => undefined, text => reasoning.push(text))
    // Assert
    expect(nonStream).toMatchObject({ content: '最终答案', reasoningContent: '先分析，再验证。' })
    expect(streamed).toMatchObject({ content: '最终答案', reasoningContent: '先分析，再验证。' })
    expect(reasoning).toEqual(['先分析', '，再验证。'])
  })

  it('AAA: 模型客户端在 onToken 存在时发送 stream=true', async () => {
    // Arrange
    let stream = false
    const fetchImpl: FetchLike = async (_url, init) => {
      stream = (JSON.parse(init.body) as { stream: boolean }).stream
      return {
        ok: true, status: 200, headers: { get: () => 'text/event-stream' },
        body: bodyFrom(['data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n']),
        text: async () => { throw new Error('流式路径不应读取完整 text') },
      }
    }
    const client = createModelClient({ fetch: fetchImpl, clock: createFakeClock(), timers: createSelectiveTimers(), logger: silentLogger })
    // Act
    const result = await client.chat({ profile: makeProfile({ capabilities: { ...makeProfile().capabilities, streaming: 'verified' } }), messages: [{ role: 'user', content: 'test' }], onToken: () => undefined })
    // Assert
    expect(stream).toBe(true)
    expect(result.content).toBe('完成')
  })

  it('AAA: 长历史保留最近消息，并产生省略计数和原文摘录摘要', () => {
    // Arrange
    const history = Array.from({ length: 24 }, (_, index) => ({ role: 'user' as const, content: `第 ${index + 1} 条原始需求` }))
    // Act
    const compacted = compactHistory(history)
    // Assert
    expect(compacted.compacted).toBe(true)
    expect(compacted.omittedCount).toBe(8)
    expect(compacted.messages).toHaveLength(16)
    expect(compacted.messages.at(-1)?.content).toBe('第 24 条原始需求')
    expect(compacted.summary).toContain('原始 24 条')
    expect(compacted.summary).toContain('原文摘录')
  })
})
