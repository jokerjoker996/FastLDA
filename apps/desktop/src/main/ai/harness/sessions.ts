/** Copilot 会话持久化：仅保存可恢复数据，不恢复待审批或半成品运行。 */

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CopilotSessionSummary { id: string; title: string; updatedAtMs: number; messageCount: number }
export interface CopilotSessionRecord {
  schema: 'fastlda.copilot.session/v1'
  id: string
  title: string
  updatedAtMs: number
  mode: 'plan' | 'approval' | 'auto' | 'develop'
  reasoningEffort: 'none' | 'low' | 'high' | 'max' | null
  messages: unknown[]
  activities: unknown[]
  attachments: unknown[]
}

function safeId(value: string): string {
  if (!/^[A-Za-z0-9_-]{2,100}$/.test(value)) throw new Error('E_SESSION_ID: 会话 id 不合法')
  return value
}
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function normalize(value: unknown): CopilotSessionRecord {
  const input = record(value)
  if (!input) throw new Error('E_SESSION_SCHEMA: 会话必须是对象')
  const id = safeId(typeof input.id === 'string' ? input.id : '')
  const messages = Array.isArray(input.messages) ? input.messages.slice(-100) : []
  const activities = Array.isArray(input.activities) ? input.activities.slice(-60) : []
  const attachments = Array.isArray(input.attachments) ? input.attachments.slice(-12) : []
  const first = record(messages[0])
  const title = typeof input.title === 'string' && input.title.trim()
    ? input.title.trim().slice(0, 100)
    : typeof first?.text === 'string' ? first.text.slice(0, 100) : '新会话'
  return {
    schema: 'fastlda.copilot.session/v1', id, title,
    updatedAtMs: typeof input.updatedAtMs === 'number' ? input.updatedAtMs : Date.now(),
    mode: input.mode === 'plan' || input.mode === 'auto' || input.mode === 'develop' ? input.mode : 'approval',
    reasoningEffort: input.reasoningEffort === 'none' || input.reasoningEffort === 'low' || input.reasoningEffort === 'high' || input.reasoningEffort === 'max' ? input.reasoningEffort : null,
    messages, activities, attachments,
  }
}

export interface SessionStore {
  save(value: unknown): Promise<CopilotSessionRecord>
  load(id: string): Promise<CopilotSessionRecord | null>
  latest(): Promise<CopilotSessionRecord | null>
  list(): Promise<CopilotSessionSummary[]>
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
  return {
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
      const self = this as SessionStore
      const first = (await self.list())[0]
      return first ? self.load(first.id) : null
    },
    async list() {
      const entries = await readdir(root, { withFileTypes: true })
      const summaries: CopilotSessionSummary[] = []
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        try {
          const session = normalize(JSON.parse(await readFile(join(root, entry.name), 'utf8')))
          summaries.push({ id: session.id, title: session.title, updatedAtMs: session.updatedAtMs, messageCount: session.messages.length })
        } catch { /* 损坏会话不计入可恢复清单。 */ }
      }
      return summaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, 100)
    },
  }
}
