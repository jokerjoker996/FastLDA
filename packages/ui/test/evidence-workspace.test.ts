import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentWorkspace } from '../src/components/AgentWorkspace'
import { EditorContext } from '../src/hooks/useEditor'
import type { AiEvidenceSnapshot, AiPort, DocumentLike, EditorPorts } from '../src/ports'
import { createEditorStore } from '../src/session/store'
import { makeBus } from './fixtures/fakeBus'

function render(ai: AiPort, evidence?: AiEvidenceSnapshot): { html: string; store: ReturnType<typeof createEditorStore> } {
  const fake = makeBus()
  const ports: EditorPorts = { bus: fake.bus, document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) }, ai }
  const store = createEditorStore({ ports })
  if (evidence) store.setAiPrompt('保留当前输入')
  const html = renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, createElement(AgentWorkspace)))
  return { html, store }
}

describe('F01 工作台证据投影 · AAA', () => {
  it('AAA: 只读显示真实模型、证据等级和聚合 token，不展示产物正文', async () => {
    // Arrange
    const snapshot: AiEvidenceSnapshot = {
      graphs: [{ id: 'graph_agent_1', sessionId: 'session_a', revision: 2, nodes: [{ id: 'agent_1', role: 'solver', status: 'completed', attempt: 1, idempotencyKey: 'graph1:key', createdAtMs: 1, inputRefs: ['artifact_input'], outputRefs: ['artifact_output'], error: null, execution: { runnerId: 'run_1', requestedModel: 'requested-step5', actualModel: 'step-5', reasoningEffort: 'xhigh', modelCalls: 2, usage: { promptTokens: 30, completionTokens: 12, cachedTokens: 8 }, cost: { status: 'estimated', currency: 'CNY', model: 'step-5', modelBasis: 'actual', pricingSource: 'stepfun-test', pricingUrl: 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md', totalCny: 0.01, uncachedInputCny: 0.004, cachedInputCny: 0.001, outputCny: 0.005, reason: null } } }] }],
      artifacts: [{ id: 'artifact_output', kind: 'aero-result', contentHash: 'sha256:abc123', sourceRevision: 3, evidence: 'assumption', parents: ['artifact_input'], producer: { agentId: 'agent_1', tool: 'openai-compatible-chat', toolVersion: '1.0.0' } }],
    }
    const ai: AiPort = { isConfigured: () => true, requestDesign: async () => ({ ok: true, answer: 'unused' }), getAgentEvidence: async () => snapshot }
    const fake = makeBus()
    const store = createEditorStore({ ports: { bus: fake.bus, document: { getDocument: () => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) }, ai } })
    await store.refreshAiEvidence()
    // Act
    const html = renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, createElement(AgentWorkspace)))
    // Assert
    expect(html).toContain('证据')
    expect(html).toContain('响应 step-5')
    expect(html).toContain('aria-label="当前会话用量卡片"')
    expect(html).toContain('2 次调用')
    expect(html).toContain('¥0.01')
    expect(html).not.toContain('aria-label="用量与估算费用"')
    expect(html).toContain('公开按量估算 ¥0.01')
    expect(html).toContain('假设')
    expect(html).toContain('30 输入')
    expect(html).toContain('openai-compatible-chat@1.0.0')
    expect(html).not.toContain('模型原始回答正文')
    store.dispose()
  })

  it('AAA: 证据端口缺失时不显示伪造统计或模板卡', () => {
    // Arrange / Act
    const { html, store } = render({ isConfigured: () => false, requestDesign: async () => ({ ok: true, answer: 'unused' }) })
    // Assert
    expect(html).toContain('暂无计划、活动或产物')
    expect(html).not.toContain('个节点 · 图版本')
    expect(store.getSnapshot().ai.evidence).toEqual({ graphs: [], artifacts: [] })
    store.dispose()
  })
})
