/**
 * 界面侧端口与视图模型（**结构类型**，不 import 任何其它 @fastlda 包）。
 *
 * 设计理由（为什么界面不直接 import `@fastlda/contracts`）：
 * 1. 7 个领域并行开发时，界面是唯一同时消费「文档 / 命令 / 几何参数 / 检查结果 / AI 预览 / 文件桥」的下游。
 *    若逐字段 import 别人的类型，任何一个包尚未落地都会让界面整体不可类型检查。
 * 2. `apps/desktop/src/renderer/src/bridge/*` 是**唯一**把 `@fastlda/contracts` / `@fastlda/core`
 *    接到这些端口上的地方；结构类型赋值由 tsc 兜住，字段名真的不一致时只在一个文件里失败。
 * 3. 视图模型（`TreeItem` / `ParamDescriptor`）按 `03-界面交互.md` §5.5／§5.6 本来就要派生一遍，
 *    不是第二份真相：值每次都从文档读，界面不缓存。
 *
 * 依赖方向：`packages/ui` 只依赖 react（peer）。禁止在此文件引入 three / electron / node 模块。
 */

// ───────────────────────────── 基础标量（对齐 01 §5.3） ─────────────────────────────

/** 内部单位恒为 mm。元组而不是对象：与文档 schema 一致，避免转换层。 */
export type Vec3 = [number, number, number]

export type ParamValue = number | string | boolean | number[] | Record<string, unknown>

export type ComponentId = string
export type RelationId = string
export type LinkId = string

/** 参数来源三态（01 §5.3 `ParamSource`）：面板必须区分显示。 */
export type ParamSource =
  | { kind: 'default' }
  | { kind: 'manual' }
  | { kind: 'link'; linkId: LinkId }
  | { kind: 'rule'; relationId: RelationId }

export interface FrameLike {
  position: Vec3
  rotationDeg: Vec3
  scale?: Vec3
}

export interface MountLike {
  parentAnchor?: string
  ownAnchor?: string
  mode?: 'free' | 'anchored'
  toleranceMm?: number
  unbound?: boolean
}

export interface MeshDataLike {
  positions: number[]
  indices: number[]
  normals?: number[]
}

export interface ComponentLike {
  id: ComponentId
  /** 部件族：asm/body/arm/wing/rot/prop/duct/motor/power/gear/load/tilt/misc */
  type: string
  /** 仅 wing 使用：main_wing/h_tail/v_tail/canard/winglet/strut */
  role?: string
  name: string
  parentId: ComponentId | null
  order: number
  frame: FrameLike
  params: Record<string, ParamValue>
  paramSources?: Record<string, ParamSource>
  assetId?: string
  geometry?: { templateId: string; generatorVersion: string }
  /** 布尔或导入生成的持久网格。 */
  mesh?: MeshDataLike
  mirrorPlane?: 'xy' | 'xz' | 'yz'
  mount?: MountLike
  tags?: string[]
  notes?: string
}

export interface RelationRuleLike {
  [key: string]: unknown
}

export interface RelationLike {
  id: RelationId
  kind: string
  memberIds: ComponentId[]
  rule: RelationRuleLike
  linkPolicy?: 'instance' | 'independent'
}

export interface LinkLike {
  id: LinkId
  from:
    | { scope: 'global'; key: string }
    | { scope: 'component'; componentId: ComponentId; param: string }
  to: { componentId: ComponentId; param: string }
  expr?: string
  enabled?: boolean
}

export interface AssetLike {
  id: string
  modelUri?: string
  license?: { name?: string; url?: string; attribution?: string }
}

export interface AirfoilLike {
  id: string
  name: string
  contentHash?: string
  upperPts: [number, number][]
  lowerPts: [number, number][]
}

/** 设计文档只读视图：界面**永不写**这个对象（写只能经 CommandBus）。 */
export interface DocumentLike {
  schema: string
  revision: number
  documentId: string
  meta: { name: string; createdAtMs?: number; appVersion?: string; description?: string }
  components: Record<ComponentId, ComponentLike>
  rootOrder?: ComponentId[]
  relations?: Record<RelationId, RelationLike>
  links?: Record<LinkId, LinkLike>
  globals?: Record<string, number | string | boolean>
  assets?: Record<string, AssetLike>
  airfoils?: Record<string, AirfoilLike>
}

// ───────────────────────────── 命令与事务端口（对齐 01 §5.5） ─────────────────────────────

export type CommandSource = 'user' | 'ai' | 'import' | 'system'

