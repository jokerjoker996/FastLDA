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

export interface AiPreviewLike {
  previewId: string
  baseRevision: number
  summary: string
  affectedIds: ComponentId[]
  commands: UiCommand[]
  diff?: PreviewSessionLike['diff']
}

export interface AiPort {
  isConfigured(): boolean
  configure?(input: { baseUrl: string; model: string; secret: string }): Promise<{ ok: true } | { ok: false; message: string; code?: string }>
  requestDesign(input: {
    prompt: string
    selection: ComponentId[]
    revision: number
  }): Promise<{ ok: true; preview: AiPreviewLike } | { ok: false; message: string; code?: string }>
}

export type FileDialogResult =
  | { ok: true; path?: string; canceled?: boolean; data?: unknown }
  | { ok: false; message: string; code?: string }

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
