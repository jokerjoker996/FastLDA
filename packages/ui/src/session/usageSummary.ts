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
  /** 任一调用未报告该字段时为 null；已知部分不会被冒充为完整总量。 */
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
  const parts = [cost.uncachedInputCny, cost.cachedInputCny, cost.outputCny].filter((value): value is number => value !== null)
  return parts.length ? parts.reduce((sum, value) => sum + value, 0) : null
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
  let promptComplete = true
  let uncachedComplete = true
  let completionComplete = true
  let cachedComplete = true
  for (const entry of output.entries) {
    const { execution } = entry
    output.modelCalls += execution.modelCalls
    const prompt = execution.usage?.promptTokens ?? null
    const completion = execution.usage?.completionTokens ?? null
    const cached = execution.usage?.cachedTokens ?? null
    if (prompt === null) { promptComplete = false; output.promptTokens = null }
    else if (promptComplete) output.promptTokens = (output.promptTokens ?? 0) + prompt
    if (completion === null) { completionComplete = false; output.completionTokens = null }
    else if (completionComplete) output.completionTokens = (output.completionTokens ?? 0) + completion
    if (cached === null) { cachedComplete = false; output.cachedTokens = null }
    else if (cachedComplete) output.cachedTokens = (output.cachedTokens ?? 0) + cached
    const uncached = prompt !== null && cached !== null ? Math.max(0, prompt - cached) : null
    if (uncached === null) { uncachedComplete = false; output.uncachedPromptTokens = null }
    else if (uncachedComplete) output.uncachedPromptTokens = (output.uncachedPromptTokens ?? 0) + uncached
    if (!execution.usage || uncached === null || completion === null) output.usageIncomplete = true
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