/**
 * 界面只负责「类型 + 载荷」两件事。
 * `schema` / `baseRevision` / `id` / `transactionId` / `createdAtMs` 由命令层补齐
 * （01 §5.9 第 2 行：界面不得自造 id 与版本号，否则守卫会误判）。
 */
export interface UiCommand {
  type: string
  payload: Record<string, unknown>
}

export interface RefLike {
  componentId?: ComponentId
  param?: string
  linkId?: LinkId
  relationId?: RelationId
}

export interface WarningLike {
  code: string
  message: string
  refs?: RefLike
}

export interface ErrorLike {
  code: string
  message: string
  refs?: RefLike
  conflict?: {
    expectedRevision: number
    currentRevision: number
    previewId?: string
    changedComponentIds?: ComponentId[]
  }
}

export interface CommandResultLike {
  ok: boolean
  revision: number
  transactionId?: string
  affectedIds?: ComponentId[]
  warnings?: WarningLike[]
  error?: ErrorLike
}

export interface HistoryEntryLike {
  transactionId: string
  label: string
  source: CommandSource
  revisionBefore: number
  revisionAfter: number
  affectedIds?: ComponentId[]
  selectionBefore?: ComponentId[]
  selectionAfter?: ComponentId[]
}

export interface CommitOptionsLike {
  source: CommandSource
  label?: string
  baseRevision?: number
  /** 数值输入去抖后的合并在内核兜底（01 §5.5.1）；拖动**不传**。 */
  mergeKey?: string
}

/** `DragHandle.update` 的返回值：界面必须拿到**候选文档**才能做到「视口与面板同源」。 */
export interface DragUpdateResult {
  ok: boolean
  /** shadow document 上执行同一批命令后的候选文档（01 决策 D13）。 */
  candidate: DocumentLike
  revision: number
  affectedIds?: ComponentId[]
  warnings?: WarningLike[]
  error?: ErrorLike
}

export interface DragHandlePort {
  update(commands: UiCommand[]): DragUpdateResult
  commitOnce(): CommandResultLike
  cancel(): void
}

export interface PreviewSessionLike {
  id: string
  baseRevision: number
  affectedIds?: ComponentId[]
  warnings?: WarningLike[]
  diff?: { componentId: ComponentId; path: (string | number)[]; before: unknown; after: unknown }[]
  /** 核心命令层生成的隔离文档，用于真实视口预览。 */
  shadowDocument?: DocumentLike
}

export interface CommandBusPort {
  commit(commands: UiCommand[], opts: CommitOptionsLike): CommandResultLike
  beginDrag(label: string): DragHandlePort
  undo(): HistoryEntryLike | null
  redo(): HistoryEntryLike | null
  canUndo?(): boolean
  canRedo?(): boolean
  /** AI 预览通道（与拖动 shadow 是两条通道，不得合并，见 03 §5.3）。 */
  preview?(commands: UiCommand[], opts: CommitOptionsLike): PreviewSessionLike | CommandResultLike
  applyPreview?(previewId: string, expectedRevision: number): CommandResultLike
  rejectPreview?(previewId: string): void
}

export interface DocumentPort {
  getDocument(): DocumentLike
  /** 文档被提交后触发（撤销/重做/提交都会触发）。返回取消订阅函数。 */
  subscribe(listener: (doc: DocumentLike) => void): () => void
}

// ───────────────────────────── 检查结果端口（对齐 05 §5.2） ─────────────────────────────

export type Severity = 'error' | 'warning' | 'info'
export type EvidenceLevel = 'geometric-verified' | 'geometric-approximate' | 'degraded' | 'skipped'

export interface CheckIssueLike {
  ruleId: string
  severity: Severity
  targetIds: ComponentId[]
  paramKey: string | null
  /** 完整式 `help/<域>/<项>`；界面不硬编码 anchor（03 §5.12）。 */
  helpAnchor: string
  message: string
  measured: { name: string; value: number; unit?: string } | null
  evidenceLevel: EvidenceLevel
}

export interface CheckReportLike {
  revision: number
  issues: CheckIssueLike[]
  ranAtMs?: number
}

export interface CheckPort {
  run(document: DocumentLike): CheckReportLike
  /** 帮助目录的唯一事实来源（05 的 checker.registry）；界面只遍历，不硬编码。 */
  registry?(): { ruleId: string; helpAnchor: string; defaultSeverity?: Severity }[]
}

