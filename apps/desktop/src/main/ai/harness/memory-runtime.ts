/** 长期记忆运行时：按需召回、低频摘要与受控模型工具。 */

import type { AiTurnResult, HarnessToolContext } from '@fastlda/ai'
import type { ApprovalBroker, HostToolRegistry } from './host-tools'
import { createMemoryStore, sanitizeMemoryText } from './memory-store'
import type { MemoryStore } from './memory-store'
import type { MemoryKind } from './memory-types'

export interface MemoryRuntimeOptions {
  appDataDir: string
  approvals: ApprovalBroker
  disabledTools?: () => ReadonlySet<string>
  now?: () => number
  newId?: () => string
}

export interface MemoryRuntime {
  store: MemoryStore
  tools: HostToolRegistry
  instructions(input: { query: string; base: string }): Promise<string>
  captureTurn(input: { sessionId: string; runId: string; prompt: string; result: AiTurnResult }): Promise<unknown | null>
}

const WRITABLE_KINDS = new Set<MemoryKind>(['preference', 'fact', 'instruction'])
const schema = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', additionalProperties: false, properties, required })
const text = (args: Record<string, unknown>, key: string, fallback = ''): string => typeof args[key] === 'string' ? (args[key] as string).trim() : fallback

export function createMemoryRuntime(options: MemoryRuntimeOptions): MemoryRuntime {
  const store = createMemoryStore(options.appDataDir, { ...(options.now ? { now: options.now } : {}), ...(options.newId ? { newId: options.newId } : {}) })
  const definitions = [
    { name: 'memory.search', permission: 'R0' as const, description: '按当前问题检索本地长期记忆，不调用外部服务', parameters: schema({ query: { type: 'string' }, limit: { type: 'number', minimum: 1, maximum: 12 } }, ['query']) },
    { name: 'memory.list', permission: 'R0' as const, description: '列出本地记忆及来源、可信度和使用状态', parameters: schema({ includeArchived: { type: 'boolean' } }) },
    { name: 'memory.remember', permission: 'W4' as const, description: '保存一条偏好、事实或指令；模型内容始终标为未验证', parameters: schema({ kind: { type: 'string', enum: ['preference', 'fact', 'instruction'] }, text: { type: 'string', maxLength: 4000 }, tags: { type: 'array', items: { type: 'string' }, maxItems: 12 }, importance: { type: 'number', minimum: 0, maximum: 1 } }, ['kind', 'text']) },
    { name: 'memory.archive', permission: 'W4' as const, description: '归档不再适用的记忆，保留历史而不删除', parameters: schema({ id: { type: 'string' } }, ['id']) },
  ]
  const allowed = (name: string, context?: HarnessToolContext): boolean => options.disabledTools?.().has(name) !== true
    && !(context?.mode === 'plan' && (name === 'memory.remember' || name === 'memory.archive'))
    && (!context?.enabledTools || context.enabledTools.includes(name))
  const tools: HostToolRegistry = {
    refresh: async () => undefined,
    definitions: () => definitions.map(({ parameters: _parameters, ...definition }) => ({ ...definition, fields: [] })),
    schemas: context => definitions.filter(item => allowed(item.name, context)).map(item => ({ type: 'function' as const, function: { name: item.name, description: item.description, parameters: item.parameters } })),
    permissionOf: name => definitions.find(item => item.name === name)?.permission ?? null,
    execute: async (caller, name, args, context = { aiRunId: 'direct', sessionId: 'direct', mode: 'approval' }) => {
      try {
        if (caller !== 'model') throw new Error('AI_E_PERMISSION_DENIED: 记忆工具只能由 harness 调用')
        if (!allowed(name, context)) throw new Error('AI_E_PERMISSION_DENIED: 记忆工具在当前模式或角色下不可用')
        if (name === 'memory.search') return { ok: true, result: { records: await store.search(text(args, 'query'), typeof args.limit === 'number' ? args.limit : 8) } }
        if (name === 'memory.list') return { ok: true, result: { records: await store.list({ includeArchived: args.includeArchived === true }) } }
        if (name === 'memory.remember') {
          const kind = text(args, 'kind') as MemoryKind
          const content = text(args, 'text')
          if (!WRITABLE_KINDS.has(kind)) throw new Error('E_MEMORY_KIND: 只能保存 preference、fact 或 instruction')
          if (!content) throw new Error('E_MEMORY_EMPTY: 记忆正文不能为空')
          if (!await options.approvals.request({ toolName: name, summary: `保存长期记忆：${content.slice(0, 100)}`, args, context })) throw new Error('AI_E_PERMISSION_DENIED: 用户拒绝了保存记忆')
          const record = await store.remember({
            kind, text: content,
            tags: Array.isArray(args.tags) ? args.tags.filter((item): item is string => typeof item === 'string') : [],
            origin: 'model', verification: 'unverified',
            source: { sessionId: context.sessionId, runId: context.aiRunId },
            importance: typeof args.importance === 'number' ? args.importance : 0.5,
            confidence: 0.4,
          })
          return { ok: true, result: { record } }
        }
        if (name === 'memory.archive') {
          const id = text(args, 'id')
          if (!await options.approvals.request({ toolName: name, summary: `归档记忆：${id}`, args, context })) throw new Error('AI_E_PERMISSION_DENIED: 用户拒绝了归档记忆')
          return { ok: true, result: { record: await store.update(id, { status: 'archived' }) } }
        }
        throw new Error('E_MEMORY_TOOL_UNKNOWN')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, code: message.match(/^(AI_E_[A-Z_]+|E_[A-Z_]+)/)?.[1] ?? 'E_MEMORY_FAILED', message: message.slice(0, 800) }
      }
    },
  }
  return {
    store,
    tools,
    async instructions({ query, base }) {
      const recalled = await store.recall(query)
      return recalled.text ? `${base}${base.trim() ? '\n\n' : ''}${recalled.text}` : base
    },
    async captureTurn({ sessionId, runId, prompt, result }) {
      if (!result.ok || !prompt.trim()) return null
      const completed = await store.nextTurnSequence(sessionId)
      if (completed % 4 !== 0) return null
      const answer = result.assistantText ?? result.intent ?? ''
      if (!answer.trim()) return null
      const content = sanitizeMemoryText(`任务：${prompt.trim().slice(0, 300)}\n结果：${answer.trim().slice(0, 500)}`, 1000)
      if (!content.text) return null
      return store.remember({
        kind: 'episode', text: content.text, origin: 'summary', verification: 'unverified',
        source: { sessionId, runId }, importance: 0.25, confidence: 0.3,
      })
    },
  }
}
