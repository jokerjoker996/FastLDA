import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CONVERSATION_CONSULT_LIMITS,
  createConversationBridge,
  type ConversationConsultRunnerInput,
} from '../../apps/desktop/src/main/ai/harness/conversation-bridge'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> {
  const value = await mkdtemp(join(process.cwd(), 'tmp', 'conversation-bridge-'))
  roots.push(value)
  return value
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject })
  return { promise, resolve, reject }
}

const request = (patch: Record<string, unknown> = {}) => ({
  fromSessionId: 'session_source', toSessionId: 'session_target', query: '请独立复核这个结论', ...patch,
})

describe('跨会话咨询 · 持久化与幂等', () => {
  it('AAA: 真实创建、目标回复后源和目标均可按同一 correlationId 查到', async () => {
    // Arrange
    const appDataDir = await root()
    const calls: ConversationConsultRunnerInput[] = []
    const bridge = await createConversationBridge({
      appDataDir,
      runner: async input => { calls.push(input); return { response: '目标会话的真实答复' } },
    })
    // Act
    const created = await bridge.create(request({ id: 'consult_real_1', depth: 1 }))
    const answered = await bridge.respond(created.id)
    const sourceRecords = await bridge.list('session_source')
    const targetRecords = await bridge.list('session_target')
    // Assert
    expect(created).toMatchObject({ id: 'consult_real_1', status: 'pending', response: null, error: null })
    expect(answered).toMatchObject({
      schema: 'fastlda.conversation-consult/v1', id: created.id,
      fromSessionId: 'session_source', toSessionId: 'session_target',
      query: '请独立复核这个结论', status: 'answered', response: '目标会话的真实答复', error: null, depth: 1,
    })
    expect(sourceRecords).toEqual([answered])
    expect(targetRecords).toEqual([answered])
    expect(await bridge.get(created.id)).toEqual(answered)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ id: created.id, sessionId: 'session_target', query: created.query, depth: 1 })
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal)
    expect(Object.keys(calls[0]!).sort()).toEqual(['depth', 'id', 'query', 'sessionId', 'signal'])
    expect(calls[0]).not.toHaveProperty('fromSessionId')
    expect(calls[0]).not.toHaveProperty('apiKey')
    const persisted = JSON.parse(await readFile(join(appDataDir, 'copilot', 'consultations', `${created.id}.json`), 'utf8'))
    expect(persisted).toEqual(answered)
    expect(Object.keys(persisted).sort()).toEqual(['createdAtMs', 'depth', 'error', 'fromSessionId', 'id', 'query', 'response', 'schema', 'status', 'toSessionId', 'updatedAtMs'])
  })

  it('AAA: 重启后恢复 pending 和 answered，每条咨询独占一个原子替换文件', async () => {
    // Arrange
    const appDataDir = await root()
    const first = await createConversationBridge({ appDataDir })
    const pending = await first.create(request({ id: 'consult_pending', toSessionId: 'session_a' }))
    const answered = await first.create(request({ id: 'consult_answered', toSessionId: 'session_b', query: '另一个问题' }))
    await first.complete(answered.id, '重启前已经答复')
    // Act
    const restarted = await createConversationBridge({ appDataDir })
    const recoveredPending = await restarted.get(pending.id)
    const recoveredAnswered = await restarted.get(answered.id)
    // Assert
    expect(recoveredPending).toMatchObject({ id: pending.id, status: 'pending', response: null })
    expect(recoveredAnswered).toMatchObject({ id: answered.id, status: 'answered', response: '重启前已经答复' })
    expect((await restarted.list('session_source')).map(record => record.id).sort()).toEqual([answered.id, pending.id].sort())
    expect(await restarted.list('unrelated_session')).toEqual([])
    const files = await readdir(join(appDataDir, 'copilot', 'consultations'))
    expect(files.filter(name => name.endsWith('.json')).sort()).toEqual([`${answered.id}.json`, `${pending.id}.json`].sort())
    expect(files.some(name => name.endsWith('.tmp'))).toBe(false)
  })

  it('AAA: 并发重复点击和活动请求查重只执行一次 runner，重复完成不改写首次结果', async () => {
    // Arrange
    const appDataDir = await root()
    const gate = deferred<string>()
    const runner = vi.fn((_input: ConversationConsultRunnerInput) => gate.promise)
    let time = 100
    const bridge = await createConversationBridge({ appDataDir, runner, now: () => ++time, newId: () => 'consult_only_once' })
    const input = request({ query: '重复点击同一问题' })
    // Act
    const [first, second] = await Promise.all([bridge.create(input), bridge.create(input)])
    const byActiveKey = await bridge.create(input)
    const waitingA = bridge.respond(first.id)
    const waitingB = bridge.respond(first.id)
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1))
    gate.resolve('唯一一次模型答复')
    const [answeredA, answeredB] = await Promise.all([waitingA, waitingB])
    const beforeRepeat = await readFile(join(appDataDir, 'copilot', 'consultations', `${first.id}.json`), 'utf8')
    const repeated = await bridge.complete(first.id, '不允许覆盖的第二次答复')
    const afterRepeat = await readFile(join(appDataDir, 'copilot', 'consultations', `${first.id}.json`), 'utf8')
    const respondAgain = await bridge.respond(first.id)
    // Assert
    expect(second).toEqual(first)
    expect(byActiveKey.id).toBe(first.id)
    expect(answeredA).toEqual(answeredB)
    expect(answeredA).toMatchObject({ status: 'answered', response: '唯一一次模型答复' })
    expect(repeated).toEqual(answeredA)
    expect(respondAgain).toEqual(answeredA)
    expect(afterRepeat).toBe(beforeRepeat)
    expect(runner).toHaveBeenCalledTimes(1)
    await expect(bridge.create(request({ id: first.id, query: '不同内容' }))).rejects.toThrow('E_CONSULT_ID_CONFLICT')
  })

  it('AAA: 非法状态迁移被拒绝，终态自操作保持幂等', async () => {
    // Arrange
    const bridge = await createConversationBridge({ appDataDir: await root() })
    const answered = await bridge.create(request({ id: 'consult_state_answered' }))
    await bridge.complete(answered.id, '首次有效答复')
    const cancelled = await bridge.create(request({ id: 'consult_state_cancelled', toSessionId: 'session_other', query: '待取消' }))
    await bridge.cancel(cancelled.id, '用户取消')
    const failed = await bridge.create(request({ id: 'consult_state_failed', toSessionId: 'session_third', query: '待失败' }))
    await bridge.fail(failed.id, new Error('目标失败'))
    // Act / Assert
    await expect(bridge.fail(answered.id, '晚到的失败')).rejects.toThrow('E_CONSULT_STATE')
    await expect(bridge.cancel(answered.id)).rejects.toThrow('E_CONSULT_STATE')
    expect((await bridge.complete(answered.id, '覆盖答复')).response).toBe('首次有效答复')
    await expect(bridge.complete(cancelled.id, '取消后完成')).rejects.toThrow('E_CONSULT_STATE')
    await expect(bridge.fail(cancelled.id, '取消后失败')).rejects.toThrow('E_CONSULT_STATE')
    expect((await bridge.cancel(cancelled.id, '不同取消原因')).error).toBe('用户取消')
    await expect(bridge.complete(failed.id, '失败后完成')).rejects.toThrow('E_CONSULT_STATE')
    await expect(bridge.cancel(failed.id)).rejects.toThrow('E_CONSULT_STATE')
    expect((await bridge.fail(failed.id, '不同错误')).error).toBe('目标失败')
    await expect(bridge.respond(cancelled.id)).rejects.toThrow('E_CONSULT_STATE')
  })

  it('AAA: 父 AbortSignal 传播给目标 runner，取消结果持久可见且不能随后完成', async () => {
    // Arrange
    const appDataDir = await root()
    const parent = new AbortController()
    let targetSignal: AbortSignal | undefined
    const runner = vi.fn((input: ConversationConsultRunnerInput) => {
      targetSignal = input.signal
      return new Promise<string>((_resolve, reject) => {
        if (input.signal.aborted) reject(new Error('aborted'))
        else input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })
    const bridge = await createConversationBridge({ appDataDir, runner })
    const created = await bridge.create(request({ id: 'consult_cancel', signal: parent.signal }))
    const responding = bridge.respond(created.id)
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1))
    // Act
    parent.abort()
    const cancelled = await responding
    // Assert
    expect(targetSignal?.aborted).toBe(true)
    expect(cancelled).toMatchObject({ status: 'cancelled', response: null })
    expect(cancelled.error).toContain('父会话')
    expect(await bridge.get(created.id)).toEqual(cancelled)
    expect((await bridge.list('session_source'))[0]).toEqual(cancelled)
    await expect(bridge.complete(created.id, '迟到的答复')).rejects.toThrow('E_CONSULT_STATE')
    const restarted = await createConversationBridge({ appDataDir })
    expect(await restarted.get(created.id)).toEqual(cancelled)
  })

  it('AAA: 拒绝危险 ID、空或超大输入、非法深度和超大答复', async () => {
    // Arrange
    const bridge = await createConversationBridge({ appDataDir: await root() })
    // Act / Assert
    await expect(bridge.create(request({ fromSessionId: '../outside' }))).rejects.toThrow('E_CONSULT_ID')
    await expect(bridge.create(request({ id: '../escape' }))).rejects.toThrow('E_CONSULT_ID')
    await expect(bridge.create(request({ query: '  ' }))).rejects.toThrow('E_CONSULT_QUERY')
    await expect(bridge.create(request({ query: 'x'.repeat(CONVERSATION_CONSULT_LIMITS.queryBytes + 1) }))).rejects.toThrow('E_CONSULT_QUERY')
    await expect(bridge.create(request({ query: '问'.repeat(6000) }))).rejects.toThrow('E_CONSULT_QUERY')
    for (const depth of [-1, 3, 1.5, Number.NaN]) {
      await expect(bridge.create(request({ depth }))).rejects.toThrow('E_CONSULT_DEPTH')
    }
    for (const depth of [0, 1, 2]) {
      const record = await bridge.create(request({ id: `consult_depth_${depth}`, toSessionId: `session_depth_${depth}`, depth }))
      expect(record.depth).toBe(depth)
    }
    const oversized = await bridge.create(request({ id: 'consult_big_response', toSessionId: 'session_big', query: '答复大小检查' }))
    await expect(bridge.complete(oversized.id, '答'.repeat(30000))).rejects.toThrow('E_CONSULT_RESPONSE')
    expect((await bridge.get(oversized.id))?.status).toBe('pending')
    await bridge.cancel(oversized.id)
  })

  it('AAA: 目标 busy 拒绝新咨询，但相同活动三元组仍返回原记录', async () => {
    // Arrange
    const gate = deferred<string>()
    const runner = vi.fn((_input: ConversationConsultRunnerInput) => gate.promise)
    const bridge = await createConversationBridge({ appDataDir: await root(), runner })
    const first = await bridge.create(request({ id: 'consult_busy', query: '占用目标' }))
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1))
    // Act / Assert
    const duplicate = await bridge.create(request({ query: '占用目标' }))
    expect(duplicate.id).toBe(first.id)
    await expect(bridge.create(request({ query: '另一个目标任务' }))).rejects.toThrow('E_CONSULT_TARGET_BUSY')
    await bridge.cancel(first.id, '测试结束')
    gate.reject(new Error('cancelled'))
    expect((await bridge.respond(first.id)).status).toBe('cancelled')
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('AAA: runner 失败落为 failed，响应和错误均有界且不含服务配置', async () => {
    // Arrange
    const appDataDir = await root()
    const bridge = await createConversationBridge({
      appDataDir,
      runner: async () => { throw new Error('目标模型调用失败') },
    })
    const created = await bridge.create(request({ id: 'consult_failure' }))
    // Act
    const failed = await bridge.respond(created.id)
    // Assert
    expect(failed).toMatchObject({ status: 'failed', response: null, error: '目标模型调用失败' })
    expect((await bridge.list('session_source'))[0]).toEqual(failed)
    const serialized = await readFile(join(appDataDir, 'copilot', 'consultations', `${created.id}.json`), 'utf8')
    expect(serialized).not.toContain('runner')
    expect(serialized).not.toContain('appDataDir')
    expect(serialized).not.toMatch(/apiKey|authorization|password|secret/i)
  })
})


describe('跨会话咨询 · 资源上限', () => {
  it('AAA: 单会话最多保留 100 条咨询，重复活动请求不消耗配额', async () => {
    // Arrange
    const bridge = await createConversationBridge({ appDataDir: await root(), runner: async () => '回答' })
    // Act
    for (let index = 0; index < CONVERSATION_CONSULT_LIMITS.recordsPerSession; index += 1) {
      const created = await bridge.create(request({ id: `consult_limit_${index}`, query: `问题 ${index}` }))
      await bridge.respond(created.id)
    }
    // Assert
    expect(await bridge.list('session_source')).toHaveLength(100)
    await expect(bridge.create(request({ id: 'consult_over_limit', query: '第 101 条' }))).rejects.toThrow('E_CONSULT_LIMIT')
    expect(await bridge.list('session_source')).toHaveLength(100)
  })
})