// ───────────────────────────── 参数目录端口（对齐 02 / 07） ─────────────────────────────

export type ParamMode = 'uniform_scale' | 'regenerate' | 'enum' | 'bool' | 'vector' | 'text'

export interface ParamSpecLike {
  key: string
  label: string
  unit?: 'mm' | 'deg' | 'ea' | 'mm²' | '%' | ''
  min?: number
  max?: number
  step?: number
  precision?: number
  mode: ParamMode
  group?: string
  advanced?: boolean
  options?: { value: string; label: string }[]
}

export interface ParamCatalogPort {
  /** 返回该部件（类型 + role）的参数表；缺项由界面通用兜底。 */
  specsFor(component: ComponentLike): ParamSpecLike[]
}

// ───────────────────────────── AI / 桌面桥端口 ─────────────────────────────

export interface AiCandidateIssue {
  code: string
  severity: 'error' | 'warning'
  path: string
  message: string
  repairHint?: string
  refs?: Record<string, unknown>
}

/** 生成式设计候选的可见证据；不是“模型说成功”的自我声明。 */
export interface AiCandidateReport {
  sourceFormat: 'design-tree' | 'design-tree-gen'
  sourceHash: string
  schemaHash: string | null
  contentHash?: string
  componentCount: number
  defaultsApplied: { path: string; value: unknown }[]
  templateVersions: Record<string, string>
  validation: {
    structureStatus: 'pass' | 'failed'
    geometryStatus: 'pass' | 'failed' | 'cancelled' | 'skipped'
    requirementsStatus: 'pass' | 'failed' | 'skipped'
  } | null
  issues: AiCandidateIssue[]
  checks: { check: string; status: 'pass' | 'failed' | 'skipped'; path: string; message: string }[]
}

export interface AiPreviewLike {
  previewId: string
  baseRevision: number
  summary: string
  affectedIds: ComponentId[]
  commands: UiCommand[]
  diff?: PreviewSessionLike['diff']
  /** 完整设计候选永不自动提交，即使当前处于自动模式。 */
  candidate?: true
  candidateReport?: AiCandidateReport
  candidateDocument?: DocumentLike
}

export type CopilotMode = 'plan' | 'approval' | 'auto' | 'develop'
export type CopilotEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null

export interface CopilotAttachment {
  id: string
  name: string
  kind: string
  bytes: number
  sha256: string
  status: 'ready' | 'warning' | 'error'
  title: string
  summary: string
  metrics: { label: string; value: string }[]
  warnings: string[]
  commands?: UiCommand[]
  actionLabel?: string
  previewPoints?: [number, number][]
  context: string
}

export interface AiActivity {
  id: string
  type: string
  toolName?: string
  status: 'running' | 'ok' | 'error' | 'cancelled' | 'rejected'
  summary: string
  detail?: string
  timestampMs: number
  aiRunId?: string
  /** 主进程签发的唯一模型调用 ID，用于会话活动与持久账本去重。 */
  callId?: string
  requestedModel?: string
  actualModel?: string | null
  reasoningEffort?: CopilotEffort
  usage?: { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null }
  cost?: AiCostEstimate
}

export interface AiAgentState {
  id: string
  role: 'modeling' | 'solver' | 'analysis'
  task: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  result: string
  error: string | null
  baseRevision?: number
  commands?: UiCommand[]
  messages?: string[]
}

export interface AiCostEstimate {
  status: 'estimated' | 'partial' | 'unavailable'
  currency: 'CNY'
  model: string | null
  modelBasis: 'actual' | 'requested'
  pricingSource: string
  pricingUrl: string
  totalCny: number | null
  uncachedInputCny: number | null
  cachedInputCny: number | null
  outputCny: number | null
  reason: string | null
}

export interface AiEvidenceExecution {
  runnerId: string
  requestedModel: string | null
  actualModel: string | null
  reasoningEffort: CopilotEffort
  modelCalls: number
  usage: { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null } | null
  cost?: AiCostEstimate
}

export interface AiUsageHistoryEntry {
  id: string
  sessionId: string
  source: 'conversation' | 'subagent' | 'consult'
  timestampMs: number
  execution: AiEvidenceExecution
}
export interface AiUsageHistoryQuery {
  fromMs?: number
  toMs?: number
  sessionId?: string
}
export interface AiUsageHistory {
  entries: AiUsageHistoryEntry[]
  coverage: {
    source: 'persistent-ledger-and-saved-sessions'
    firstRecordedAtMs: number | null
    lastRecordedAtMs: number | null
    recordCount: number
    ledgerRecordCount: number
    sessionCount: number
    savedSessionsScanned: number
    legacyActivityLimitSessions: number
    corruptedRecords: number
    corruptedSessions: number
  }
}

