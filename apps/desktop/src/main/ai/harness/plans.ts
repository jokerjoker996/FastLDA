/** 正式计划对象：计划、批准与执行是三个不同状态。 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface PlanRecord {
  schema: 'fastlda.copilot.plan/v1'
  id: string
  sessionId: string
  aiRunId: string
  title: string
  steps: string[]
  assumptions: string[]
  baseRevision: number
  status: 'pending' | 'approved' | 'rejected'
  createdAtMs: number
  updatedAtMs: number
}
export interface PlanStore {
  create(input: Omit<PlanRecord, 'schema' | 'id' | 'status' | 'createdAtMs' | 'updatedAtMs'>): Promise<PlanRecord>
  setStatus(id: string, status: 'approved' | 'rejected'): Promise<PlanRecord>
  get(id: string): Promise<PlanRecord | null>
}

export async function createPlanStore(appDataDir: string): Promise<PlanStore> {
  const root = join(appDataDir, 'copilot', 'plans')
  await mkdir(root, { recursive: true })
  function pathOf(id: string): string {
    if (!/^plan_[a-f0-9]{20}$/.test(id)) throw new Error('E_PLAN_ID')
    return join(root, `${id}.json`)
  }
  return {
    async create(input) {
      const id = `plan_${randomUUID().replace(/-/g, '').slice(0, 20)}`
      const now = Date.now()
      const plan: PlanRecord = { ...input, schema: 'fastlda.copilot.plan/v1', id, status: 'pending', createdAtMs: now, updatedAtMs: now }
      const temp = `${pathOf(id)}.tmp`
      await writeFile(temp, JSON.stringify(plan, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await rename(temp, pathOf(id))
      return plan
    },
    async get(id) {
      try { return JSON.parse(await readFile(pathOf(id), 'utf8')) as PlanRecord }
      catch { return null }
    },
    async setStatus(id, status) {
      const current = await (this as PlanStore).get(id)
      if (!current) throw new Error('E_PLAN_NOT_FOUND')
      if (current.status === 'rejected' && status === 'approved') throw new Error('E_PLAN_REJECTED: 已拒绝计划不能直接执行')
      const next = { ...current, status, updatedAtMs: Date.now() }
      const temp = `${pathOf(id)}.tmp`
      await writeFile(temp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await rename(temp, pathOf(id))
      return next
    },
  }
}
