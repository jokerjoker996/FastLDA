import type { AiActivity, AiConsultRecord, AiCostEstimate, AiEvidenceExecution, AiEvidenceSnapshot } from '../ports'

export interface ModelUsageEntry {
  id: string
  source: 'conversation' | 'subagent' | 'consult'
  timestampMs: number
  execution: AiEvidenceExecution
}

export interface SessionUsageSummary {
  entries: ModelUsageEntry[]
  modelCalls: number
  promptTokens: number | null
  uncachedPromptTokens: number | null
  completionTokens: number | null
  cachedTokens: number | null
  totalCny: number | null
  knownCny: number
  incomplete: boolean
  usageIncomplete: boolean
  sources: string[]
}

export interface CostTimelinePoint {
  id: string
  timestampMs: number
  costCny: number
  cumulativeCny: number
}

const emptyExecution = (id: string): AiEvidenceExecution => ({ runnerId: id, requestedModel: null, actualModel: null, reasoningEffort: null, modelCalls: 0, usage: null })
const add = (left: number | null, right: number | null): number | null => right === null ? left : (left ?? 0) + right

export function executionsFromActivities(activities: readonly AiActivity[]): ModelUsageEntry[] {
  return activities.filter(item => item.type === 'model.completed' && item.status === 'ok').map(item => ({
    id: `activity:${item.id}`,
    source: 'conversation',
    timestampMs: item.timestampMs,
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
  return evidence.graphs.flatMap(graph => graph.nodes.flatMap(node => node.execution ? [{ id: `graph:${graph.id}:${node.id}`, source: 'subagent' as const, timestampMs: node.createdAtMs, execution: node.execution }] : []))
}

export function executionsFromConsultations(consultations: readonly AiConsultRecord[]): ModelUsageEntry[] {
  return consultations.flatMap(record => record.execution ? [{ id: `consult:${record.id}`, source: 'consult' as const, timestampMs: record.updatedAtMs, execution: record.execution }] : [])
}

export function entryCostCny(entry: ModelUsageEntry): number | null {
  const cost: AiCostEstimate | undefined = entry.execution.cost
  if (!cost) return null
  if (cost.totalCny !== null) return cost.totalCny
  if (cost.status !== 'partial') return null
  return (cost.uncachedInputCny ?? 0) + (cost.cachedInputCny ?? 0) + (cost.outputCny ?? 0)
}

export function buildCostTimeline(entries: readonly ModelUsageEntry[]): CostTimelinePoint[] {
  let cumulativeCny = 0
  return [...new Map(entries.map(entry => [entry.id, entry])).values()]
    .map(entry => ({ entry, costCny: entryCostCny(entry) }))
    .filter((item): item is { entry: ModelUsageEntry; costCny: number } => item.costCny !== null)
    .sort((a, b) => a.entry.timestampMs - b.entry.timestampMs || a.entry.id.localeCompare(b.entry.id))
    .map(item => {
      cumulativeCny += item.costCny
      return { id: item.entry.id, timestampMs: item.entry.timestampMs, costCny: item.costCny, cumulativeCny }
    })
}

export function summarizeModelUsage(entries: readonly ModelUsageEntry[]): SessionUsageSummary {
  const unique = new Map(entries.map(entry => [entry.id, entry]))
  const output: SessionUsageSummary = { entries: [...unique.values()], modelCalls: 0, promptTokens: null, uncachedPromptTokens: null, completionTokens: null, cachedTokens: null, totalCny: 0, knownCny: 0, incomplete: false, usageIncomplete: false, sources: [] }
  for (const entry of output.entries) {
    const { execution } = entry
    output.modelCalls += execution.modelCalls
    output.promptTokens = add(output.promptTokens, execution.usage?.promptTokens ?? null)
    output.completionTokens = add(output.completionTokens, execution.usage?.completionTokens ?? null)
    output.cachedTokens = add(output.cachedTokens, execution.usage?.cachedTokens ?? null)
    const prompt = execution.usage?.promptTokens ?? null
    const cached = execution.usage?.cachedTokens ?? null
    output.uncachedPromptTokens = prompt !== null && cached !== null ? add(output.uncachedPromptTokens, Math.max(0, prompt - cached)) : null
    if (!execution.usage || prompt === null || cached === null || execution.usage.completionTokens === null) output.usageIncomplete = true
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
  const [integer, decimals = ''] = Math.abs(value).toFixed(6).split('.')
  const trimmed = decimals.replace(/0+$/, '').padEnd(2, '0')
  return `${value < 0 ? '−' : ''}${integer}.${trimmed}`
}

export function formatTokens(value: number | null): string {
  return value === null ? '未报告' : value.toLocaleString('zh-CN')
}