export interface AiArtifactSummary {
  id: string
  kind: string
  contentHash: string
  sourceRevision: number
  evidence: 'measured' | 'computed' | 'literature' | 'assumption' | 'missing'
  parents: string[]
  producer: { agentId: string; tool: string; toolVersion: string }
  execution?: AiEvidenceExecution
}

export interface AiEvidenceNode {
  id: string
  role: 'mission' | 'concept' | 'modeling' | 'solver' | 'verifier' | 'optimizer'
  status: 'pending' | 'ready' | 'running' | 'waiting-approval' | 'completed' | 'failed' | 'stale' | 'cancelled'
  attempt: number
  idempotencyKey: string
  createdAtMs: number
  inputRefs: string[]
  outputRefs: string[]
  error: string | null
  execution?: AiEvidenceExecution
}

export interface AiEvidenceGraph {
  id: string
  sessionId: string
  revision: number
  nodes: AiEvidenceNode[]
}

export interface AiEvidenceSnapshot {
  graphs: AiEvidenceGraph[]
  artifacts: AiArtifactSummary[]
}

export interface AiMemoryRecord {
  schema: 'fastlda.agent-memory/v1'
  id: string
  kind: 'preference' | 'fact' | 'instruction' | 'episode'
  text: string
  tags: string[]
  origin: 'user' | 'model' | 'summary'
  verification: 'user-confirmed' | 'tool-verified' | 'unverified'
  status: 'active' | 'archived'
  importance: number
  confidence: number
  pinned: boolean
  source: { sessionId: string; runId?: string }
  contentHash: string
  supersedes: string[]
  redacted: boolean
  createdAtMs: number
  updatedAtMs: number
  lastUsedAtMs: number
  useCount: number
  expiresAtMs: number | null
}

export interface AiMemorySettings {
  enabled: boolean
  includeEpisodes: boolean
  maxContextRecords: number
  maxContextChars: number
}

export interface AiApprovalRequest {
  approvalId: string
  aiRunId: string
  toolName: string
  summary: string
  args: Record<string, unknown>
}

export interface AiRunEvent {
  type: string
  aiRunId: string
  sessionId?: string
  agentId?: string
  timestampMs: number
  toolName?: string
  callId?: string
  status?: AiActivity['status']
  message?: string
  summary?: string
  args?: Record<string, unknown>
  result?: unknown
  error?: { code: string; message: string; hint?: string }
  approvalId?: string
  latencyMs?: number
  requestedModel?: string
  actualModel?: string | null
  reasoningEffort?: CopilotEffort
  usage?: { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null }
  cost?: AiCostEstimate
  /** 主进程长程执行器签发；普通界面输入不得自行指定。 */
  taskGraphId?: string
}

export interface AiCapabilities {
  workspaceRoot: string
  tools: { name: string; description: string; permission: string; enabled: boolean }[]
  skills: { id: string; name: string; description: string; enabled: boolean; scope: string; path: string; error?: string }[]
  plugins: { id: string; name: string; version: string; description: string; enabled: boolean; path: string; tools: string[]; error?: string }[]
  disabledTools: string[]
}

export interface AiConsultRecord {
  schema: 'fastlda.conversation-consult/v1'
  id: string
  fromSessionId: string
  toSessionId: string
  query: string
  status: 'pending' | 'running' | 'answered' | 'failed' | 'cancelled'
  response: string | null
  error: string | null
  depth: number
  createdAtMs: number
  updatedAtMs: number
  execution?: AiEvidenceExecution
}

