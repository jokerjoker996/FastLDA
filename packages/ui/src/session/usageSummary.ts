import type { AiActivity, AiConsultRecord, AiCostEstimate, AiEvidenceExecution, AiEvidenceSnapshot } from '../ports'

export interface ModelUsageEntry {
  id: string
  execution: AiEvidenceExecution
}

export interface SessionUsageSummary {
  entries: ModelUsageEntry[]
  modelCalls: number
  promptTokens: number | null
  completionTokens: number | null
  cachedTokens: number | null
  totalCny: number | null
  knownCny: number
  incomplete: boolean
  sources: string[]
}

const emptyExecution = (id: string): AiEvidenceExecution => ({ runnerId: id, requestedModel: null, actualModel: null, reasoningEffort: null, modelCalls: 0, usage: null })
const add = (left: number | null, right: number | null): number | null => right === null ? left : (left ?? 0) + right

export function executionsFromActivities(activities: readonly AiActivity[]): ModelUsageEntry[] {
  return activities.filter(item => item.type === 'model.completed' && item.status === 'ok').map(item => ({
    id: `activity:${item.id}`,
    execution: {
      ...emptyExecution(item.aiRunId ?? item.id),
      requestedModel: item.requestedModel ?? null,
      actualModel: item.actualModel ?? null,
      reasoningEffort: item.reasoningEffort ?? null,
      modelCalls: 1,
      usage: item.usage ?? null,
      ...(item.cost ? { cost: item.cost } : {}),
    },
  }))
}

export function executionsFromEvidence(evidence: AiEvidenceSnapshot): ModelUsageEntry[] {
  return evidence.graphs.flatMap(graph => graph.nodes.flatMap(node => node.execution ? [{ id: `graph:${graph.id}:${node.id}`, execution: node.execution }] : []))
}

export function executionsFromConsultations(consultations: readonly AiConsultRecord[]): ModelUsageEntry[] {
  return consultations.flatMap(record => record.execution ? [{ id: `consult:${record.id}`, execution: record.execution }] : [])
}

export function summarizeModelUsage(entries: readonly ModelUsageEntry[]): SessionUsageSummary {
  const unique = new Map(entries.map(entry => [entry.id, entry]))
  const output: SessionUsageSummary = { entries: [...unique.values()], modelCalls: 0, promptTokens: null, completionTokens: null, cachedTokens: null, totalCny: 0, knownCny: 0, incomplete: false, sources: [] }
  for (const entry of output.entries) {
    const { execution } = entry
    output.modelCalls += execution.modelCalls
    output.promptTokens = add(output.promptTokens, execution.usage?.promptTokens ?? null)
    output.completionTokens = add(output.completionTokens, execution.usage?.completionTokens ?? null)
    output.cachedTokens = add(output.cachedTokens, execution.usage?.cachedTokens ?? null)
    const cost: AiCostEstimate | undefined = execution.cost
    if (!cost || cost.status !== 'estimated' || cost.totalCny === null) {
      output.incomplete = true
      output.totalCny = null
    } else if (output.totalCny !== null) output.totalCny += cost.totalCny
    if (cost) {
      output.knownCny += (cost.uncachedInputCny ?? 0) + (cost.cachedInputCny ?? 0) + (cost.outputCny ?? 0)
      if (!output.sources.includes(cost.pricingSource)) output.sources.push(cost.pricingSource)
    } else output.incomplete = true
  }
  output.knownCny = Math.round(output.knownCny * 100_000_000) / 100_000_000
  if (output.totalCny !== null) output.totalCny = Math.round(output.totalCny * 100_000_000) / 100_000_000
  return output
}

export function formatCny(value: number): string {
  return value !== 0 && Math.abs(value) < 0.01 ? value.toFixed(6).replace(/0+$/, '') : value.toFixed(2)
}

export function formatTokens(value: number | null): string {
  return value === null ? '未报告' : value.toLocaleString('zh-CN')
}
