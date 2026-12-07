import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunTurnInput } from '@fastlda/ai'
import type { AiService } from '@fastlda/ai'
import { estimateModelCost } from '@fastlda/ai'
import { createSessionStore } from '../../apps/desktop/src/main/ai/harness/sessions'
import { createConversationRuntime } from '../../apps/desktop/src/main/ai/harness/conversation-runtime'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> {
  const value = await mkdtemp(join(process.cwd(), 'tmp', 'conversation-runtime-'))
  roots.push(value)
  return value
}

function answer(input: RunTurnInput, text = '目标会话的已验证回答'): ReturnType<AiService['runTurn']> {
  const usage = { promptTokens: 20, completionTokens: 8, cachedTokens: 6 }
  return Promise.resolve({ ok: true, status: 'capability_text_only', aiRunId: `run_${input.sessionId}`, providerId: 'local-test', model: 'requested-test', actualModel: 'step-5', reasoningEffort: input.reasoningEffort, modelCalls: 1, usage, cost: estimateModelCost({ requestedModel: 'requested-test', actualModel: 'step-5', usage }), assistantText: text, repairAttemptsUsed: 0 })
}

describe('真实跨会话咨询组合 · AAA', () => {
  it('AAA: 在真实目标会话执行并双向保存，重复响应不重复运行', async () => {
    // Arrange
    const base = await root()
    const sessions = await createSessionStore(base)
    await sessions.save({ id: 'source_a', title: '来源', mode: 'approval', reasoningEffort: 'high', messages: [{ id: 'a1', role: 'user', text: '来源私有草稿' }], activities: [], attachments: [] })
    await sessions.save({ id: 'target_b', title: '目标', mode: 'approval', reasoningEffort: 'xhigh', messages: [{ id: 'b1', role: 'user', text: '目标已有上下文' }], activities: [], attachments: [] })
    const calls: RunTurnInput[] = []
    const runtime = await createConversationRuntime({
      appDataDir: base, sessions, approvals: { request: async () => true }, emit: () => undefined,
      runTurn: input => { calls.push(input); return answer(input) },
    })
    // Act
    const created = await runtime.bridge.create({ id: 'consult_main', fromSessionId: 'source_a', toSessionId: 'target_b', query: '请总结已有上下文' })
    const [first, repeated] = await Promise.all([runtime.bridge.respond(created.id), runtime.bridge.respond(created.id)])
    const target = await sessions.load('target_b')
    const reopened = await createConversationRuntime({ appDataDir: base, sessions: await createSessionStore(base), approvals: { request: async () => true }, emit: () => undefined, runTurn: () => { throw new Error('不应再次运行') } })
    // Assert
    expect(first.status).toBe('answered')
    expect(repeated).toEqual(first)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ sessionId: 'target_b', consultDepth: 0, reasoningEffort: 'xhigh', includeDesign: false, enabledTools: ['sessions.consult'] })
    expect(calls[0]?.history).toEqual([{ role: 'user', content: '目标已有上下文' }])
    expect(calls[0]?.text).toContain('请总结已有上下文')
    expect(calls[0]?.text).not.toContain('来源私有草稿')
    expect(target?.messages).toHaveLength(3)
    expect(target?.messages[2]).toMatchObject({ consultation: { id: 'consult_main' }, executor: { kind: 'model', providerId: 'local-test', requestedModel: 'requested-test', model: 'step-5', modelCalls: 1, usage: { promptTokens: 20, completionTokens: 8, cachedTokens: 6 }, cost: { status: 'estimated' } } })
    expect((await reopened.list('source_a'))[0]?.execution).toMatchObject({ runnerId: 'run_target_b', actualModel: 'step-5', reasoningEffort: 'xhigh', usage: { cachedTokens: 6 }, cost: { status: 'estimated' } })
    expect((await reopened.list('target_b'))[0]?.execution?.cost?.totalCny).toBeGreaterThan(0)
    expect(await reopened.bridge.respond('consult_main')).toEqual(first)
    expect(await reopened.bridge.list('source_a')).toEqual([first])
    expect(await reopened.bridge.list('target_b')).toEqual([first])
  })

  it('AAA: 取消会中断真实目标调用并保留可恢复终态', async () => {
    // Arrange
    const base = await root()
    const sessions = await createSessionStore(base)
    await sessions.save({ id: 'source_a', title: '来源', mode: 'approval', reasoningEffort: null, messages: [], activities: [], attachments: [] })
    await sessions.save({ id: 'target_b', title: '目标', mode: 'approval', reasoningEffort: null, messages: [], activities: [], attachments: [] })
    const runtime = await createConversationRuntime({
      appDataDir: base, sessions, approvals: { request: async () => true }, emit: () => undefined,
      runTurn: input => new Promise((resolve, reject) => {
        const signal = input.signal as AbortSignal
        const cancel = (): void => reject(new Error('AI_E_CANCELLED: 用户取消'))
        if (signal.aborted) { cancel(); return }
        signal.addEventListener('abort', cancel, { once: true })
      }),
    })
    const controller = new AbortController()
    // Act
    const created = await runtime.bridge.create({ id: 'consult_cancel', fromSessionId: 'source_a', toSessionId: 'target_b', query: '等待取消', signal: controller.signal })
    const waiting = runtime.bridge.respond(created.id)
    controller.abort()
    const cancelled = await waiting
    // Assert
    expect(cancelled).toMatchObject({ status: 'cancelled', response: null })
    expect((await sessions.load('target_b'))?.messages).toHaveLength(1)
    const reopened = await createConversationRuntime({ appDataDir: base, sessions, approvals: { request: async () => true }, emit: () => undefined, runTurn: input => answer(input) })
    expect((await reopened.bridge.get(created.id))?.status).toBe('cancelled')
  })

  it('AAA: 模型咨询工具使用可信来源、审批与关联 ID 幂等', async () => {
    // Arrange
    const base = await root()
    const sessions = await createSessionStore(base)
    await sessions.save({ id: 'actual_source', title: '可信来源', mode: 'approval', reasoningEffort: null, messages: [], activities: [], attachments: [] })
    await sessions.save({ id: 'actual_target', title: '目标', mode: 'approval', reasoningEffort: null, messages: [], activities: [], attachments: [] })
    let runs = 0
    let approvals = 0
    const runtime = await createConversationRuntime({
      appDataDir: base, sessions, approvals: { request: async () => { approvals += 1; return true } }, emit: () => undefined,
      runTurn: input => { runs += 1; return answer(input) },
    })
    const context = { aiRunId: 'run_tool', sessionId: 'actual_source', mode: 'approval' as const }
    const args = { toSessionId: 'actual_target', query: '回答一个问题', consultId: 'consult_tool', fromSessionId: 'forged_source' }
    // Act
    const first = await runtime.tools.execute('model', 'sessions.consult', args, context)
    const repeated = await runtime.tools.execute('model', 'sessions.consult', args, context)
    const listed = await runtime.tools.execute('model', 'sessions.list', {}, context)
    // Assert
    expect(first).toMatchObject({ ok: true, result: { consultation: { id: 'consult_tool', fromSessionId: 'actual_source', toSessionId: 'actual_target', status: 'answered' } } })
    expect(repeated).toEqual(first)
    expect(runs).toBe(1)
    expect(approvals).toBe(2)
    expect(JSON.stringify(listed)).not.toContain('回答一个问题')
    expect(runtime.tools.schemas({ ...context, mode: 'plan' }).map(item => item.function.name)).toEqual(['sessions.list'])
  })

  it('AAA: 咨询链深度到达上限时不产生新的模型回合', async () => {
    // Arrange
    const base = await root()
    const sessions = await createSessionStore(base)
    for (const id of ['session_a', 'session_b', 'session_c']) await sessions.save({ id, title: id, mode: 'approval', reasoningEffort: null, messages: [], activities: [], attachments: [] })
    let runs = 0
    const runtime = await createConversationRuntime({
      appDataDir: base, sessions, approvals: { request: async () => true }, emit: () => undefined,
      runTurn: input => { runs += 1; return answer(input) },
    })
    // Act
    const rejected = await runtime.tools.execute('model', 'sessions.consult', { toSessionId: 'session_c', query: '超过深度' }, { aiRunId: 'run_depth', sessionId: 'session_b', mode: 'approval', consultDepth: 2 })
    // Assert
    expect(rejected).toMatchObject({ ok: false, code: 'E_CONSULT_DEPTH' })
    expect(runs).toBe(0)
  })
})
