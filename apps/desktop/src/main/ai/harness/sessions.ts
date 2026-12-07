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
  project?: string
  task?: string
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
    ...(optionalLabel(input.project) ? { project: optionalLabel(input.project) } : {}),
    ...(optionalLabel(input.task) ? { task: optionalLabel(input.task) } : {}),
  }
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
}

export async function createSessionStore(appDataDir: string): Promise<SessionStore> {
  const root = join(appDataDir, 'copilot', 'sessions')
  await mkdir(root, { recursive: true })
  const pathOf = (id: string): string => join(root, `${safeId(id)}.json`)
  async function writeAtomic(path: string, content: string): Promise<void> {
    const temp = `${path}.${Date.now()}.tmp`
    await writeFile(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(temp, path)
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
      return store.save({ ...current, id: safeId(newId), title: `${current.title} 副本`.slice(0, 100) })
    },
    async remove(id) {
      try { await unlink(pathOf(id)); return true }
      catch (error) { if ((error as { code?: string }).code === 'ENOENT') return false; throw error }
    },
  }
  return store
}
