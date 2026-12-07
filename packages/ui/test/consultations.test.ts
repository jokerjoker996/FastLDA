import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ConsultationPanel } from '../src/components/ConsultationPanel'
import { AiPanel } from '../src/components/AiPanel'
import { EditorContext } from '../src/hooks/useEditor'
import type { AiConsultRecord, AiPort, DocumentLike, EditorPorts } from '../src/ports'
import { createEditorStore } from '../src/session/store'
import { makeBus } from './fixtures/fakeBus'

function setup() {
  const fake = makeBus()
  const records: AiConsultRecord[] = []
  const saves: string[] = []
  const requests: { fromSessionId: string; toSessionId: string; query: string }[] = []
  let emitEvent: (event: { type: string; aiRunId: string; sessionId?: string; timestampMs: number }) => void = () => undefined
  const sessions = new Map<string, { id: string; title: string; mode: 'approval'; reasoningEffort: 'high'; messages: { id: string; role: 'user' | 'assistant'; text: string }[]; activities: []; attachments: [] }>()
  sessions.set('target_b', { id: 'target_b', title: '求解分析', mode: 'approval', reasoningEffort: 'high', messages: [{ id: 'old', role: 'user', text: '目标上下文' }], activities: [], attachments: [] })
  const ai: AiPort = {
    isConfigured: () => true,
    requestDesign: async () => ({ ok: true, answer: 'unused' }),
    subscribe: listener => { emitEvent = event => listener(event); return () => undefined },
    saveSession: async session => { saves.push(session.id); sessions.set(session.id, session as never); return true },
    listSessions: async () => [...sessions.values()].map(item => ({ id: item.id, title: item.title, updatedAtMs: 1, messageCount: item.messages.length })),
    loadSession: async id => id ? sessions.get(id) as never : null,
    consultSession: async input => {
      requests.push(input)
      const record: AiConsultRecord = { schema: 'fastlda.conversation-consult/v1', id: 'consult_ui', fromSessionId: input.fromSessionId, toSessionId: input.toSessionId, query: input.query, status: 'answered', response: '真实目标答复', error: null, depth: 0, createdAtMs: 1, updatedAtMs: 2 }
      if (!records.length) records.push(record)
      return { ok: true, consultation: record }
    },
    listConsultations: async () => records.map(record => ({ ...record })),
    cancelConsultation: async id => {
      const current = records.find(item => item.id === id)
      return current ? { ...current, status: 'cancelled', response: null, error: '用户取消', updatedAtMs: 3 } : null
    },
    respondConsultation: async id => records.find(item => item.id === id) ?? null,
  }
  const ports: EditorPorts = { bus: fake.bus, document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) }, ai }
  const store = createEditorStore({ ports })
  return { store, ai, records, saves, requests, emit: (event: { type: string; aiRunId: string; sessionId?: string; timestampMs: number }) => emitEvent(event) }
}

function render(store: ReturnType<typeof setup>['store'], element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, element))
}

describe('跨会话咨询界面与状态 · AAA', () => {
  it('AAA: 先保存可信来源，再请求目标并展示同一份持久答复', async () => {
    // Arrange
    const { store, records, saves, requests } = setup()
    await store.refreshAiSessions()
    const sourceId = store.getSnapshot().ai.sessionId
    // Act
    const result = await store.consultAiSession('target_b', '请根据已有分析给出结论')
    await store.refreshAiConsultations()
    const html = render(store, createElement(ConsultationPanel, { onClose: () => undefined }))
    // Assert
    expect(saves[0]).toBe(sourceId)
    expect(requests).toEqual([{ fromSessionId: sourceId, toSessionId: 'target_b', query: '请根据已有分析给出结论' }])
    expect(result?.id).toBe('consult_ui')
    expect(records[0]?.status).toBe('answered')
    expect(store.getSnapshot().ai.consultations[0]?.response).toBe('真实目标答复')
    expect(html).toContain('真实目标答复')
    expect(html).toContain('求解分析')
    expect(store.getSnapshot().ai.consultBusy).toBe(false)
    store.dispose()
  })

  it('AAA: 运行中不能切换会话或清空工作台，未发送输入仍保留', async () => {
    // Arrange
    const { store, emit } = setup()
    store.setAiPrompt('不要丢失这句话')
    emit({ type: 'run.started', aiRunId: 'run_active', sessionId: store.getSnapshot().ai.sessionId, timestampMs: 1 })
    // Act
    await store.loadAiSession('target_b')
    store.clearAiConversation()
    // Assert
    expect(store.getSnapshot().ai.busy).toBe(true)
    expect(store.getSnapshot().ai.prompt).toBe('不要丢失这句话')
    expect(store.getSnapshot().ai.message).toContain('请先完成或停止')
    expect(store.getSnapshot().ai.sessionId).not.toBe('target_b')
    store.dispose()
  })

  it('AAA: 自动保存成功后立即刷新左侧会话摘要', async () => {
    // Arrange
    const { store } = setup()
    const id = store.getSnapshot().ai.sessionId
    // Act
    store.setAiOptions({ reasoningEffort: 'xhigh' })
    await new Promise(resolve => setTimeout(resolve, 350))
    // Assert
    expect(store.getSnapshot().ai.sessions.some(session => session.id === id)).toBe(true)
    store.dispose()
  })

  it('AAA: 五档思考可见，空状态没有模板建议卡', () => {
    // Arrange
    const { store } = setup()
    // Act
    const html = render(store, createElement(AiPanel, { presentation: 'workspace' }))
    // Assert
    expect(html).toContain('value="medium"')
    expect(html).toContain('value="xhigh"')
    expect(html).toContain('开始一个设计任务')
    expect(html).toContain('使用说明')
    expect(html).not.toContain('导入翼型并配置到主翼')
    store.dispose()
  })
})
