/** 跨会话咨询：一咨询一文件、原子落盘、幂等执行，不依赖具体 AI 服务。 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type ConversationConsultStatus = 'pending' | 'running' | 'answered' | 'failed' | 'cancelled'

export interface ConversationConsultRecord {
  schema: 'fastlda.conversation-consult/v1'
  /** 同时作为跨会话 correlationId。 */
  id: string
  fromSessionId: string
  toSessionId: string
  query: string
  status: ConversationConsultStatus
  response: string | null
  error: string | null
  depth: number
  createdAtMs: number
  updatedAtMs: number
}

/** 刻意不包含源会话身份、密钥、完整设计文档或任何服务实例。 */
export interface ConversationConsultRunnerInput {
  id: string
  sessionId: string
  query: string
  depth: number
  signal: AbortSignal
}

export type ConversationConsultRunnerResult = string | { response: string }
export interface ConversationConsultRunner {
  (input: ConversationConsultRunnerInput): Promise<ConversationConsultRunnerResult> | ConversationConsultRunnerResult
}

export interface CreateConversationConsultInput {
  /** 调用方可提供 correlationId；重复 ID 只有在请求内容一致时才幂等返回。 */
  id?: string
  /** 必须由服务端可信会话上下文提供，不能直接采用模型伪造的来源。 */
  fromSessionId: string
  toSessionId: string
  query: string
  depth?: number
  signal?: AbortSignal
}

export interface ConversationBridgeOptions {
  appDataDir: string
  /** 缺省时记录保持 pending，可由目标侧 complete/fail/cancel 完成。 */
  runner?: ConversationConsultRunner
  now?: () => number
  newId?: () => string
}

export interface ConversationBridge {
  /** 创建并持久化咨询；注入 runner 时自动开始执行，可用 respond(id) 等待本次执行。 */
  create(input: CreateConversationConsultInput): Promise<ConversationConsultRecord>
  /** 列出该会话发出或收到的咨询，按最近更新排序。 */
  list(sessionId: string): Promise<ConversationConsultRecord[]>
  get(id: string): Promise<ConversationConsultRecord | null>
  /** pending/running 执行一次；并发或重复 respond 复用同一执行，answered 直接返回。 */
  respond(id: string): Promise<ConversationConsultRecord>
  /** 目标侧手工完成；重复完成返回首次记录，不覆盖答复或重复执行副作用。 */
  complete(id: string, response: string): Promise<ConversationConsultRecord>
  fail(id: string, error: unknown): Promise<ConversationConsultRecord>
  cancel(id: string, reason?: string): Promise<ConversationConsultRecord>
}

export const CONVERSATION_CONSULT_LIMITS = {
  queryBytes: 16 * 1024,
  responseBytes: 64 * 1024,
  errorBytes: 4 * 1024,
  maxDepth: 2,
  recordsPerSession: 100,
} as const

const ACTIVE = new Set<ConversationConsultStatus>(['pending', 'running'])
const STATUSES = new Set<ConversationConsultStatus>(['pending', 'running', 'answered', 'failed', 'cancelled'])
const ALLOWED: Record<ConversationConsultStatus, ReadonlySet<ConversationConsultStatus>> = {
  pending: new Set(['running', 'answered', 'failed', 'cancelled']),
  running: new Set(['answered', 'failed', 'cancelled']),
  answered: new Set(),
  failed: new Set(),
  cancelled: new Set(),
}

function safeId(value: string): string {
  if (!/^[A-Za-z0-9_-]{2,100}$/.test(value)) throw new Error('E_CONSULT_ID: 会话或咨询 id 不合法')
  return value
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function sizedText(value: unknown, limit: number, code: string, label: string): string {
  if (typeof value !== 'string') throw new Error(`${code}: ${label}必须是字符串`)
  const clean = value.trim()
  if (!clean) throw new Error(`${code}: ${label}不能为空`)
  if (Buffer.byteLength(clean, 'utf8') > limit) throw new Error(`${code}: ${label}超过 ${limit} 字节`)
  return clean
}

function queryText(value: unknown): string {
  return sizedText(value, CONVERSATION_CONSULT_LIMITS.queryBytes, 'E_CONSULT_QUERY', '咨询问题')
}

function responseText(value: unknown): string {
  return sizedText(value, CONVERSATION_CONSULT_LIMITS.responseBytes, 'E_CONSULT_RESPONSE', '咨询答复')
}

function depthValue(value: unknown): number {
  const depth = value === undefined ? 0 : value
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 0 || depth > CONVERSATION_CONSULT_LIMITS.maxDepth) {
    throw new Error('E_CONSULT_DEPTH: 咨询深度必须是 0、1 或 2')
  }
  return depth
}