export interface AiSessionSummary {
  id: string
  title: string
  updatedAtMs: number
  messageCount: number
  pinned?: boolean
  project?: string
  task?: string
}
export interface AiSessionData {
  id: string
  title?: string
  mode: CopilotMode
  reasoningEffort: CopilotEffort
  messages: { id: string; role: 'user' | 'assistant'; text: string }[]
  activities: AiActivity[]
  attachments: CopilotAttachment[]
}
export interface AiCheckpointSummary {
  id: string
  runId: string
  path: string
  operation: string
  createdAtMs: number
  additions: number
  deletions: number
  beforeBytes: number
  afterBytes: number
}
export interface AiCheckpointDetail extends AiCheckpointSummary { diff: string; before: string | null; after: string | null }
export interface AiPlanCard {
  id: string
  sessionId: string
  title: string
  steps: string[]
  assumptions: string[]
  baseRevision: number
  status: 'pending' | 'approved' | 'rejected'
}
export interface AiTerminalSession { id: string; title: string; cwd: string; pid: number | null; status: 'running' | 'closed' | 'error'; createdAtMs: number; droppedChars: number }
export interface AiTerminalOutput { id: string; status: string; offset: number; output: string; nextOffset: number; droppedChars: number }
export interface McpServerState {
  config: { id: string; name: string; transport: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; enabled: boolean }
  connected: boolean
  protocolVersion: string | null
  tools: number
  error: string | null
}

export interface CopilotAttachmentInput { name: string; bytes: Uint8Array }

export interface AiPort {
  isConfigured(): boolean
  configure?(input: { baseUrl: string; model: string; secret: string }): Promise<{ ok: true } | { ok: false; message: string; code?: string }>
  requestDesign(input: {
    prompt: string
    selection: ComponentId[]
    revision: number
    webSearch?: boolean
    searchQuery?: string
    includeDesign?: boolean
    mode?: CopilotMode
    reasoningEffort?: CopilotEffort
    sessionId?: string
    enabledTools?: string[]
    history?: { role: 'user' | 'assistant'; content: string }[]
    attachmentContext?: string
  }): Promise<{ ok: true; preview?: AiPreviewLike; answer?: string; candidateText?: string; aiRunId?: string; plan?: AiPlanCard } | { ok: false; message: string; code?: string; hint?: string }>
  getCapabilities?(): Promise<{ ok: true; capabilities: AiCapabilities } | { ok: false; message: string; code?: string }>
  testConnection?(): Promise<{ ok: boolean; message: string; latencyMs?: number; code?: string }>
  subscribe?(listener: (event: AiRunEvent) => void): () => void
  respondNative?(callId: string, result: unknown): Promise<boolean>
  resolveApproval?(approvalId: string, approved: boolean): Promise<boolean>
  cancel?(aiRunId: string): Promise<boolean>
  setWorkspace?(): Promise<{ ok: true; capabilities: AiCapabilities; canceled?: boolean } | { ok: false; message: string }>
  setExtension?(kind: 'skill' | 'plugin' | 'tool', id: string, enabled: boolean): Promise<{ ok: true; capabilities: AiCapabilities } | { ok: false; message: string }>
  installSkill?(): Promise<{ ok: true; capabilities: AiCapabilities; canceled?: boolean } | { ok: false; message: string }>
  installPlugin?(): Promise<{ ok: true; capabilities: AiCapabilities; canceled?: boolean } | { ok: false; message: string }>
  importAttachments?(files?: CopilotAttachmentInput[], document?: DocumentLike): Promise<{ ok: true; attachments: CopilotAttachment[] } | { ok: false; message: string; code?: string }>
  saveSession?(session: AiSessionData): Promise<boolean>
  /** 主进程持久账本与全部已保存会话的去重历史；响应不包含提示、消息或设计参数。 */
  getUsageHistory?(query?: AiUsageHistoryQuery): Promise<AiUsageHistory>
  listSessions?(): Promise<AiSessionSummary[]>
  loadSession?(id?: string): Promise<AiSessionData | null>
  renameSession?(id: string, title: string): Promise<boolean>
  deleteSession?(id: string): Promise<boolean>
  setSessionPinned?(id: string, pinned: boolean): Promise<boolean>
  duplicateSession?(id: string): Promise<AiSessionSummary | null>
  consultSession?(input: { fromSessionId: string; toSessionId: string; query: string; consultId?: string }): Promise<{ ok: true; consultation: AiConsultRecord } | { ok: false; message: string; code?: string }>
  listConsultations?(sessionId: string): Promise<AiConsultRecord[]>
  respondConsultation?(id: string): Promise<AiConsultRecord | null>
  cancelConsultation?(id: string): Promise<AiConsultRecord | null>
  listCheckpoints?(runId?: string): Promise<AiCheckpointSummary[]>
  getCheckpoint?(id: string): Promise<AiCheckpointDetail | null>
  restoreCheckpoint?(input: { id?: string; runId?: string }, sessionId: string): Promise<{ ok: boolean; message?: string }>
  listMcpServers?(): Promise<McpServerState[]>
  addMcpServer?(server: McpServerState['config']): Promise<{ ok: boolean; servers: McpServerState[]; message?: string }>
  connectMcp?(id: string): Promise<{ ok: boolean; servers: McpServerState[]; message?: string }>
  removeMcp?(id: string): Promise<McpServerState[]>
  setMcpEnabled?(id: string, enabled: boolean): Promise<McpServerState[]>
  updatePlan?(id: string, status: 'approved' | 'rejected'): Promise<AiPlanCard | null>
  listTerminals?(): Promise<AiTerminalSession[]>
  openTerminal?(title?: string): Promise<AiTerminalSession | null>
  readTerminal?(id: string, offset?: number): Promise<AiTerminalOutput | null>
  writeTerminal?(id: string, data: string): Promise<boolean>
  closeTerminal?(id: string): Promise<boolean>
  listAgents?(sessionId: string): Promise<AiAgentState[]>
  launchAgent?(role: AiAgentState['role'], task: string, sessionId: string, mode: CopilotMode): Promise<AiAgentState | null>
  postAgent?(to: string, body: string, sessionId: string): Promise<boolean>
  cancelAgent?(id: string): Promise<boolean>
  getAgentEvidence?(sessionId: string): Promise<AiEvidenceSnapshot>
  listMemory?(includeArchived?: boolean): Promise<AiMemoryRecord[]>
  searchMemory?(query: string): Promise<AiMemoryRecord[]>
  rememberMemory?(input: { kind: AiMemoryRecord['kind']; text: string; tags?: string[]; sessionId: string; importance?: number; pinned?: boolean }): Promise<AiMemoryRecord | null>
  updateMemory?(id: string, patch: { text?: string; tags?: string[] }): Promise<AiMemoryRecord | null>
  setMemoryPinned?(id: string, pinned: boolean): Promise<AiMemoryRecord | null>
  setMemoryArchived?(id: string, archived: boolean): Promise<AiMemoryRecord | null>
  deleteMemory?(id: string): Promise<boolean>
  getMemorySettings?(): Promise<AiMemorySettings>
  updateMemorySettings?(patch: Partial<AiMemorySettings>): Promise<AiMemorySettings>
  memoryStats?(): Promise<{ active: number; archived: number; corrupted: number }>
}

