/** 文件检查点与统一差异：按 aiRunId 分组，恢复读取持久化前后内容。 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CheckpointSummary {
  id: string
  runId: string
  path: string
  operation: string
  createdAtMs: number
  additions: number
  deletions: number
  beforeBytes: number
  afterBytes: number
}
export interface CheckpointDetail extends CheckpointSummary { diff: string; before: string | null; after: string | null }

function hash(text: string | null): string { return createHash('sha256').update(text ?? '').digest('hex') }
function lines(text: string): string[] { return text === '' ? [] : text.split(/\r?\n/) }

export function unifiedDiff(path: string, before: string | null, after: string | null): { text: string; additions: number; deletions: number } {
  const a = lines(before ?? ''); const b = lines(after ?? '')
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1
  let suffix = 0
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1
  const removed = a.slice(prefix, a.length - suffix)
  const added = b.slice(prefix, b.length - suffix)
  const contextStart = Math.max(0, prefix - 2)
  const contextEndA = Math.min(a.length, a.length - suffix + 2)
  const contextEndB = Math.min(b.length, b.length - suffix + 2)
  const output = [`--- a/${path}`, `+++ b/${path}`, `@@ -${contextStart + 1},${contextEndA - contextStart} +${contextStart + 1},${contextEndB - contextStart} @@`]
  for (const line of a.slice(contextStart, prefix)) output.push(` ${line}`)
  for (const line of removed) output.push(`-${line}`)
  for (const line of added) output.push(`+${line}`)
  for (const line of a.slice(a.length - suffix, contextEndA)) output.push(` ${line}`)
  return { text: output.join('\n'), additions: added.length, deletions: removed.length }
}

export interface CheckpointStore {
  create(input: { runId: string; path: string; operation: string; before: string | null; after: string | null }): Promise<CheckpointSummary>
  list(runId?: string): Promise<CheckpointSummary[]>
  get(id: string): Promise<CheckpointDetail | null>
  latestRun(): Promise<string | null>
}

export async function createCheckpointStore(appDataDir: string): Promise<CheckpointStore> {
  const root = join(appDataDir, 'copilot', 'checkpoints')
  await mkdir(root, { recursive: true })
  async function writeAtomic(path: string, content: string): Promise<void> {
    const temp = `${path}.${randomUUID()}.tmp`
    await writeFile(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  }
  async function get(id: string): Promise<CheckpointDetail | null> {
    if (!/^cp_[a-f0-9]{20}$/.test(id)) return null
    try {
      const metadata = JSON.parse(await readFile(join(root, `${id}.json`), 'utf8')) as CheckpointSummary & { beforeExists: boolean; afterExists: boolean }
      const beforeText = await readFile(join(root, `${id}.before`), 'utf8').catch(() => null)
      const afterText = await readFile(join(root, `${id}.after`), 'utf8').catch(() => null)
      const before = metadata.beforeExists && beforeText !== null ? beforeText : null
      const after = metadata.afterExists && afterText !== null ? afterText : null
      return { ...metadata, before, after, diff: unifiedDiff(metadata.path, before, after).text }
    } catch { return null }
  }
  return {
    async create(input) {
      const before = input.before
      const after = input.after
      if (before === after) throw new Error('E_CHECKPOINT_EMPTY: 内容没有变化，不创建检查点')
      if (Buffer.byteLength(before ?? '') + Buffer.byteLength(after ?? '') > 4 * 1024 * 1024) throw new Error('E_CHECKPOINT_TOO_LARGE: 单次变更超过 4 MB')
      const id = `cp_${randomUUID().replace(/-/g, '').slice(0, 20)}`
      const diff = unifiedDiff(input.path, before, after)
      const summary: CheckpointSummary = {
        id, runId: input.runId, path: input.path, operation: input.operation, createdAtMs: Date.now(),
        additions: diff.additions, deletions: diff.deletions,
        beforeBytes: Buffer.byteLength(before ?? ''), afterBytes: Buffer.byteLength(after ?? ''),
      }
      // 内容 hash 写入元数据注释字段之外的 companion，便于诊断时不读大文件。
      await writeAtomic(join(root, `${id}.before`), before ?? '')
      await writeAtomic(join(root, `${id}.after`), after ?? '')
      await writeAtomic(join(root, `${id}.json`), JSON.stringify({ ...summary, beforeHash: hash(before), afterHash: hash(after), beforeExists: before !== null, afterExists: after !== null }))
      return summary
    },
    async list(runId) {
      const entries = await readdir(root, { withFileTypes: true })
      const output: CheckpointSummary[] = []
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        try {
          const value = JSON.parse(await readFile(join(root, entry.name), 'utf8')) as CheckpointSummary
          if (!runId || value.runId === runId) output.push(value)
        } catch { /* 损坏检查点明确不在可恢复清单中出现。 */ }
      }
      return output.sort((a, b) => b.createdAtMs - a.createdAtMs).slice(0, 200)
    },
    get,
    async latestRun() { const self = this as CheckpointStore; return (await self.list())[0]?.runId ?? null },
  }
}
