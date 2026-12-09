/** Copilot 会话持久化：仅保存可恢复数据，不恢复待审批或半成品运行。 */

import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CopilotSessionSummary {
  id: string
  title: string
  updatedAtMs: number
  messageCount: number
  pinned?: boolean
  project?: string
  task?: string
}
export interface CopilotSessionRecord {
  schema: 'fastlda.copilot.session/v1'
  id: string
  title: string
  updatedAtMs: number
  mode: 'plan' | 'approval' | 'auto' | 'develop'
  reasoningEffort: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
  messages: unknown[]
  activities: unknown[]
  attachments: unknown[]
  pinned?: boolean
  /** 副本保留活动供查看，但历史用量只从原会话回补，避免归属转移和重复计数。 */
  copiedFrom?: string
  project?: string
  task?: string
}

export interface CopilotUsageCost {
  status: 'estimated' | 'partial' | 'unavailable'
  currency: 'CNY'
  model: string | null
  modelBasis: 'actual' | 'requested'
  pricingSource: string
  pricingUrl: string
  totalCny: number | null
  uncachedInputCny: number | null
  cachedInputCny: number | null
  outputCny: number | null
  reason: string | null
}
export interface CopilotUsageEntry {
  /** 主进程签发的唯一模型调用 ID；不是界面活动数组下标。 */
  id: string
  sessionId: string
  source: 'conversation' | 'subagent' | 'consult'
  timestampMs: number
  execution: {
    runnerId: string
    requestedModel: string | null
    actualModel: string | null
    reasoningEffort: CopilotSessionRecord['reasoningEffort']
    modelCalls: number
    usage: { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null } | null
    cost?: CopilotUsageCost
  }
}
export interface CopilotUsageQuery {
  fromMs?: number
  toMs?: number
  sessionId?: string
}
export interface CopilotUsageHistory {
  entries: CopilotUsageEntry[]
  coverage: {
    source: 'persistent-ledger-and-saved-sessions'
    firstRecordedAtMs: number | null
    lastRecordedAtMs: number | null
    recordCount: number
    ledgerRecordCount: number
    sessionCount: number
    savedSessionsScanned: number
    legacyActivityLimitSessions: number
    corruptedRecords: number
    corruptedSessions: number
  }
}

function safeId(value: string): string {
  if (!/^[A-Za-z0-9_-]{2,100}$/.test(value)) throw new Error('E_SESSION_ID: 会话 id 不合法')
  return value
}
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function optionalLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : undefined
}
function normalize(value: unknown): CopilotSessionRecord {
  const input = record(value)
  if (!input) throw new Error('E_SESSION_SCHEMA: 会话必须是对象')
  const id = safeId(typeof input.id === 'string' ? input.id : '')
  const messages = Array.isArray(input.messages) ? input.messages.slice(-100) : []
  const activities = Array.isArray(input.activities) ? input.activities.slice(-60) : []
  const attachments = Array.isArray(input.attachments) ? input.attachments.slice(-12) : []
  const first = record(messages[0])
  const title = optionalLabel(input.title) ?? (typeof first?.text === 'string' ? first.text.slice(0, 100) : '新会话')
  return {
    schema: 'fastlda.copilot.session/v1', id, title,
    updatedAtMs: typeof input.updatedAtMs === 'number' ? input.updatedAtMs : Date.now(),
    mode: input.mode === 'plan' || input.mode === 'auto' || input.mode === 'develop' ? input.mode : 'approval',
    reasoningEffort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(input.reasoningEffort)) ? input.reasoningEffort as CopilotSessionRecord['reasoningEffort'] : null,
    messages, activities, attachments,
    ...(input.pinned === true ? { pinned: true } : {}),
    ...(typeof input.copiedFrom === 'string' && /^[A-Za-z0-9_-]{2,100}$/.test(input.copiedFrom) ? { copiedFrom: input.copiedFrom } : {}),
    ...(optionalLabel(input.project) ? { project: optionalLabel(input.project) } : {}),
    ...(optionalLabel(input.task) ? { task: optionalLabel(input.task) } : {}),
  }
}

const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const validIdentifier = (value: unknown, max: number): value is string => typeof value === 'string' && value.length >= 2 && value.length <= max && /^[A-Za-z0-9][A-Za-z0-9:_.-]+$/.test(value)
const validNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const optionalModel = (value: unknown): string | null | undefined => value === undefined || value === null ? null : typeof value === 'string' ? value.slice(0, 200) : undefined
const optionalNumber = (value: unknown): number | null | undefined => value === undefined || value === null ? null : validNumber(value) ? value : undefined

