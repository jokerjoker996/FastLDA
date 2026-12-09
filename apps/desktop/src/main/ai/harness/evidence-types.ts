/** F01 共享证据契约：仅含可序列化数据，不依赖 Electron、模型或工具实现。 */

import type { ModelCostEstimate } from '@fastlda/ai'

export type EvidenceCostEstimate = ModelCostEstimate

export type EvidenceGrade = 'measured' | 'computed' | 'literature' | 'assumption' | 'missing'
export type EvidenceEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
export type ArtifactKind = 'mission' | 'design' | 'geometry-report' | 'aero-result' | 'mass-energy' | 'constraint-report' | 'trade-study'

export interface EvidenceTokenUsage {
  promptTokens: number | null
  completionTokens: number | null
  cachedTokens: number | null
}

export interface EvidenceExecution {
  runnerId: string
  requestedModel: string | null
  actualModel: string | null
  reasoningEffort: EvidenceEffort
  modelCalls: number
  usage: EvidenceTokenUsage | null
  cost?: EvidenceCostEstimate
}

export interface ArtifactProducer {
  agentId: string
  tool: string
  toolVersion: string
}

export interface ArtifactRef {
  schema: 'fastlda.evidence-artifact/v1'
  id: string
  kind: ArtifactKind
  contentHash: string
  sourceRevision: number
  producer: ArtifactProducer
  parents: string[]
  evidence: EvidenceGrade
  execution?: EvidenceExecution
  createdAtMs: number
}

export interface ArtifactRecord {
  ref: ArtifactRef
  content: unknown
}

export interface PutArtifactInput {
  /** 缺省使用内容 hash；指定 ID 时也不允许同 ID 改写不同内容。 */
  id?: string
  kind: ArtifactKind
  content: unknown
  sourceRevision: number
  producer: ArtifactProducer
  parents?: string[]
  evidence: EvidenceGrade
  execution?: EvidenceExecution
}

export interface ArtifactStore {
  put(input: PutArtifactInput): Promise<ArtifactRef>
  get(id: string): Promise<ArtifactRecord | null>
  list(ids?: readonly string[]): Promise<ArtifactRef[]>
}

export type DesignTaskStatus = 'pending' | 'ready' | 'running' | 'waiting-approval' | 'completed' | 'failed' | 'stale' | 'cancelled'
export type DesignTaskKind = 'model' | 'tool' | 'gate' | 'approval'
export type DesignTaskRole = 'mission' | 'concept' | 'modeling' | 'solver' | 'verifier' | 'optimizer'

export interface DesignTaskBudget {
  maxModelCalls: number
  maxToolCalls: number
  maxDurationMs: number
}

/** 同一个逻辑节点（含所有 attempt）共享的自动修复上限。 */
export interface DesignTaskAutoRepairPolicy {
  enabled: boolean
  maxAttemptsPerNode: number
  maxRepeatedDiagnostics: number
  maxNoProgress: number
  /** 用户追加的保持项；宿主始终再附加非目标修改与已通过验收保护。 */
  preserve: string[]
}

/** 自动修复上下文随 attempt 持久化，恢复后仍可诊断无进展。 */
export interface DesignTaskRepairContext {
  failedNodeId: string
  diagnostic: string
  revision: number
  preserve: string[]
}

export interface DesignTaskExpectation {
  path: string
  operator: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains'
  value: unknown
}

export type DesignTaskInvocation =
  | {
    type: 'model'
    prompt: string
    enabledTools?: string[]
    includeDesign?: boolean
    providerId?: string
    reasoningEffort?: EvidenceEffort
    /** 仅由执行器在失败节点之后生成，不允许模型自行声明验收通过。 */
    repairContext?: DesignTaskRepairContext
  }
  | {
    type: 'tool' | 'gate'
    toolName: string
    args: Record<string, unknown>
    expect?: DesignTaskExpectation[]
    /** geometry.measure gate 专用：每个部件必须为闭合、非退化且可求体积的真实几何。 */
    requireSolid?: boolean
  }
  | { type: 'approval'; summary: string }

export interface DesignTaskNode {
  id: string
  kind: DesignTaskKind
  role: DesignTaskRole
  dependsOn: string[]
  inputRefs: string[]
  outputRefs: string[]
  baseRevision: number
  idempotencyKey: string
  budget: DesignTaskBudget
  /** 旧证据图可以没有该字段；长程执行器需要它才能安全恢复执行。 */
  task?: DesignTaskInvocation
  status: DesignTaskStatus
  execution?: EvidenceExecution
  error: string | null
  attempt: number
  createdAtMs: number
  updatedAtMs: number
}

export interface DesignTaskNodeInput {
  id: string
  kind: DesignTaskKind
  role: DesignTaskRole
  dependsOn?: string[]
  inputRefs?: string[]
  baseRevision: number
  /** 缺省由 graphVersion + nodeId + canonicalInputHash 计算。 */
  idempotencyKey?: string
  budget: DesignTaskBudget
  task?: DesignTaskInvocation
}

export interface DesignTaskUsage {
  modelCalls: number
  toolCalls: number
  elapsedMs: number
}

export interface DesignRunGraph {
  schema: 'fastlda.design-run-graph/v1'
  graphVersion: '1'
  id: string
  sessionId: string
  revision: number
  nodes: DesignTaskNode[]
  /** 新长程图有总预算与累计用量；旧证据图读取时使用零用量。 */
  budget?: DesignTaskBudget
  usage?: DesignTaskUsage
  autoRepair?: DesignTaskAutoRepairPolicy
  createdAtMs: number
  updatedAtMs: number
}

export interface DesignRunGraphStore {
  create(input: { id?: string; sessionId: string; budget?: DesignTaskBudget; autoRepair?: DesignTaskAutoRepairPolicy; nodes: DesignTaskNodeInput[] }): Promise<DesignRunGraph>
  get(id: string): Promise<DesignRunGraph | null>
  list(sessionId: string): Promise<DesignRunGraph[]>
  start(graphId: string, nodeId: string): Promise<DesignTaskNode>
  complete(graphId: string, nodeId: string, outputRefs: readonly string[], execution?: EvidenceExecution): Promise<DesignTaskNode>
  fail(graphId: string, nodeId: string, error: unknown, execution?: EvidenceExecution): Promise<DesignTaskNode>
  cancel(graphId: string, nodeId: string, reason?: string): Promise<DesignTaskNode>
  /** 只恢复记录，不执行副作用；旧 running/waiting-approval 转 pending，需显式 start。 */
  recover(graphId: string): Promise<DesignRunGraph>
  /** 目标与传递依赖后代标 stale；无关节点不变。 */
  invalidate(graphId: string, nodeId: string): Promise<DesignRunGraph>
  /** 创建新的 attempt，旧 attempt 及其后代标 stale；不自动执行新节点。 */
  revise(graphId: string, nodeId: string, inputRefs: readonly string[], task?: DesignTaskInvocation): Promise<DesignTaskNode>
  /** 在实际消耗前记录预算，重启后不能把已用额度重置为零。 */
  recordUsage(graphId: string, delta: Partial<DesignTaskUsage>): Promise<DesignTaskUsage>
}
