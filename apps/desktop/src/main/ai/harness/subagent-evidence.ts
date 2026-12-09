/** F01 子任务证据适配：只包装可信子任务身份，不改变模型、工具或审批权限。 */

import type { AiService, AiTurnResult, RunTurnInput } from '@fastlda/ai'
import { createArtifactStore } from './artifact-store'
import { createDesignRunGraphStore } from './design-run-graph'
import { DEFAULT_DESIGN_TASK_BUDGET } from './design-task-contract'
import type {
  ArtifactKind,
  ArtifactRef,
  DesignRunGraph,
  DesignTaskRole,
  EvidenceEffort,
  EvidenceExecution,
  EvidenceTokenUsage,
} from './evidence-types'

export interface SubagentEvidenceOptions {
  appDataDir: string
  toolVersion?: string
  now?: () => number
}

export interface SubagentEvidenceSnapshot {
  graphs: DesignRunGraph[]
  artifacts: ArtifactRef[]
}

export interface SubagentEvidence {
  runTurn(input: RunTurnInput, next: AiService['runTurn']): Promise<AiTurnResult>
  snapshot(sessionId: string): Promise<SubagentEvidenceSnapshot>
}

type EvidenceRole = NonNullable<RunTurnInput['evidenceRole']>
type SanitizedText = { text: string; redacted: boolean }

