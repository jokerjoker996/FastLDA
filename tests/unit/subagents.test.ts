import { describe, expect, it } from 'vitest'
import type { AiService, HarnessRunEvent, HarnessToolContext } from '@fastlda/ai'
import { createSubagentCoordinator, type AgentRecord } from '../../apps/desktop/src/main/ai/harness/subagents'
import type { HostToolRegistry } from '../../apps/desktop/src/main/ai/harness/host-tools'

const baseTools = {
  refresh: async () => undefined,
  definitions: () => [], schemas: () => [], permissionOf: () => null,
  execute: async () => ({ ok: false as const, code: 'E_NOT_IMPLEMENTED', message: 'not used' }),
} as HostToolRegistry
const context = (patch: Partial<HarnessToolContext> = {}): HarnessToolContext => ({ aiRunId: 'parent-run', sessionId: 'parent-session', mode: 'approval', ...patch })
const success = (aiRunId: string, patch: Record<string, unknown> = {}) => ({ ok: true, status: 'ok', aiRunId, repairAttemptsUsed: 0, ...patch }) as Awaited<ReturnType<AiService['runTurn']>>

function fixture(runTurn?: AiService['runTurn'], approvals = true) {
  const events: HarnessRunEvent[] = []
  const requests: string[] = []
  let sequence = 0
  let coordinator: ReturnType<typeof createSubagentCoordinator>
  const runner: AiService['runTurn'] = runTurn ?? (async input => success(`run-${input.agentId}`, { assistantText: '完成', mode: input.mode }))
  coordinator = createSubagentCoordinator({
    tools: baseTools, runTurn: runner,
    approvals: { request: async request => { requests.push(request.toolName); return approvals } },
    emit: event => events.push(event), newId: () => `${++sequence}`.padStart(4, '0'),
  })
  return { coordinator, events, requests }
}

describe('子智能体受控协作', () => {
  it('建模命令与真实 revision 返回父会话；同组 agent 可读写共享留言', async () => {
    const calls: Parameters<AiService['runTurn']>[0][] = []
    let modelId = ''
    const { coordinator, events } = fixture(async input => {
      calls.push(input)
      const child = context({ aiRunId: `run-${input.agentId}`, sessionId: input.sessionId!, agentId: input.agentId, mode: input.mode })
      if (input.text.includes('你负责参数化几何')) {
        await coordinator.tools.execute('model', 'agents.post', { to: '*', body: '矩形截面命令已生成' }, child)
        return success(child.aiRunId, { intent: '创建自定义机身', baseRevision: 7, commands: [{ type: 'component.create', payload: { type: 'body' } }] })
      }
      const listed = await coordinator.tools.execute('model', 'agents.list', {}, child)
      expect(JSON.stringify(listed)).toContain(modelId)
      const read = await coordinator.tools.execute('model', 'agents.read', { agentId: modelId }, child)
      expect(JSON.stringify(read)).toContain('矩形截面命令已生成')
      await coordinator.tools.execute('model', 'agents.post', { to: modelId, body: '已复核：保留闭合轮廓与站位顺序' }, child)
      return success(child.aiRunId, { assistantText: '分析完成' })
    })
    const model = await coordinator.launch('modeling', '创建自定义机身', context({ mode: 'develop' }))
    modelId = model.id
    await coordinator.settled(model.id)
    const analysis = await coordinator.launch('analysis', '复核机身', context({ mode: 'develop' }))
    await coordinator.settled(analysis.id)
    expect(calls.map(call => call.mode)).toEqual(['develop', 'develop'])
    expect(coordinator.read(model.id)?.commands).toHaveLength(1)
    expect(coordinator.read(model.id)?.baseRevision).toBe(7)
    expect(coordinator.read(model.id)?.messages.map(item => item.body)).toEqual(['矩形截面命令已生成', '已复核：保留闭合轮廓与站位顺序'])
    expect(events.filter(event => event.type === 'agent.completed').map(event => event.agentId)).toEqual([model.id, analysis.id])
    expect(coordinator.tools.permissionOf('files.write')).toBeNull()
    expect(calls[0]?.enabledTools).toContain('design.preview_commands')
    expect(calls[0]?.enabledTools).not.toContain('aero.run')
    expect(calls[1]?.enabledTools).not.toContain('design.preview_commands')
    coordinator.dispose()
  })

  it('模型派发与取消经过审批，拒绝后没有子任务', async () => {
    const { coordinator, requests } = fixture(undefined, false)
    const denied = await coordinator.tools.execute('model', 'agents.launch', { role: 'solver', task: '运行计算' }, context())
    expect(denied.ok).toBe(false)
    expect(denied.ok ? '' : denied.code).toBe('AI_E_PERMISSION_DENIED')
    expect(requests).toEqual(['agents.launch'])
    expect(coordinator.list('parent-session')).toEqual([])
    coordinator.dispose()
  })

  it('事件只映射审批和原生调用，子回合结束不会结束父回合', async () => {
    let release: (() => void) | undefined
    const waiting = new Promise<void>(resolve => { release = resolve })
    const { coordinator } = fixture(async input => { await waiting; return success(`run-${input.agentId}`) })
    const agent = await coordinator.launch('solver', '等待计算', context())
    const native = coordinator.mapEvent({ type: 'native.call', aiRunId: 'child-run', sessionId: agent.agentSessionId, timestampMs: 1, callId: 'call-1', toolName: 'aero.get_result' })
    expect(native).toMatchObject({ sessionId: 'parent-session', agentId: agent.id, callId: 'call-1' })
    expect(coordinator.mapEvent({ type: 'run.completed', aiRunId: 'child-run', sessionId: agent.agentSessionId, timestampMs: 1 })).toBeNull()
    expect(coordinator.mapEvent({ type: 'run.completed', aiRunId: 'parent-run', sessionId: 'parent-session', timestampMs: 1 })?.sessionId).toBe('parent-session')
    expect(coordinator.cancel(agent.id)).toBe(true)
    release?.()
    expect((await coordinator.settled(agent.id))?.status).toBe('cancelled')
    coordinator.dispose()
  })

  it('拒绝重复与超额并发，跨会话不能读取或留言', async () => {
    const pending: AgentRecord[] = []
    const { coordinator } = fixture(async input => { await new Promise<void>(resolve => (input.signal as AbortSignal).addEventListener('abort', () => resolve(), { once: true })); return success(`run-${input.agentId}`) })
    for (const [index, role] of ['modeling', 'solver', 'analysis', 'modeling'].entries()) pending.push(await coordinator.launch(role as 'modeling', `任务 ${index}`, context()))
    await expect(coordinator.launch('modeling', '额外并发', context())).rejects.toThrow('E_AGENT_CONCURRENCY')
    await expect(coordinator.launch('modeling', '任务 0', context())).rejects.toThrow('E_AGENT_CONCURRENCY')
    expect(() => coordinator.post({ to: pending[0]!.id, body: '越界读取' }, context({ sessionId: 'another-session' }))).toThrow('E_AGENT_NOT_FOUND')
    const read = await coordinator.tools.execute('model', 'agents.read', { agentId: pending[0]!.id }, context({ agentId: pending[1]!.id, sessionId: pending[1]!.agentSessionId }))
    expect(read.ok).toBe(true)
    for (const agent of pending) coordinator.cancel(agent.id)
    for (const agent of pending) await coordinator.settled(agent.id)
    coordinator.dispose()
  })
})