function errorText(error: unknown, fallback: string): string {
  const raw = typeof error === 'string' ? error.trim() : error instanceof Error ? error.message.trim() : String(error).trim()
  const value = raw || fallback
  let result = ''
  let bytes = 0
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > CONVERSATION_CONSULT_LIMITS.errorBytes) break
    result += character
    bytes += size
  }
  return result
}

function timestamp(value: unknown, code: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${code}: 时间戳不合法`)
  return value
}

function snapshot(record: ConversationConsultRecord): ConversationConsultRecord {
  return { ...record }
}

function normalize(value: unknown): ConversationConsultRecord {
  const input = object(value)
  if (!input || input.schema !== 'fastlda.conversation-consult/v1') throw new Error('E_CONSULT_SCHEMA: 咨询记录结构不合法')
  const status = input.status
  if (typeof status !== 'string' || !STATUSES.has(status as ConversationConsultStatus)) throw new Error('E_CONSULT_SCHEMA: 咨询状态不合法')
  const typedStatus = status as ConversationConsultStatus
  const response = input.response === null ? null : responseText(input.response)
  const error = input.error === null ? null : errorText(input.error, '咨询执行失败')
  const record: ConversationConsultRecord = {
    schema: 'fastlda.conversation-consult/v1',
    id: safeId(typeof input.id === 'string' ? input.id : ''),
    fromSessionId: safeId(typeof input.fromSessionId === 'string' ? input.fromSessionId : ''),
    toSessionId: safeId(typeof input.toSessionId === 'string' ? input.toSessionId : ''),
    query: queryText(input.query),
    status: typedStatus,
    response,
    error,
    depth: depthValue(input.depth),
    createdAtMs: timestamp(input.createdAtMs, 'E_CONSULT_SCHEMA'),
    updatedAtMs: timestamp(input.updatedAtMs, 'E_CONSULT_SCHEMA'),
  }
  if (record.updatedAtMs < record.createdAtMs) throw new Error('E_CONSULT_SCHEMA: 更新时间早于创建时间')
  if (typedStatus === 'answered' && (response === null || error !== null)) throw new Error('E_CONSULT_SCHEMA: 已完成记录必须只有答复')
  if (ACTIVE.has(typedStatus) && (response !== null || error !== null)) throw new Error('E_CONSULT_SCHEMA: 活动记录不能包含结果')
  if ((typedStatus === 'failed' || typedStatus === 'cancelled') && (response !== null || error === null)) throw new Error('E_CONSULT_SCHEMA: 失败或取消记录必须只有错误说明')
  return record
}

function requireSameRequest(record: ConversationConsultRecord, input: { fromSessionId: string; toSessionId: string; query: string; depth: number }): void {
  if (record.fromSessionId !== input.fromSessionId || record.toSessionId !== input.toSessionId || record.query !== input.query || record.depth !== input.depth) {
    throw new Error('E_CONSULT_ID_CONFLICT: 同一咨询 ID 不能用于不同请求')
  }
}

function assertTransition(record: ConversationConsultRecord, next: ConversationConsultStatus): void {
  if (!ALLOWED[record.status].has(next)) throw new Error(`E_CONSULT_STATE: 不允许从 ${record.status} 迁移到 ${next}`)
}

interface CancellationBinding {
  controller: AbortController
  parentSignal?: AbortSignal
  onParentAbort?: () => void
}

export async function createConversationBridge(options: ConversationBridgeOptions): Promise<ConversationBridge> {
  if (!options || typeof options.appDataDir !== 'string' || !options.appDataDir.trim()) throw new Error('E_CONSULT_DIRECTORY: 应用数据目录不能为空')
  const root = join(options.appDataDir, 'copilot', 'consultations')
  await mkdir(root, { recursive: true })
  const records = new Map<string, ConversationConsultRecord>()
  const runs = new Map<string, Promise<ConversationConsultRecord>>()
  const mutations = new Map<string, Promise<void>>()
  const bindings = new Map<string, CancellationBinding>()
  const now = options.now ?? (() => Date.now())
  const newId = options.newId ?? (() => `consult_${randomUUID()}`)
  let creationTail: Promise<void> = Promise.resolve()
  let tempSequence = 0

  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      const record = normalize(JSON.parse(await readFile(join(root, entry.name), 'utf8')))
      records.set(record.id, record)
    } catch {
      // 单个损坏文件不能阻止其他会话恢复；临时文件没有 .json 后缀，不会被误读。
    }
  }

  function pathOf(id: string): string {
    return join(root, `${safeId(id)}.json`)
  }

  async function persist(record: ConversationConsultRecord): Promise<void> {
    const path = pathOf(record.id)
    const temp = join(root, `.${record.id}.${process.pid}.${++tempSequence}.tmp`)
    try {
      await writeFile(temp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await rename(temp, path)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
  }

  function requireRecord(id: string): ConversationConsultRecord {
    const record = records.get(safeId(id))
    if (!record) throw new Error('E_CONSULT_NOT_FOUND: 咨询记录不存在')
    return record
  }

  async function mutate<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = mutations.get(id) ?? Promise.resolve()
    const result = previous.then(operation)
    const tail = result.then(() => undefined, () => undefined)
    mutations.set(id, tail)
    try {
      return await result
    } finally {
      if (mutations.get(id) === tail) mutations.delete(id)
    }
  }

  function cleanup(id: string, abort: boolean): void {
    const binding = bindings.get(id)
    if (!binding) return
    if (binding.parentSignal && binding.onParentAbort) binding.parentSignal.removeEventListener('abort', binding.onParentAbort)
    bindings.delete(id)
    if (abort) binding.controller.abort()
  }

  function ensureBinding(id: string, parentSignal?: AbortSignal): AbortController {
    const existing = bindings.get(id)
    if (existing) return existing.controller
    const controller = new AbortController()
    const binding: CancellationBinding = { controller, parentSignal }
    const onParentAbort = (): void => {
      controller.abort()
      void cancel(id, '父会话已取消').catch(() => undefined)
    }
    binding.onParentAbort = onParentAbort
    bindings.set(id, binding)
    parentSignal?.addEventListener('abort', onParentAbort, { once: true })
    if (parentSignal?.aborted) onParentAbort()
    return controller
  }

  async function transition(id: string, next: ConversationConsultStatus, patch: Pick<ConversationConsultRecord, 'response' | 'error'>): Promise<ConversationConsultRecord> {
    return mutate(id, async () => {
      const current = requireRecord(id)
      // 同一终态操作是幂等读取，不更新时间、不覆盖结果，也不再次写盘。
      if (current.status === next) return current
      assertTransition(current, next)
      const updated: ConversationConsultRecord = { ...current, status: next, response: patch.response, error: patch.error, updatedAtMs: now() }
      await persist(updated)
      records.set(id, updated)
      return updated
    })
  }

  async function complete(id: string, response: string): Promise<ConversationConsultRecord> {
    const cleanId = safeId(id)
    const result = await transition(cleanId, 'answered', {
      response: requireRecord(cleanId).status === 'answered' ? requireRecord(cleanId).response : responseText(response),
      error: null,
    })
    cleanup(cleanId, true)
    return snapshot(result)
  }

  async function fail(id: string, error: unknown): Promise<ConversationConsultRecord> {
    const cleanId = safeId(id)
    const current = requireRecord(cleanId)
    const result = await transition(cleanId, 'failed', {
      response: null,
      error: current.status === 'failed' ? current.error : errorText(error, '咨询执行失败'),
    })
    cleanup(cleanId, true)
    return snapshot(result)
  }

  async function cancel(id: string, reason?: string): Promise<ConversationConsultRecord> {
    const cleanId = safeId(id)
    const current = requireRecord(cleanId)
    if (ACTIVE.has(current.status)) bindings.get(cleanId)?.controller.abort()
    const result = await transition(cleanId, 'cancelled', {
      response: null,
      error: current.status === 'cancelled' ? current.error : errorText(reason, '咨询已取消'),
    })
    cleanup(cleanId, false)
    return snapshot(result)
  }

  async function execute(id: string): Promise<ConversationConsultRecord> {
    const controller = ensureBinding(id)
    try {
      await mutate(id, async () => {
        const current = requireRecord(id)
        if (current.status === 'pending') {
          const running: ConversationConsultRecord = { ...current, status: 'running', updatedAtMs: now() }
          await persist(running)
          records.set(id, running)
        } else if (current.status !== 'running') {
          assertTransition(current, 'running')
        }
      })
      const running = requireRecord(id)
      if (running.status !== 'running') return snapshot(running)
      if (!options.runner) throw new Error('E_CONSULT_RUNNER: 未配置目标会话执行器')
      const output = await options.runner({ id, sessionId: running.toSessionId, query: running.query, depth: running.depth, signal: controller.signal })
      const response = typeof output === 'string' ? output : output.response
      return await complete(id, response)
    } catch (error) {
      const current = requireRecord(id)
      if (current.status === 'answered' || current.status === 'failed') return snapshot(current)
      if (current.status === 'cancelled' || controller.signal.aborted) return cancel(id, '父会话或用户已取消咨询')
      return fail(id, error)
    } finally {
      const current = records.get(id)
      if (current && !ACTIVE.has(current.status)) cleanup(id, false)
    }
  }

  async function respond(id: string): Promise<ConversationConsultRecord> {
    const cleanId = safeId(id)
    const existingRun = runs.get(cleanId)
    if (existingRun) return existingRun
    const current = requireRecord(cleanId)
    if (current.status === 'answered') return snapshot(current)
    if (current.status === 'failed' || current.status === 'cancelled') throw new Error(`E_CONSULT_STATE: ${current.status} 咨询不能重新执行`)
    if (!options.runner) throw new Error('E_CONSULT_RUNNER: 未配置目标会话执行器')
    const execution = execute(cleanId)
    runs.set(cleanId, execution)
    try {
      return await execution
    } finally {
      if (runs.get(cleanId) === execution) runs.delete(cleanId)
    }
  }

  function startIfPossible(record: ConversationConsultRecord): void {
    if (options.runner && ACTIVE.has(record.status)) void respond(record.id).catch(() => undefined)
  }

  async function createInternal(input: CreateConversationConsultInput): Promise<ConversationConsultRecord> {
    if (!object(input)) throw new Error('E_CONSULT_INPUT: 咨询请求必须是对象')
    const fromSessionId = safeId(input.fromSessionId)
    const toSessionId = safeId(input.toSessionId)
    const query = queryText(input.query)
    const depth = depthValue(input.depth)
    if (input.signal?.aborted) throw new Error('E_CONSULT_CANCELLED: 父会话已取消')
    const requestedId = input.id === undefined ? null : safeId(input.id)
    if (requestedId) {
      const existing = records.get(requestedId)
      if (existing) {
        requireSameRequest(existing, { fromSessionId, toSessionId, query, depth })
        startIfPossible(existing)
        return snapshot(existing)
      }
    }
    const duplicate = [...records.values()].find(record => ACTIVE.has(record.status) && record.fromSessionId === fromSessionId && record.toSessionId === toSessionId && record.query === query)
    if (duplicate) {
      startIfPossible(duplicate)
      return snapshot(duplicate)
    }
    if ([...records.values()].some(record => ACTIVE.has(record.status) && record.toSessionId === toSessionId)) {
      throw new Error('E_CONSULT_TARGET_BUSY: 目标会话正在处理其他咨询')
    }
    if ([...records.values()].filter(record => record.fromSessionId === fromSessionId || record.toSessionId === fromSessionId).length >= CONVERSATION_CONSULT_LIMITS.recordsPerSession) {
      throw new Error('E_CONSULT_LIMIT: 当前会话已达到 100 条咨询记录上限，请新建会话继续')
    }
    const id = requestedId ?? safeId(newId())
    if (records.has(id)) throw new Error('E_CONSULT_DUPLICATE_ID: 咨询 ID 重复')
    const time = now()
    const record: ConversationConsultRecord = {
      schema: 'fastlda.conversation-consult/v1', id, fromSessionId, toSessionId, query,
      status: 'pending', response: null, error: null, depth, createdAtMs: time, updatedAtMs: time,
    }
    await persist(record)
    records.set(id, record)
    ensureBinding(id, input.signal)
    startIfPossible(record)
    return snapshot(record)
  }

  function create(input: CreateConversationConsultInput): Promise<ConversationConsultRecord> {
    // 串行化“查重＋新建”临界区，避免两个同步点击在首个异步写盘前各建一条。
    const result = creationTail.then(() => createInternal(input))
    creationTail = result.then(() => undefined, () => undefined)
    return result
  }

  return {
    create,
    async list(sessionId) {
      const cleanId = safeId(sessionId)
      return [...records.values()]
        .filter(record => record.fromSessionId === cleanId || record.toSessionId === cleanId)
        .sort((left, right) => right.updatedAtMs - left.updatedAtMs || left.id.localeCompare(right.id))
        .map(snapshot)
    },
    async get(id) {
      const record = records.get(safeId(id))
      return record ? snapshot(record) : null
    },
    respond,
    complete,
    fail,
    cancel,
  }
}
