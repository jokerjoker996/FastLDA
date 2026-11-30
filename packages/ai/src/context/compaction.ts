/** 有界、可解释的确定性历史压缩；不额外调用模型，不伪造语义摘要。 */

import { normalizeHistory } from '../harness/types'
import type { HarnessHistoryMessage } from '../harness/types'

export interface CompactedHistory {
  messages: HarnessHistoryMessage[]
  compacted: boolean
  omittedCount: number
  originalChars: number
  summary?: string
}

export function compactHistory(value: readonly HarnessHistoryMessage[] | undefined): CompactedHistory {
  const clean = (value ?? []).filter(item => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string' && item.content.trim())
  const messages = normalizeHistory(clean)
  const originalChars = clean.reduce((sum, item) => sum + item.content.length, 0)
  const omittedCount = Math.max(0, clean.length - messages.length)
  const overflow = originalChars > 24_000
  if (omittedCount === 0 && !overflow) return { messages, compacted: false, omittedCount: 0, originalChars }
  const omitted = clean.slice(0, omittedCount)
  const excerpts = omitted.slice(-12).map(item => `${item.role === 'user' ? '用户' : '助手'}：${item.content.trim().replace(/\s+/g, ' ').slice(0, 240)}`)
  const summary = [
    `较早历史已压缩：原始 ${clean.length} 条、${originalChars} 字符；保留最近 ${messages.length} 条。`,
    overflow && omittedCount === 0 ? '部分较早内容因字符预算未进入当前上下文。' : '',
    excerpts.length ? '以下为省略消息的原文摘录（不是模型生成的语义总结）：' : '',
    ...excerpts,
  ].filter(Boolean).join('\n')
  return { messages, compacted: true, omittedCount, originalChars, summary }
}