export type FileDialogResult =
  | { ok: true; path?: string; canceled?: boolean; data?: unknown }
  | { ok: false; message: string; code?: string }

export type DesignDataFormat = 'document-json' | 'tree-json' | 'components-csv' | 'airfoil-polars-json'

export interface DesktopPort {
  /** 保存/加载/导出都**只经 IPC**：渲染进程永不直接碰 fs（06 R-E / R-F）。 */
  saveProject(document: DocumentLike, session: unknown, path?: string): Promise<FileDialogResult>
  openProject(): Promise<FileDialogResult & { document?: DocumentLike; session?: unknown }>
  /**
   * 导出 GLB。`hiddenIds` 只在 `includeHidden:false`（"仅导出可见部件"）时参与过滤——
   * 隐藏是视图状态、不改变几何，所以默认 `includeHidden:true` 时它不起作用（05 §5.2 / A-10）。
   */
  exportGlb(request: { document: DocumentLike; includeHidden: boolean; hiddenIds?: readonly ComponentId[] }): Promise<FileDialogResult>
  /** 整个设计导出为单个二进制 STL。 */
  exportStl?(request: { document: DocumentLike; includeHidden: boolean; hiddenIds?: readonly ComponentId[] }): Promise<FileDialogResult>
  /** 本地实验：精确参数化部件与网格转换部件混合导出 STEP。 */
  exportStep?(request: { document: DocumentLike }): Promise<FileDialogResult>
  /** 导出完整设计、嵌套设计树或部件参数表。 */
  exportDesignData?(request: {
    document: DocumentLike
    format: DesignDataFormat
    airfoilPolars?: Record<string, AeroAirfoilPolarData>
  }): Promise<FileDialogResult>
  appInfo?(): { version: string; electron?: string }
}

export interface TemplateSpecLike {
  id: string
  label: string
  /** 一句话说明只出现在帮助与空状态里（S-2 / S-5）。 */
  hint?: string
  layoutKind: 'multirotor' | 'fixedwing' | 'compound'
}

export interface TemplatePort {
  list(): TemplateSpecLike[]
  /** 生成整机模板命令（`doc.init_from_template`），由界面按一次事务提交。 */
  initCommand(templateId: string): { type: string; payload: Record<string, unknown> }
}

