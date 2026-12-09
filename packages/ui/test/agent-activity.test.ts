import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentWorkspace } from '../src/components/AgentWorkspace'
import { EditorContext } from '../src/hooks/useEditor'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../src/ports'
import { modelingActivityDetail, modelingOperationSummary } from '../src/session/modeling-activity'
import { createEditorStore } from '../src/session/store'
import { makeBus } from './fixtures/fakeBus'

function storeWithEvents(): { store: ReturnType<typeof createEditorStore>; emit: (event: AiRunEvent) => void } {
  const fake = makeBus()
  let listener: ((event: AiRunEvent) => void) | undefined
  const ai: AiPort = {
    isConfigured: () => true,
    requestDesign: async () => ({ ok: true, answer: 'unused' }),
    subscribe: next => { listener = next; return () => undefined },
    respondNative: async () => true,
  }
  const ports: EditorPorts = {
    bus: fake.bus,
    document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: next => fake.bus.subscribe(next) },
    ai,
  }
  return { store: createEditorStore({ ports }), emit: event => listener?.(event) }
}

describe('Agent 思考摘要与原生建模轨迹 · AAA', () => {
  it('AAA: 运行时显示动画与折叠摘要，原生步骤由执行中更新为完成', async () => {
    // Arrange
    const { store, emit } = storeWithEvents()
    const sessionId = store.getSnapshot().ai.sessionId
    store.openAgentWorkspace()
    const base = { aiRunId: 'run-ui', sessionId, timestampMs: 1 }
    // Act
    emit({ ...base, type: 'run.started' })
    emit({ ...base, type: 'thought.summary', status: 'running', summary: '正在分析四旋翼装配层级' })
    emit({ ...base, type: 'native.call', callId: 'native-1', toolName: 'design.get_modeling_context', args: {}, status: 'running' })
    const running = store.getSnapshot().ai.activities.find(item => item.id === 'tool:native-1')
    const html = renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, createElement(AgentWorkspace)))
    await vi.waitFor(() => {
      expect(store.getSnapshot().ai.activities.find(item => item.id === 'tool:native-1')?.status).toBe('ok')
    })
    // Assert
    expect(running?.status).toBe('running')
    expect(running?.summary).toContain('读取建模上下文')
    expect(html).toContain('aria-label="思考摘要"')
    expect(html).toContain('aria-label="建模操作轨迹"')
    expect(html).toContain('fastlda-spinner')
    expect(html).toContain('fastlda-spin')
    expect(html).toContain('正在分析四旋翼装配层级')
    expect(store.getSnapshot().ai.activities.find(item => item.id === 'tool:native-1')?.detail).toContain('结果')
    store.dispose()
  })

  it('AAA: 完成、失败和取消都会清理全部运行状态与旋转指示', () => {
    for (const type of ['run.completed', 'run.failed', 'run.cancelled'] as const) {
      const { store, emit } = storeWithEvents()
      const sessionId = store.getSnapshot().ai.sessionId
      store.openAgentWorkspace()
      const base = { aiRunId: `terminal-${type}`, sessionId, timestampMs: 1 }
      emit({ ...base, type: 'run.started' })
      emit({ ...base, type: 'model.started', status: 'running', message: 'step-5' })
      emit({ ...base, type: 'thought.summary', status: 'running', summary: '正在分析' })
      emit({ ...base, type })
      expect(store.getSnapshot().ai.busy).toBe(false)
      expect(store.getSnapshot().ai.activities.some(activity => activity.status === 'running')).toBe(false)
      const html = renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, createElement(AgentWorkspace)))
      expect(html).not.toContain('class="fastlda-spinner"')
      expect(html).not.toContain('正在分析')
      store.dispose()
    }
  })

  it('AAA: 一个回合结束不会误停同会话其他运行中的子任务', () => {
    const { store, emit } = storeWithEvents()
    const sessionId = store.getSnapshot().ai.sessionId
    emit({ type: 'run.started', aiRunId: 'run-a', sessionId, timestampMs: 1 })
    emit({ type: 'model.started', aiRunId: 'run-a', sessionId, timestampMs: 2, status: 'running', message: 'step-5' })
    emit({ type: 'model.started', aiRunId: 'run-b', sessionId, timestampMs: 3, status: 'running', message: 'step-5' })
    emit({ type: 'thought.summary', aiRunId: 'run-b', sessionId, timestampMs: 4, status: 'running', message: 'run-b 仍在运行' })
    emit({ type: 'model.completed', aiRunId: 'run-b', sessionId, timestampMs: 5, status: 'ok' })
    emit({ type: 'run.completed', aiRunId: 'run-a', sessionId, timestampMs: 6 })
    const activities = store.getSnapshot().ai.activities
    expect(activities.filter(item => item.aiRunId === 'run-a').every(item => item.status !== 'running')).toBe(true)
    expect(activities.find(item => item.aiRunId === 'run-b' && item.type === 'thought.summary')?.status).toBe('running')
    expect(activities.find(item => item.aiRunId === 'run-b' && item.type === 'model.started')?.status).toBe('ok')
    emit({ type: 'run.completed', aiRunId: 'run-b', sessionId, timestampMs: 6 })
    expect(store.getSnapshot().ai.activities.some(item => item.status === 'running')).toBe(false)
    store.dispose()
  })

  it('AAA: 接口真实思考内容可折叠查看，回合结束后仍保留', () => {
    // Arrange
    const { store, emit } = storeWithEvents()
    const sessionId = store.getSnapshot().ai.sessionId
    store.openAgentWorkspace()
    const base = { aiRunId: 'run-reasoning', sessionId, timestampMs: 1 }
    // Act
    emit({ ...base, type: 'run.started' })
    emit({ ...base, type: 'model.reasoning', status: 'running', summary: '模型思考（接口返回）', message: '先检查两个源实体。' })
    emit({ ...base, type: 'model.reasoning', status: 'running', summary: '模型思考（接口返回）', message: '先检查两个源实体。再检查接合边和闭合性。' })
    emit({ ...base, type: 'run.completed' })
    const activity = store.getSnapshot().ai.activities.find(item => item.id === 'reasoning:run-reasoning')
    const html = renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, createElement(AgentWorkspace)))
    // Assert
    expect(activity?.detail).toBe('先检查两个源实体。再检查接合边和闭合性。')
    expect(activity?.status).toBe('ok')
    expect(html).toContain('aria-label="模型思考内容"')
    expect(html).toContain('先检查两个源实体。再检查接合边和闭合性。')
    expect(html).toContain('模型思考（接口返回）')
    store.dispose()
  })

  it('AAA: 参数修改轨迹包含目标与值，敏感键不进入展示文本', () => {
    const summary = modelingOperationSummary('design.preview_parametric_edit', {
      items: [{ componentId: 'rotor_01', set: { diameter: 320 } }],
    })
    const detail = modelingActivityDetail({ diameter: 320, apiKey: 'must-not-show', nested: { token: 'must-not-show' } })
    expect(summary).toContain('rotor_01')
    expect(summary).toContain('320')
    expect(detail).toContain('320')
    expect(detail).not.toContain('must-not-show')
    expect(detail).not.toContain('apiKey')
    expect(detail).not.toContain('token')
  })
})