function normalizeTokenUsage(value: unknown): CopilotUsageEntry['execution']['usage'] | undefined {
  if (value === undefined || value === null) return null
  const input = record(value)
  if (!input) return undefined
  const promptTokens = optionalNumber(input.promptTokens)
  const completionTokens = optionalNumber(input.completionTokens)
  const cachedTokens = optionalNumber(input.cachedTokens)
  if (promptTokens === undefined || completionTokens === undefined || cachedTokens === undefined) return undefined
  return { promptTokens, completionTokens, cachedTokens }
}

function normalizeCost(value: unknown): CopilotUsageCost | null | undefined {
  if (value === undefined || value === null) return null
  const input = record(value)
  if (!input || (input.status !== 'estimated' && input.status !== 'partial' && input.status !== 'unavailable') || input.currency !== 'CNY' || (input.modelBasis !== 'actual' && input.modelBasis !== 'requested')) return undefined
  const model = optionalModel(input.model)
  const totalCny = optionalNumber(input.totalCny)
  const uncachedInputCny = optionalNumber(input.uncachedInputCny)
  const cachedInputCny = optionalNumber(input.cachedInputCny)
  const outputCny = optionalNumber(input.outputCny)
  if (model === undefined || totalCny === undefined || uncachedInputCny === undefined || cachedInputCny === undefined || outputCny === undefined) return undefined
  if (input.pricingSource !== undefined && typeof input.pricingSource !== 'string') return undefined
  if (input.pricingUrl !== undefined && typeof input.pricingUrl !== 'string') return undefined
  if (input.reason !== undefined && input.reason !== null && typeof input.reason !== 'string') return undefined
  return {
    status: input.status, currency: 'CNY', model, modelBasis: input.modelBasis,
    pricingSource: typeof input.pricingSource === 'string' ? input.pricingSource.slice(0, 200) : '',
    pricingUrl: typeof input.pricingUrl === 'string' ? input.pricingUrl.slice(0, 500) : '',
    totalCny, uncachedInputCny, cachedInputCny, outputCny,
    reason: typeof input.reason === 'string' ? input.reason.slice(0, 500) : null,
  }
}

/** 白名单投影同时承担损坏记录校验；任何额外字段（prompt/detail/args/key）都不会落盘或返回。 */
function normalizeUsageEntry(value: unknown): CopilotUsageEntry | null {
  const input = record(value)
  const execution = record(input?.execution)
  if (!input || !execution || !validIdentifier(input.id, 256) || !validIdentifier(input.sessionId, 160) || !validIdentifier(execution.runnerId, 200)) return null
  if (input.source !== 'conversation' && input.source !== 'subagent' && input.source !== 'consult') return null
  if (!validNumber(input.timestampMs) || !Number.isInteger(execution.modelCalls) || !validNumber(execution.modelCalls) || execution.modelCalls < 1) return null
  const requestedModel = optionalModel(execution.requestedModel)
  const actualModel = optionalModel(execution.actualModel)
  if (requestedModel === undefined || actualModel === undefined) return null
  if (execution.reasoningEffort !== undefined && execution.reasoningEffort !== null && !EFFORTS.includes(String(execution.reasoningEffort))) return null
  const usage = normalizeTokenUsage(execution.usage)
  const cost = normalizeCost(execution.cost)
  if (usage === undefined || cost === undefined) return null
  return {
    id: input.id, sessionId: input.sessionId, source: input.source, timestampMs: input.timestampMs,
    execution: {
      runnerId: execution.runnerId, requestedModel, actualModel,
      reasoningEffort: EFFORTS.includes(String(execution.reasoningEffort)) ? execution.reasoningEffort as CopilotSessionRecord['reasoningEffort'] : null,
      modelCalls: execution.modelCalls, usage, ...(cost ? { cost } : {}),
    },
  }
}

function activityUsage(sessionId: string, value: unknown): CopilotUsageEntry | null | 'not-usage' {
  const activity = record(value)
  if (!activity || activity.type !== 'model.completed' || activity.status !== 'ok') return 'not-usage'
  if (!validIdentifier(activity.id, 200) || !validIdentifier(activity.aiRunId, 200) || !validNumber(activity.timestampMs)) return null
  const callId = validIdentifier(activity.callId, 256) ? activity.callId : `legacy:${activity.aiRunId}:${activity.id}`
  return normalizeUsageEntry({
    id: callId, sessionId, source: 'conversation', timestampMs: activity.timestampMs,
    execution: {
      runnerId: activity.aiRunId, requestedModel: activity.requestedModel ?? null, actualModel: activity.actualModel ?? null,
      reasoningEffort: activity.reasoningEffort ?? null, modelCalls: 1, usage: activity.usage ?? null,
      ...(activity.cost !== undefined ? { cost: activity.cost } : {}),
    },
  })
}

