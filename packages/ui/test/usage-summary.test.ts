import { describe, expect, it } from 'vitest'
import type { AiActivity, AiConsultRecord, AiCostEstimate, AiEvidenceExecution, AiEvidenceSnapshot } from '../src/ports'
import { executionsFromActivities, executionsFromConsultations, executionsFromEvidence, formatCny, summarizeModelUsage } from '../src/session/usageSummary'

const cost = (total: number): AiCostEstimate => ({ status: 'estimated', currency: 'CNY', model: 'step-5', modelBasis: 'actual', pricingSource: 'stepfun-test', pricingUrl: 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md', totalCny: total, uncachedInputCny: total / 3, cachedInputCny: total / 3, outputCny: total / 3, reason: null })
const execution = (id: string, total: number, calls = 1): AiEvidenceExecution => ({ runnerId: id, requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'high', modelCalls: calls, usage: { promptTokens: 100 * calls, completionTokens: 20 * calls, cachedTokens: 30 * calls }, cost: cost(total) })

describe('模型用量与费用汇总 · AAA', () => {
  it('AAA: 同一回合多次调用累加，图与咨询按记录去重', () => {
    // Arrange
    const activities: AiActivity[] = [
      { id: '1', type: 'model.completed', status: 'ok', summary: 'first', timestampMs: 1, aiRunId: 'run_same', requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'high', usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 30 }, cost: cost(0.01) },
      { id: '2', type: 'model.completed', status: 'ok', summary: 'second', timestampMs: 2, aiRunId: 'run_same', requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'high', usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 30 }, cost: cost(0.01) },
    ]
    const evidence: AiEvidenceSnapshot = {
      graphs: [{ id: 'graph_1', sessionId: 's', revision: 2, nodes: [{ id: 'agent_1', role: 'solver', status: 'completed', attempt: 1, idempotencyKey: 'k', createdAtMs: 2, inputRefs: [], outputRefs: ['artifact'], error: null, execution: execution('run_agent', 0.03, 2) }] }],
      artifacts: [{ id: 'artifact', kind: 'aero-result', contentHash: 'sha256:x', sourceRevision: 1, evidence: 'assumption', parents: [], producer: { agentId: 'agent_1', tool: 'ai.runTurn', toolVersion: '1' }, execution: execution('run_agent', 0.03, 2) }],
    }
    const consultation: AiConsultRecord = { schema: 'fastlda.conversation-consult/v1', id: 'consult_1', fromSessionId: 'a', toSessionId: 'b', query: 'q', status: 'answered', response: 'a', error: null, depth: 0, createdAtMs: 1, updatedAtMs: 2, execution: execution('run_consult', 0.04) }
    // Act
    const summary = summarizeModelUsage([
      ...executionsFromActivities(activities),
      ...executionsFromEvidence(evidence),
      ...executionsFromConsultations([consultation, consultation]),
    ])
    // Assert
    expect(summary.modelCalls).toBe(5)
    expect(summary.promptTokens).toBe(500)
    expect(summary.completionTokens).toBe(100)
    expect(summary.cachedTokens).toBe(150)
    expect(summary.totalCny).toBe(0.09)
    expect(summary.incomplete).toBe(false)
  })

  it('AAA: 部分价格未知时显示已知部分，不伪造完整总价', () => {
    // Arrange
    const missing = execution('missing', 0)
    delete missing.cost
    // Act
    const summary = summarizeModelUsage([{ id: 'known', source: 'conversation', timestampMs: 1, execution: execution('known', 0.02) }, { id: 'missing', source: 'subagent', timestampMs: 2, execution: missing }])
    // Assert
    expect(summary.totalCny).toBeNull()
    expect(summary.knownCny).toBe(0.02)
    expect(summary.incomplete).toBe(true)
    expect(formatCny(0.02)).toBe('0.02')
  })
})