export interface BooleanGeometryPort {
  evaluate(document: DocumentLike, componentIds: readonly ComponentId[], operation: 'union' | 'subtract'): Promise<{
    mesh: MeshDataLike
    sourceIds: ComponentId[]
  }>
}

export interface FuseFilletInput {
  sourceA: ComponentId
  sourceB: ComponentId
  radius?: number | { start: number; end: number }
  edgePolicy?: 'junction' | 'all_supported'
  sourcePolicy?: 'consume' | 'preserve'
  name?: string
}

export type FairingRebuildStatus = 'ready' | 'stale' | 'rebuilding' | 'rebuild_failed' | 'missing_source' | 'invalid'

export interface FairingRebuildResult {
  componentId: ComponentId
  status: FairingRebuildStatus
  message: string | null
  sourceHash?: string
}

/** 由桌面几何桥注入；UI 不直接加载 OCCT 或引用 apps。 */
export interface FairingGeometryPort {
  templateId: string
  generatorVersion: string
  evaluate(document: DocumentLike, input: FuseFilletInput): Promise<{
    intent: string
    commands: { type: string; payload: Record<string, unknown> }[]
    evidence: { sourceHash: string; [key: string]: unknown }
  }>
  inspectRebuild?(document: DocumentLike, derivedId: ComponentId): FairingRebuildResult
  rebuild?(document: DocumentLike, derivedId: ComponentId): ReturnType<FairingGeometryPort['evaluate']>
}

/** 界面拿到的全部外部能力；缺项即降级（无 AI 配置也要能完整设计）。 */
export interface EditorPorts {
  bus: CommandBusPort
  document: DocumentPort
  checks?: CheckPort
  paramCatalog?: ParamCatalogPort
  templates?: TemplatePort
  ai?: AiPort
  desktop?: DesktopPort
  booleanGeometry?: BooleanGeometryPort
  fairingGeometry?: FairingGeometryPort
  aero?: AeroPort
  aeroWorkspace?: AeroWorkspacePort
  now?: () => number
}

// ───────────────────────────── 视图模型（03 §5.5 / §5.6） ─────────────────────────────

export type TreeBadge = 'linked' | 'instance' | 'rule' | 'unbound' | 'ai-preview'

export interface TreeItem {
  id: ComponentId
  label: string
  type: string
  role?: string
  parentId: ComponentId | null
  depth: number
  children: TreeItem[]
  hidden: boolean
  badges: TreeBadge[]
  /** 该节点下（含自身）的部件数，供树右侧显示；0 表示叶子。 */
  descendantCount: number
}

export interface ParamField {
  key: string
  label: string
  unit?: string
  mode: ParamMode
  value: ParamValue
  raw: ParamValue
  min?: number
  max?: number
  step: number
  precision: number
  group: string
  advanced: boolean
  source: 'manual' | 'link' | 'rule' | 'default'
  sourceLabel: string
  sourceRef?: { linkId?: string; relationId?: string; componentId?: string; param?: string }
  editable: boolean
  options?: { value: string; label: string }[]
  /** 校验失败时由命令结果写回，供右栏在字段下方显示（S-7）。 */
  invalid?: { message: string; helpAnchor?: string }
}

export interface ParamSection {
  title: string
  advanced: boolean
  fields: ParamField[]
}

export interface SelectionSummary {
  count: number
  primary?: ComponentLike
  centroid: Vec3
}


// ───────────────────────────── 自研气动实验端口 ─────────────────────────────

export interface AeroAirfoilPolarData {
  airfoilId: string
  source: string
  series: {
    reynolds: number
    mach: number
    points: { alphaDeg: number; cl: number; cd: number; cm: number }[]
  }[]
}

export interface AeroRunOptions {
  freestream: Vec3
  angleOfAttackDeg?: number
  density?: number
  momentReference?: Vec3
  spanwisePanels?: number
  chordwisePanels?: number
  bodyAxialPanels?: number
  bodyRadialPanels?: number
  armAxialPanels?: number
  armRadialPanels?: number
  meshQuality?: 'low' | 'medium' | 'high'
  solverMode?: 'hybrid' | 'panel3d' | 'panel3d-lifting'
  rotorRpm?: Record<string, number>
  useAirfoilPolars?: boolean
  airfoilPolars?: Record<string, AeroAirfoilPolarData>
  polarReynolds?: number[]
  polarMach?: number[]
  polarNCrit?: number
  kinematicViscosity?: number
  speedOfSound?: number
  maxIterations?: number
  relaxation?: number
  tolerance?: number
}

