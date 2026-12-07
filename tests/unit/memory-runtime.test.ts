import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiTurnResult } from '@fastlda/ai'
import { createMemoryRuntime } from '../../apps/desktop/src/main/ai/harness/memory-runtime'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> { const value = await mkdtemp(join(process.cwd(), 'tmp', 'memory-runtime-')); roots.push(value); return value }
const result = (text = '完成'): AiTurnResult => ({ ok: true, status: 'capability_text_only', aiRunId: 'run_test', assistantText: text, repairAttemptsUsed: 0 })
const ids = () => { let id = 0; return () => `mem_${++id}` }

describe('长期记忆运行时与工具 · AAA', () => {
  it('AAA: 只把相关记忆追加到原说明，停用后原样返回', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => true }, newId: ids() })
    await runtime.store.remember({ kind: 'preference', text: '默认简洁回答', origin: 'user', verification: 'user-confirmed', source: { sessionId: 'session_a' } })
    await runtime.store.remember({ kind: 'fact', text: '完全无关的数据', origin: 'user', verification: 'user-confirmed', source: { sessionId: 'session_b' } })
    // Act
    const withMemory = await runtime.instructions({ query: '请简洁回答', base: '基础说明' })
    await runtime.store.updateSettings({ enabled: false })
    const disabled = await runtime.instructions({ query: '请简洁回答', base: '基础说明' })
    // Assert
    expect(withMemory).toContain('基础说明')
    expect(withMemory).toContain('默认简洁回答')
    expect(withMemory).not.toContain('完全无关的数据')
    expect(disabled).toBe('基础说明')
  })

  it('AAA: 每四个成功回合形成一条未验证摘要，不额外调用模型', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => true }, newId: ids() })
    // Act
    const outputs = []
    for (let index = 1; index <= 5; index += 1) outputs.push(await runtime.captureTurn({ sessionId: 'session_a', runId: `run_${index}`, prompt: `任务 ${index}`, result: result(`回答 ${index}`) }))
    // Assert
    expect(outputs.slice(0, 3)).toEqual([null, null, null])
    expect(outputs[3]).toMatchObject({ kind: 'episode', origin: 'summary', verification: 'unverified' })
    expect(outputs[4]).toBeNull()
    expect(await runtime.store.countEpisodes('session_a')).toBe(1)
  })

  it('AAA: 失败回合不形成摘要', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => true } })
    // Act
    const captured = await runtime.captureTurn({ sessionId: 'session_a', runId: 'run_fail', prompt: '失败任务', result: { ok: false, status: 'error', aiRunId: 'run_fail', repairAttemptsUsed: 0 } })
    // Assert
    expect(captured).toBeNull()
    expect(await runtime.store.countEpisodes('session_a')).toBe(0)
  })

  it('AAA: 模型保存记忆需要审批，来源可信且不能冒充用户确认', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => true }, newId: () => 'mem_tool' })
    // Act
    const execution = await runtime.tools.execute('model', 'memory.remember', { kind: 'fact', text: '模型推断的偏好', verification: 'user-confirmed' }, { aiRunId: 'run_tool', sessionId: 'trusted_session', mode: 'approval' })
    // Assert
    expect(execution.ok).toBe(true)
    if (!execution.ok) return
    expect(execution.result.record).toMatchObject({ id: 'mem_tool', origin: 'model', verification: 'unverified', source: { sessionId: 'trusted_session', runId: 'run_tool' } })
  })

  it('AAA: 拒绝审批不会写入，计划模式只开放只读工具', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => false } })
    // Act
    const denied = await runtime.tools.execute('model', 'memory.remember', { kind: 'fact', text: '不应保存' }, { aiRunId: 'run_deny', sessionId: 'session_a', mode: 'approval' })
    const schemas = runtime.tools.schemas({ aiRunId: 'run_plan', sessionId: 'session_a', mode: 'plan' }).map(item => item.function.name)
    // Assert
    expect(denied).toMatchObject({ ok: false, code: 'AI_E_PERMISSION_DENIED' })
    expect(await runtime.store.list()).toEqual([])
    expect(schemas).toEqual(['memory.search', 'memory.list'])
  })

  it('AAA: 归档需要审批，归档后默认检索不可见', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => true }, newId: () => 'mem_archive' })
    await runtime.store.remember({ kind: 'fact', text: '需要归档的事实', origin: 'user', verification: 'user-confirmed', source: { sessionId: 'session_a' } })
    // Act
    const archived = await runtime.tools.execute('model', 'memory.archive', { id: 'mem_archive' }, { aiRunId: 'run_archive', sessionId: 'session_a', mode: 'approval' })
    // Assert
    expect(archived.ok).toBe(true)
    expect(await runtime.store.search('需要归档')).toEqual([])
    expect((await runtime.store.list({ includeArchived: true }))[0]?.status).toBe('archived')
  })

  it('AAA: 停用工具不会出现在 schema，也不会执行', async () => {
    // Arrange
    const runtime = createMemoryRuntime({ appDataDir: await root(), approvals: { request: async () => true }, disabledTools: () => new Set(['memory.search']) })
    // Act / Assert
    expect(runtime.tools.schemas({ aiRunId: 'run', sessionId: 's', mode: 'approval' }).map(item => item.function.name)).not.toContain('memory.search')
    expect((await runtime.tools.execute('model', 'memory.search', { query: 'x' }, { aiRunId: 'run', sessionId: 's', mode: 'approval' })).ok).toBe(false)
  })
})


describe('长期记忆摘要恢复', () => {
  it('AAA: 三个回合后重建运行时，第四次仍正确生成摘要', async () => {
    // Arrange
    const base = await root()
    const first = createMemoryRuntime({ appDataDir: base, approvals: { request: async () => true }, newId: ids() })
    for (let index = 1; index <= 3; index += 1) await first.captureTurn({ sessionId: 'session_a', runId: `run_${index}`, prompt: `任务 ${index}`, result: result('回答') })
    const reopened = createMemoryRuntime({ appDataDir: base, approvals: { request: async () => true }, newId: () => 'mem_restarted' })
    // Act
    const fourth = await reopened.captureTurn({ sessionId: 'session_a', runId: 'run_4', prompt: '重启后的任务', result: result('第四次回答') })
    // Assert
    expect(fourth).toMatchObject({ kind: 'episode', origin: 'summary', verification: 'unverified' })
    expect(await reopened.store.countEpisodes('session_a')).toBe(1)
  })
})