export interface SessionStore {
  save(value: unknown): Promise<CopilotSessionRecord>
  load(id: string): Promise<CopilotSessionRecord | null>
  latest(): Promise<CopilotSessionRecord | null>
  list(): Promise<CopilotSessionSummary[]>
  rename(id: string, title: string): Promise<CopilotSessionRecord>
  setPinned(id: string, pinned: boolean): Promise<CopilotSessionRecord>
  duplicate(id: string, newId: string): Promise<CopilotSessionRecord>
  remove(id: string): Promise<boolean>
  /** 主进程在每次成功模型响应时调用；重复 ID 是幂等更新，不会重复累计。 */
  recordUsage(value: unknown): Promise<void>
  /** 全量读取账本与所有会话文件；不使用界面或单会话的 60 条活动作为全历史。 */
  usage(query?: CopilotUsageQuery): Promise<CopilotUsageHistory>
}

export async function createSessionStore(appDataDir: string): Promise<SessionStore> {
  const copilotRoot = join(appDataDir, 'copilot')
  const root = join(copilotRoot, 'sessions')
  const ledgerPath = join(copilotRoot, 'usage-ledger.json')
  await mkdir(root, { recursive: true })
  const pathOf = (id: string): string => join(root, `${safeId(id)}.json`)
  async function writeAtomic(path: string, content: string): Promise<void> {
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  }

  let ledgerQueue: Promise<void> = Promise.resolve()
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = ledgerQueue.then(operation, operation)
    ledgerQueue = result.then(() => undefined, () => undefined)
    return result
  }

  interface LedgerRead {
    entries: CopilotUsageEntry[]
    createdAtMs: number
    corruptedRecords: number
    rootCorrupted: boolean
  }
  async function readLedger(): Promise<LedgerRead> {
    let raw: string
    try { raw = await readFile(ledgerPath, 'utf8') }
    catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return { entries: [], createdAtMs: Date.now(), corruptedRecords: 0, rootCorrupted: false }
      throw error
    }
    try {
      const value = record(JSON.parse(raw))
      if (!value || value.schema !== 'fastlda.model-usage-ledger/v1' || !Array.isArray(value.records)) return { entries: [], createdAtMs: Date.now(), corruptedRecords: 1, rootCorrupted: true }
      const entries: CopilotUsageEntry[] = []
      const ids = new Set<string>()
      let corruptedRecords = 0
      for (const item of value.records) {
        const entry = normalizeUsageEntry(item)
        if (!entry) { corruptedRecords += 1; continue }
        if (ids.has(entry.id)) continue
        ids.add(entry.id)
        entries.push(entry)
      }
      return { entries, createdAtMs: validNumber(value.createdAtMs) ? value.createdAtMs : Date.now(), corruptedRecords, rootCorrupted: false }
    } catch (error) {
      if (error instanceof SyntaxError) return { entries: [], createdAtMs: Date.now(), corruptedRecords: 1, rootCorrupted: true }
      throw error
    }
  }

  const store: SessionStore = {
    async save(value) {
      const session = normalize(value)
      session.updatedAtMs = Date.now()
      const content = JSON.stringify(session)
      if (Buffer.byteLength(content, 'utf8') > 4 * 1024 * 1024) throw new Error('E_SESSION_TOO_LARGE: 会话超过 4 MB，请新建会话')
      await writeAtomic(pathOf(session.id), content)
      return session
    },
    async load(id) {
      try { return normalize(JSON.parse(await readFile(pathOf(id), 'utf8'))) }
      catch (error) { if ((error as { code?: string }).code === 'ENOENT') return null; throw error }
    },
    async latest() {
      const summaries = await store.list()
      const latest = summaries.reduce<CopilotSessionSummary | null>((best, item) => !best || item.updatedAtMs > best.updatedAtMs ? item : best, null)
      return latest ? store.load(latest.id) : null
    },
    async list() {
      const entries = await readdir(root, { withFileTypes: true })
      const summaries: CopilotSessionSummary[] = []
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        try {
          const session = normalize(JSON.parse(await readFile(join(root, entry.name), 'utf8')))
          summaries.push({
            id: session.id, title: session.title, updatedAtMs: session.updatedAtMs, messageCount: session.messages.length,
            ...(session.pinned ? { pinned: true } : {}), ...(session.project ? { project: session.project } : {}), ...(session.task ? { task: session.task } : {}),
          })
        } catch { /* 损坏会话不计入可恢复清单。 */ }
      }
      return summaries.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAtMs - a.updatedAtMs).slice(0, 100)
    },
    async rename(id, title) {
      const clean = optionalLabel(title)
      if (!clean) throw new Error('E_SESSION_TITLE: 会话名称不能为空')
      const current = await store.load(id)
      if (!current) throw new Error('E_SESSION_NOT_FOUND: 会话不存在')
      return store.save({ ...current, title: clean })
    },
    async setPinned(id, pinned) {
      const current = await store.load(id)
      if (!current) throw new Error('E_SESSION_NOT_FOUND: 会话不存在')
      return store.save({ ...current, pinned })
    },
    async duplicate(id, newId) {
      const current = await store.load(id)
      if (!current) throw new Error('E_SESSION_NOT_FOUND: 会话不存在')
      if (await store.load(newId)) throw new Error('E_SESSION_EXISTS: 目标会话 ID 已存在')
      return store.save({ ...current, id: safeId(newId), title: `${current.title} 副本`.slice(0, 100), copiedFrom: current.copiedFrom ?? id })
    },
    async remove(id) {
      try { await unlink(pathOf(id)); return true }
      catch (error) { if ((error as { code?: string }).code === 'ENOENT') return false; throw error }
    },
    async recordUsage(value) {
      const entry = normalizeUsageEntry(value)
      if (!entry) throw new Error('E_USAGE_RECORD: 模型用量记录无效')
      await serialized(async () => {
        const ledger = await readLedger()
        if (ledger.rootCorrupted) throw new Error('E_USAGE_LEDGER_CORRUPT: 用量账本损坏，未覆盖原文件')
        const byId = new Map(ledger.entries.map(item => [item.id, item]))
        // 已落账的实时记录优先；会话保存中的旧活动只能补缺口，不能降级 Token 或费用。
        if (!byId.has(entry.id)) byId.set(entry.id, entry)
        const content = JSON.stringify({
          schema: 'fastlda.model-usage-ledger/v1', createdAtMs: ledger.createdAtMs,
          records: [...byId.values()].sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id)),
        })
        await writeAtomic(ledgerPath, content)
      })
    },
    async usage(query = {}) {
      return serialized(async () => {
        const { fromMs, toMs, sessionId } = query
        if (fromMs !== undefined && !validNumber(fromMs) || toMs !== undefined && !validNumber(toMs) || fromMs !== undefined && toMs !== undefined && fromMs > toMs) throw new Error('E_USAGE_RANGE: 历史用量时间范围无效')
        const ledger = await readLedger()
        const byId = new Map(ledger.entries.map(item => [item.id, item]))
        let corruptedRecords = ledger.corruptedRecords
        let corruptedSessions = 0
        let savedSessionsScanned = 0
        let legacyActivityLimitSessions = 0
        const copiedSessions: CopilotSessionRecord[] = []
        const mergeActivities = (session: CopilotSessionRecord): void => {
          for (const activity of session.activities) {
            const entry = activityUsage(session.id, activity)
            if (entry === 'not-usage') continue
            if (!entry) { corruptedRecords += 1; continue }
            if (!byId.has(entry.id)) byId.set(entry.id, entry)
          }
        }
        const files = await readdir(root, { withFileTypes: true })
        for (const file of files) {
          if (!file.isFile() || !file.name.endsWith('.json')) continue
          savedSessionsScanned += 1
          try {
            const raw = record(JSON.parse(await readFile(join(root, file.name), 'utf8')))
            if (!raw) throw new Error('E_SESSION_SCHEMA')
            const session = normalize(raw)
            if (Array.isArray(raw.activities) && raw.activities.length >= 60) legacyActivityLimitSessions += 1
            if (session.copiedFrom) copiedSessions.push(session)
            else mergeActivities(session)
          } catch { corruptedSessions += 1 }
        }
        // 原会话存在时不让副本改变归属；原会话已删除时，副本仍可补回仅存的旧记录。
        for (const session of copiedSessions) mergeActivities(session)
        const all = [...byId.values()].sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id))
        const entries = all.filter(entry => (fromMs === undefined || entry.timestampMs >= fromMs)
          && (toMs === undefined || entry.timestampMs <= toMs)
          && (sessionId === undefined || entry.sessionId === sessionId))
        return {
          entries,
          coverage: {
            source: 'persistent-ledger-and-saved-sessions',
            firstRecordedAtMs: all[0]?.timestampMs ?? null,
            lastRecordedAtMs: all.at(-1)?.timestampMs ?? null,
            recordCount: all.length,
            ledgerRecordCount: ledger.entries.length,
            sessionCount: new Set(all.map(entry => entry.sessionId)).size,
            savedSessionsScanned,
            legacyActivityLimitSessions,
            corruptedRecords,
            corruptedSessions,
          },
        }
      })
    },
  }
  return store
}