const GRAPH_ROLE: Record<EvidenceRole, DesignTaskRole> = {
  modeling: 'modeling',
  solver: 'solver',
  analysis: 'verifier',
}
const OUTPUT_KIND: Record<EvidenceRole, ArtifactKind> = {
  modeling: 'design',
  solver: 'aero-result',
  analysis: 'constraint-report',
}
const BUDGET = DEFAULT_DESIGN_TASK_BUDGET
const REDACTED_SECRET = '[REDACTED_SECRET]'
const REDACTED_PATH = '[REDACTED_PATH]'
const SECRET_KEY = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization|credential|credentials)$/i
const TEXT_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{3,}/gi, `Bearer ${REDACTED_SECRET}`],
  [/\b(?:sk|pk)[-_][A-Za-z0-9_-]{4,}\b/g, REDACTED_SECRET],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, REDACTED_SECRET],
  [/\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization)\b\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/gi, REDACTED_SECRET],
  [/\bfile:\/\/\/[^\s"'`]+/gi, REDACTED_PATH],
  [/\b[A-Za-z]:[\\/][^\s"'`]+/g, REDACTED_PATH],
  [/\\\\[^\s"'`]+/g, REDACTED_PATH],
  [/(?<![:/])\/(?:[^\s/:'"`]+\/)+[^\s:'"`]*/g, REDACTED_PATH],
  [/(?<![:/])\/(?:home|Users|tmp|var|etc|opt|root|mnt|media|workspace|private|srv)(?![\w-])/g, REDACTED_PATH],
]

function sanitizeText(value: string, limit: number): SanitizedText {
  let text = value
  for (const [pattern, replacement] of TEXT_REPLACEMENTS) text = text.replace(pattern, replacement)
  let redacted = text !== value
  if (text.length > limit) {
    text = text.slice(0, limit)
    redacted = true
  }
  return { text, redacted }
}

interface JsonSanitizer {
  redacted: boolean
  seen: WeakSet<object>
}

function sanitizeJson(value: unknown, state: JsonSanitizer, depth = 0, key?: string): unknown {
  if (key !== undefined && SECRET_KEY.test(key)) {
    state.redacted = true
    return REDACTED_SECRET
  }
  if (typeof value === 'string') {
    const clean = sanitizeText(value, 4000)
    state.redacted ||= clean.redacted
    return clean.text
  }
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    state.redacted = true
    return null
  }
  if (typeof value !== 'object') {
    state.redacted = true
    return null
  }
  if (depth >= 8 || state.seen.has(value)) {
    state.redacted = true
    return '[TRUNCATED]'
  }
  state.seen.add(value)
  if (Array.isArray(value)) {
    if (value.length > 128) state.redacted = true
    return value.slice(0, 128).map(item => sanitizeJson(item, state, depth + 1))
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 64) state.redacted = true
  const output: Record<string, unknown> = {}
  for (const [entryKey, entryValue] of entries.slice(0, 64)) {
    const cleanKey = sanitizeText(entryKey, 128)
    state.redacted ||= cleanKey.redacted
    output[cleanKey.text] = sanitizeJson(entryValue, state, depth + 1, entryKey)
  }
  return output
}

function sanitizeCommands(commands: AiTurnResult['commands']): { commands: unknown[]; redacted: boolean } {
  const state: JsonSanitizer = { redacted: (commands?.length ?? 0) > 12, seen: new WeakSet() }
  const output = (commands ?? []).slice(0, 12).map(command => {
    const clean = sanitizeJson(command, state)
    if (JSON.stringify(clean).length <= 8000) return clean
    state.redacted = true
    const type = typeof command === 'object' && command !== null && 'type' in command && typeof command.type === 'string'
      ? sanitizeText(command.type, 128).text
      : 'unknown'
    return { type, truncated: true }
  })
  return { commands: output, redacted: state.redacted }
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function executionOf(result: AiTurnResult): EvidenceExecution {
  const efforts: EvidenceEffort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max', null]
  const reasoningEffort = efforts.includes(result.reasoningEffort ?? null) ? result.reasoningEffort ?? null : null
  let usage: EvidenceTokenUsage | null = null
  if (result.usage && typeof result.usage === 'object') {
    usage = {
      promptTokens: nullableNumber(result.usage.promptTokens),
      completionTokens: nullableNumber(result.usage.completionTokens),
      cachedTokens: nullableNumber(result.usage.cachedTokens),
    }
  }
  return {
    runnerId: result.aiRunId,
    requestedModel: typeof result.model === 'string' && result.model.length > 0 ? result.model : null,
    actualModel: typeof result.actualModel === 'string' && result.actualModel.length > 0 ? result.actualModel : null,
    reasoningEffort,
    modelCalls: nullableNumber(result.modelCalls) ?? 0,
    usage,
    ...(result.cost ? { cost: { ...result.cost } } : {}),
  }
}

function rawError(error: unknown): string {
  const record = typeof error === 'object' && error !== null ? error as { code?: unknown; message?: unknown } : null
  const code = typeof record?.code === 'string' ? record.code : ''
  const message = error instanceof Error
    ? error.message
    : typeof record?.message === 'string'
      ? record.message
      : String(error)
  return code && !message.includes(code) ? `${code}: ${message}` : message
}

function isCancellation(error: unknown): boolean {
  const record = typeof error === 'object' && error !== null ? error as { code?: unknown; name?: unknown } : null
  return record?.code === 'AI_E_CANCELLED' || record?.name === 'AbortError' || /\bAI_E_CANCELLED\b/.test(rawError(error))
}

function failureText(result: AiTurnResult): string {
  const degraded = result.degraded ? `${result.degraded.code}: ${result.degraded.message}` : '子任务未成功完成'
  const issues = result.issues?.filter(issue => issue.severity === 'error').slice(0, 6)
    .map(issue => `${issue.code}: ${issue.message}`).join('；')
  return sanitizeText([degraded, issues].filter(Boolean).join('\n'), 1000).text
}

function resultIsCancellation(result: AiTurnResult): boolean {
  return result.degraded?.code === 'AI_E_CANCELLED' || result.issues?.some(issue => issue.code === 'AI_E_CANCELLED') === true
}

function outputContent(result: AiTurnResult): { content: Record<string, unknown>; redacted: boolean } {
  const assistantText = sanitizeText(result.assistantText ?? '', 8000)
  const intent = sanitizeText(result.intent ?? '', 2000)
  const status = sanitizeText(String(result.status), 64)
  const commands = sanitizeCommands(result.commands)
  return {
    content: {
      assistantText: assistantText.text,
      intent: intent.text,
      status: status.text,
      commands: commands.commands,
      redacted: assistantText.redacted || intent.redacted || status.redacted || commands.redacted,
    },
    redacted: assistantText.redacted || intent.redacted || status.redacted || commands.redacted,
  }
}

function cloneExecution(execution: EvidenceExecution): EvidenceExecution {
  return { ...execution, usage: execution.usage ? { ...execution.usage } : null, ...(execution.cost ? { cost: { ...execution.cost } } : {}) }
}

function graphProjection(graph: DesignRunGraph): DesignRunGraph {
  return {
    ...graph,
    nodes: graph.nodes.map(node => ({
      ...node,
      dependsOn: [...node.dependsOn],
      inputRefs: [...node.inputRefs],
      outputRefs: [...node.outputRefs],
      ...(node.execution ? { execution: cloneExecution(node.execution) } : {}),
      error: node.error === null ? null : sanitizeText(node.error, 1000).text,
    })).sort((a, b) => a.id.localeCompare(b.id)),
  }
}

function artifactProjection(ref: ArtifactRef): ArtifactRef {
  return {
    ...ref,
    producer: { ...ref.producer },
    parents: [...ref.parents],
    ...(ref.execution ? { execution: cloneExecution(ref.execution) } : {}),
  }
}

export function createSubagentEvidence(options: SubagentEvidenceOptions): SubagentEvidence {
  const now = options.now ?? Date.now
  const artifacts = createArtifactStore({ appDataDir: options.appDataDir, now })
  const graphs = createDesignRunGraphStore({ appDataDir: options.appDataDir, now })
  const toolVersion = options.toolVersion ?? 'unknown'
  const executions = new Map<string, Promise<AiTurnResult>>()

  async function execute(input: RunTurnInput, next: AiService['runTurn']): Promise<AiTurnResult> {
    const agentId = input.agentId!
    const parentSessionId = input.parentSessionId!
    const role = input.evidenceRole
    if (!role || !(role in GRAPH_ROLE)) throw new Error('E_SUBAGENT_EVIDENCE_ROLE: 子任务证据角色无效')
    const graphId = `graph_${agentId}`
    if (await graphs.get(graphId)) throw new Error(`E_SUBAGENT_EVIDENCE_DUPLICATE: ${agentId} 已存在证据图`)

    const task = sanitizeText(input.evidenceTask ?? '', 4000)
    const inputRef = await artifacts.put({
      kind: 'mission',
      content: { evidenceRole: role, evidenceTask: task.text, redacted: task.redacted },
      sourceRevision: 0,
      producer: { agentId, tool: 'ai.runTurn', toolVersion },
      parents: [],
      evidence: 'assumption',
    })
    await graphs.create({
      id: graphId,
      sessionId: parentSessionId,
      nodes: [{
        id: agentId,
        kind: 'model',
        role: GRAPH_ROLE[role],
        dependsOn: [],
        inputRefs: [inputRef.id],
        baseRevision: 0,
        budget: { ...BUDGET },
      }],
    })
    await graphs.start(graphId, agentId)

    let result: AiTurnResult
    try {
      result = await next(input)
    } catch (error) {
      const reason = sanitizeText(rawError(error), 1000).text
      if (isCancellation(error)) await graphs.cancel(graphId, agentId, reason)
      else await graphs.fail(graphId, agentId, reason)
      throw error
    }

    const execution = executionOf(result)
    if (!result.ok) {
      const reason = failureText(result)
      if (resultIsCancellation(result)) await graphs.cancel(graphId, agentId, reason)
      else await graphs.fail(graphId, agentId, reason, execution)
      return result
    }

    try {
      const body = outputContent(result)
      const outputRef = await artifacts.put({
        kind: OUTPUT_KIND[role],
        content: body.content,
        sourceRevision: result.baseRevision ?? 0,
        producer: { agentId, tool: 'ai.runTurn', toolVersion },
        parents: [inputRef.id],
        evidence: 'assumption',
        execution,
      })
      await graphs.complete(graphId, agentId, [outputRef.id], execution)
      return result
    } catch (error) {
      await graphs.fail(graphId, agentId, sanitizeText(rawError(error), 1000).text, execution)
      throw error
    }
  }

  return {
    runTurn(input, next) {
      if (!input.agentId || !input.parentSessionId) return next(input)
      const existing = executions.get(input.agentId)
      if (existing) return existing
      const execution = execute(input, next)
      executions.set(input.agentId, execution)
      return execution
    },
    async snapshot(sessionId) {
      const selected = (await graphs.list(sessionId)).map(graphProjection).sort((a, b) => a.id.localeCompare(b.id))
      const ids = [...new Set(selected.flatMap(graph => graph.nodes.flatMap(node => [...node.inputRefs, ...node.outputRefs])))].sort()
      const refs = (await artifacts.list(ids)).map(artifactProjection).sort((a, b) => a.id.localeCompare(b.id))
      return { graphs: selected, artifacts: refs }
    },
  }
}