export interface AeroBodyPanelData {
  vertices: [Vec3, Vec3, Vec3]
  centroid: Vec3
  normal: Vec3
  area: number
  componentId?: string
  strength: number
  cp: number
  velocity: Vec3
  force: Vec3
}

export interface AeroWingPanelData {
  boundRight: Vec3
  boundLeft: Vec3
  control: Vec3
  boundMidpoint: Vec3
  normal: Vec3
  area: number
  componentId?: string
  gamma: number
  sectionCl: number
  sectionCd?: number
  sectionCm?: number
  profileDrag?: number
  reynolds?: number
  mach?: number
  polarStatus?: 'ok' | 'outside-cl' | 'no-data'
  polarMessage?: string
  inducedVelocity: Vec3
  localVelocity: Vec3
  force: Vec3
}

export interface AeroFilamentData {
  boundRight: Vec3
  boundLeft: Vec3
  farRight: Vec3
  farLeft: Vec3
  gamma: number
  componentId?: string
}

export interface AeroWakeData {
  center: Vec3
  axis: Vec3
  radius: number
  farWakeRadius: number
  inducedVelocityAtDisk: number
  wakeDirection: Vec3
  componentId: string
  ductId?: string
}

export interface AeroRotorData {
  componentId: string
  name: string
  center: Vec3
  axis: Vec3
  radius: number
  ductId?: string
  tipClearance?: number
  result?: { thrust: number; torque: number; power: number }
}

export interface AeroDisplayMeshData {
  componentId: string
  componentName: string
  componentType: string
  /** 世界坐标 m。 */
  positions: number[]
  indices: number[]
  values: number[]
  scalar: 'cp' | 'sectionCl' | 'none'
}

export interface AeroResultData {
  summary: {
    referenceArea: number
    cl: number
    lift: number
    force: Vec3
    moment: Vec3
    profileDrag?: number
    profileMoment?: Vec3
    stalledPanels?: number
    polarMissingPanels?: number
    maxNormalResidual: number
    bodyCpMin: number
    bodyCpMax: number
  }
  conditions: {
    speed: number
    angleOfAttackDeg: number
    density: number
    freestream: Vec3
    solverMode: 'hybrid' | 'panel3d' | 'panel3d-lifting'
  }
  /** 本次实际使用的有效极曲线，供同文档同工况缓存复用。 */
  airfoilPolars?: Record<string, AeroAirfoilPolarData>
  wingPanels: AeroWingPanelData[]
  bodyPanels: AeroBodyPanelData[]
  filaments: AeroFilamentData[]
  rotorModels: AeroRotorData[]
  wakes: AeroWakeData[]
  displayMeshes: AeroDisplayMeshData[]
  fieldSamples: { position: Vec3; velocity: Vec3 }[]
  iterations: number
  converged: boolean
  residualHistory: number[]
  warnings: string[]
}

export interface AeroRunControl {
  signal?: AbortSignal
  onProgress?(stage: 'polars' | 'solve' | 'visualize'): void
}

export interface AeroPort {
  run(document: DocumentLike, options: AeroRunOptions, control?: AeroRunControl): Promise<AeroResultData>
}

export interface AeroWorkspaceSetup {
  speedMps: number
  angleOfAttackDeg: number
  temperatureC: number
  pressureKpa: number
  rpm: number
  spanwisePanels: number
  chordwisePanels: number
  meshQuality: 'low' | 'medium' | 'high'
  solverMode: 'hybrid' | 'panel3d' | 'panel3d-lifting'
  useAirfoilPolars: boolean
  polarNCrit: number
}

export interface AeroWorkspaceSnapshot {
  setup: AeroWorkspaceSetup
  busy: boolean
  stage: 'idle' | 'polars' | 'solve' | 'visualize'
  error: string | null
  result: AeroResultData | null
  resultRevision: number | null
  jobId: string | null
  loadedPolars: Record<string, AeroAirfoilPolarData> | null
  polarNotice: string | null
}

export interface AeroWorkspacePort {
  getSnapshot(): AeroWorkspaceSnapshot
  subscribe(listener: () => void): () => void
  setSetup(patch: Partial<AeroWorkspaceSetup>): AeroWorkspaceSetup
  setLoadedPolars(polars: Record<string, AeroAirfoilPolarData> | null, notice?: string | null): void
  run(document: DocumentLike): Promise<AeroResultData>
  cancel(): void
}
