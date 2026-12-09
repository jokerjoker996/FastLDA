import { describe, expect, it } from 'vitest'
import { compactChatContext, contextWindowTokens, emptyDesignOutputTokens, STEP5_MAX_OUTPUT_TOKENS } from '../src/index'
import type { ChatMessage } from '../src/index'

describe('模型上下文预算与压缩 · AAA', () => {
  it('AAA: Step 5 使用 1M 上下文与 64K 输出，其他模型不套用', () => {
    expect(emptyDesignOutputTokens('step-5', 2048)).toBe(STEP5_MAX_OUTPUT_TOKENS)
    expect(emptyDesignOutputTokens('step-5', 100_000)).toBe(100_000)
    expect(emptyDesignOutputTokens('local-model', 2048)).toBe(16_384)
    expect(contextWindowTokens('step-5')).toBe(1_000_000)
  })

  it('AAA: 未超预算不压缩、不改写内容', () => {
    const messages: ChatMessage[] = [{ role: 'system', content: '约束' }, { role: 'user', content: '当前任务' }]
    const result = compactChatContext(messages, { maxOutputTokens: 256, contextWindowTokens: 32_768 })
    expect(result.compacted).toBe(false)
    expect(result.messages).toEqual(messages)
  })

  it('AAA: 超限省略较早消息并保留系统约束、原文提要和最近任务', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: '必须保留的原生几何契约' },
      ...Array.from({ length: 30 }, (_, index): ChatMessage => ({ role: index % 2 ? 'assistant' : 'user', content: `第 ${index} 条 ${'历史'.repeat(500)}` })),
      { role: 'user', content: '当前四旋翼任务' },
    ]
    const result = compactChatContext(messages, { maxOutputTokens: 1024, contextWindowTokens: 8192 })
    expect(result.compacted).toBe(true)
    expect(result.omittedCount, JSON.stringify({ before: result.estimatedTokensBefore, after: result.estimatedTokensAfter, budget: result.budgetTokens, roles: result.messages.map(message => message.role) })).toBeGreaterThan(0)
    expect(result.estimatedTokensAfter).toBeLessThanOrEqual(result.budgetTokens)
    expect(result.messages[0]?.content).toBe('必须保留的原生几何契约')
    expect(result.messages.at(-1)?.content).toBe('当前四旋翼任务')
    expect(JSON.stringify(result.messages)).toContain('有限原文摘录')
  })

  it('AAA: 超长工具结果保留首尾和显式压缩标记', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: '几何测量契约' },
      { role: 'assistant', content: '准备测量' },
      { role: 'tool', content: `START${'x'.repeat(50_000)}END`, tool_call_id: 'measure-1' },
      { role: 'user', content: '继续当前任务' },
    ]
    const result = compactChatContext(messages, { maxOutputTokens: 2048, contextWindowTokens: 20_000 })
    expect(result.compacted).toBe(true)
    expect(result.clippedToolMessages).toBe(1)
    const content = result.messages.find(message => message.role === 'tool')?.content
    expect(content).toContain('START')
    expect(content).toContain('END')
    expect(content).toContain('超长工具结果已确定性压缩')
  })

  it('AAA: 当前任务本身无法装入时明确停止，不静默删除', () => {
    const messages: ChatMessage[] = [{ role: 'system', content: '约束' }, { role: 'user', content: '当前任务'.repeat(10_000) }]
    expect(() => compactChatContext(messages, { maxOutputTokens: 1024, contextWindowTokens: 4096 }))
      .toThrowError(expect.objectContaining({ code: 'AI_E_CONTEXT_OVERFLOW' }))
  })
})
