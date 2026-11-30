import { describe, expect, it } from 'vitest'
import { createEditorStore } from '../src/session/store'
import { makeBus } from './fixtures/fakeBus'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../src/ports'
import { setParamCommand } from '../src/commands/builders'

function setup() {
  const fake = makeBus()
  const listeners: ((event: AiRunEvent) => void)[] = []
  let cancelled = ''
  let posted: { to: string; body: string; sessionId: string } | null = null
  const ai: AiPort = {
    isConfigured: () => true, requestDesign: async () => ({ ok: true, answer: 'unused' }),
    subscribe: listener => { listeners.push(listener); return () => undefined },
    cancelAgent: async id => { cancelled = id; return true },
    postAgent: async (to, body, sessionId) => { posted = { to, body, sessionId }; return true },
    listAgents: async () => [],
  }
  const ports: EditorPorts = { bus: fake.bus, document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) }, ai }
  return { store: createEditorStore({ ports }), bus: fake.bus, emit: (event: AiRunEvent) => listeners.forEach(listener => listener(event)), getCancelled: () => cancelled, getPosted: () => posted }
}

describe('子智能体界面状态 · AAA', () => {
  it('AAA: 建模结果按 agentId 聚合，并通过命令总线生成父会话预览', () => {
    // Arrange
    const { store, emit } = setup()
    const sessionId = store.getSnapshot().ai.sessionId
    const record = { id: 'agent_model', role: 'modeling', task: '修改旋翼', status: 'completed', result: '直径改为 950', error: null, baseRevision: store.getSnapshot().revision, commands: [setParamCommand('rot_1', 'diameter', 950)] }
    // Act
    emit({ type: 'agent.completed', aiRunId: 'child', sessionId, agentId: 'agent_model', timestampMs: 1, result: record })
    // Assert
    expect(store.getSnapshot().ai.agents[0]?.result).toBe('直径改为 950')
    expect(store.getSnapshot().ai.preview?.commands).toEqual(record.commands)
    store.applyAiPreview()
    expect(store.getSnapshot().document.components.rot_1?.params.diameter).toBe(950)
    expect(store.getSnapshot().ai.streamingText).toBeNull()
    store.dispose()
  })

  it('AAA: 计划模式不产生预览，协作消息与取消保留在当前会话', async () => {
    // Arrange
    const { store, emit, getCancelled, getPosted } = setup()
    store.setAiOptions({ mode: 'plan' })
    const sessionId = store.getSnapshot().ai.sessionId
    const base = { id: 'agent_analysis', role: 'analysis', task: '独立检查', status: 'running', result: '', error: null }
    emit({ type: 'agent.started', aiRunId: 'child', sessionId, agentId: base.id, timestampMs: 1, result: base })
    // Act
    emit({ type: 'agent.message', aiRunId: 'child', sessionId, agentId: base.id, timestampMs: 2, result: { from: base.id, to: '*', body: '缺少实际求解结果' } })
    emit({ type: 'agent.completed', aiRunId: 'child', sessionId, agentId: base.id, timestampMs: 3, result: { ...base, status: 'completed', commands: [setParamCommand('rot_1', 'diameter', 950)] } })
    await store.postAiAgent(base.id, '继续只读分析')
    await store.cancelAiAgent(base.id)
    // Assert
    expect(store.getSnapshot().ai.preview).toBeNull()
    expect(store.getSnapshot().ai.agents[0]?.messages?.[0]).toContain('缺少实际求解结果')
    expect(getPosted()).toEqual({ to: base.id, body: '继续只读分析', sessionId })
    expect(getCancelled()).toBe(base.id)
    store.dispose()
  })
})
