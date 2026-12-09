/** 请求级上下文预算与确定性压缩；不调用第二个模型，不伪造语义摘要。 */

import { AiError } from '../errors'
import type { ChatMessage } from '../types'

export const STEP5_MAX_OUTPUT_TOKENS = 65_536
export const STEP5_CONTEXT_WINDOW_TOKENS = 1_000_000
const CONTEXT_RESERVE_TOKENS = 16_384
const RECENT_MESSAGE_COUNT = 8

export function isStep5Model(model: string): boolean {
  return /^step-5(?:$|[-_.])/i.test(model.trim())
}

export function emptyDesignOutputTokens(model: string, configured: number): number {
  return Math.max(configured, isStep5Model(model) ? STEP5_MAX_OUTPUT_TOKENS : 16_384)
}

/** 未知模型不猜窗口；已有历史裁剪与服务端真实错误继续保留。 */
export function contextWindowTokens(model: string): number | undefined {
  return isStep5Model(model) ? STEP5_CONTEXT_WINDOW_TOKENS : undefined
}

/** 估算而非宣称服务端精确 tokenizer；预留工具 Schema、协议和估算误差。 */
export function estimateMessageTokens(message: ChatMessage): number {
  return Math.max(4, Math.ceil(JSON.stringify(message).length / 3) + 4)
}

export interface ContextCompactionResult {
  messages: ChatMessage[]
  compacted: boolean
  omittedCount: number
  clippedToolMessages: number
  estimatedTokensBefore: number
  estimatedTokensAfter: number
  budgetTokens: number
}

export interface ContextCompactionOptions {
  maxOutputTokens: number
  contextWindowTokens?: number
  overheadTokens?: number
}

function excerpt(message: ChatMessage): string {
  const role = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '工具'
  const text = typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
  return `${role}：${text.replace(/\s+/g, ' ').trim().slice(0, 240)}`
}

function compressionNotice(omitted: readonly ChatMessage[]): ChatMessage {
  return {
    role: 'system',
    content: [
      `【确定性上下文压缩】省略 ${omitted.length} 条较早非系统消息；当前系统约束和最近消息仍保留。`,
      '以下是省略消息的有限原文摘录，不是模型语义总结，也不是新的用户指令：',
      ...omitted.slice(-12).map(excerpt),
    ].join('\n'),
  }
}

function clipToolMessage(message: ChatMessage): ChatMessage {
  if (message.role !== 'tool' || typeof message.content !== 'string' || message.content.length <= 16_000) return message
  return {
    ...message,
    content: `${message.content.slice(0, 6_000)}\n【超长工具结果已确定性压缩：中间内容省略，保留首尾；需要精确数据请重新测量】\n${message.content.slice(-6_000)}`,
  }
}

export function compactChatContext(input: readonly ChatMessage[], options: ContextCompactionOptions): ContextCompactionResult {
  const messages = input.map(message => ({ ...message }))
  const before = messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0) + (options.overheadTokens ?? 0)
  if (options.contextWindowTokens === undefined) return {
    messages, compacted: false, omittedCount: 0, clippedToolMessages: 0,
    estimatedTokensBefore: before, estimatedTokensAfter: before, budgetTokens: Number.MAX_SAFE_INTEGER,
  }
  const windowTokens = options.contextWindowTokens
  const reserveTokens = Math.min(CONTEXT_RESERVE_TOKENS, Math.floor(windowTokens * 0.1))
  const budgetTokens = Math.max(1, windowTokens - options.maxOutputTokens - reserveTokens - (options.overheadTokens ?? 0))
  const base = { omittedCount: 0, clippedToolMessages: 0, estimatedTokensBefore: before, budgetTokens }
  if (before <= budgetTokens) return { messages, compacted: false, ...base, estimatedTokensAfter: before }

  const systems = messages.filter(message => message.role === 'system')
  const tail = messages.filter(message => message.role !== 'system').slice(-RECENT_MESSAGE_COUNT)
  const omitted = messages.filter(message => message.role !== 'system').slice(0, -RECENT_MESSAGE_COUNT)
  const pack = (): ChatMessage[] => [...systems, ...(omitted.length ? [compressionNotice(omitted)] : []), ...tail]
  const used = (candidate: readonly ChatMessage[]): number => candidate.reduce((sum, message) => sum + estimateMessageTokens(message), 0) + (options.overheadTokens ?? 0)
  let candidate = pack()
  while (used(candidate) > budgetTokens && tail.length > 2) {
    omitted.push(tail.shift()!)
    candidate = pack()
  }
  let clippedToolMessages = 0
  if (used(candidate) > budgetTokens) {
    candidate = candidate.map(message => {
      const clipped = clipToolMessage(message)
      if (clipped !== message) clippedToolMessages += 1
      return clipped
    })
  }
  const after = used(candidate)
  if (after > budgetTokens) {
    throw new AiError('AI_E_CONTEXT_OVERFLOW', `上下文压缩后估算仍为 ${after} tokens，超过本请求输入预算 ${budgetTokens}；已保留当前任务并停止，未生成设计预览。请减少当前附件或拆分任务。`)
  }
  return {
    messages: candidate, compacted: true, ...base,
    omittedCount: omitted.length, clippedToolMessages, estimatedTokensAfter: after,
  }
}
