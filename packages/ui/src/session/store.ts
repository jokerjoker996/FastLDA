/**
 * 界面会话状态（唯一的 UI store）。
 *
 * 边界（01 决策 D11 / 03 §5.1、§5.7）：
 * - **设计文档**由命令层持有；这里只持有一份只读引用（`document`）与拖动期间的
 *   **候选文档**（`candidate`，来自 `DragHandle.update` 的 shadow document）。
 *   视口与参数面板都读 `activeDoc()`，所以拖动中两处数值必然一致、释放瞬间不会跳数。
 * - 选择 / 隐藏 / 隔离 / 相机 / 面板开合 = 会话状态：不进设计文档、不进历史。
 *   选择**不落盘**；隐藏、相机、面板可存 `ui.json`。
 * - 历史只由命令层提供：这里只缓存 `canUndo/canRedo` 供按钮置灰，不做第二套历史。
 *
 * 实现方式：一个极小的不可变快照 store（`useSyncExternalStore` 直接用），
 * 不引入 zustand —— 少一个运行时依赖，也避免"UI 历史"与"命令历史"两套状态容器打架。
 */

import type {
  AiActivity,
  AiAgentState,
  AiApprovalRequest,
  AiCapabilities,
  AiCandidateReport,
  AiPreviewLike,
  AiRunEvent,
  AiCheckpointSummary,
  AiConsultRecord,
  AiEvidenceSnapshot,
  AiMemoryRecord,
  AiMemorySettings,
  AiPlanCard,
  AiSessionSummary,
  AiUsageHistory,
  AiUsageHistoryQuery,
  AeroAirfoilPolarData,
  AeroWorkspaceSetup,
  CheckReportLike,
  CopilotAttachment,
  CopilotAttachmentInput,
  CopilotEffort,
  CopilotMode,
  CommandBusPort,
  CommandResultLike,
  ComponentId,
  DocumentLike,
  DragHandlePort,
  EditorPorts,
  FairingRebuildResult,
  HistoryEntryLike,
  McpServerState,
  UiCommand,
} from '../ports'
import { DEFAULT_CAMERA, fitView as fitCamera, orbitBy, panBy, standardView, zoomBy, type OrbitCamera, type StandardView, type ViewportSize } from '../scene/camera'
import { buildScene, selectionBounds } from '../scene/sceneModel'
import { reduceAgentEvent } from './agent-state'
import { modelingActivityDetail, modelingOperationSummary } from './modeling-activity'
import { ParametricCandidateLedger } from './parametric-candidates'
import { createParametricWorkflowBus } from './parametric-workflow-bus'
import { previewFuseFilletWorkflow, type FuseFilletInput } from './fairing-workflow'
import { FairingRebuildScheduler } from './fairing-rebuild-scheduler'
import { finalizeParametricCandidate, inspectParametricCandidateWorkflow, previewParametricCandidate } from './parametric-workflow'
import type { AxisId, GizmoMode, GizmoSpace } from '../interaction/transform'
import { bottomFromResult, clampBottomLine, messageForError, summarizeChecks, type BottomMessage } from '../commands/messages'
import { ancestorIds } from '../tree/deriveTree'
import {
  compileDesignTreeGen,
  designTreeToDocument,
  LlmDesignParseError,
  parseLlmDesignText,
  sha256Digest,
  validateDesignCandidate,
  getModelingContext,
  measureGeometry,
  type FastLDADocument,
} from '@fastlda/io'

export interface ViewFlags {
  wireframe: boolean
  transparent: boolean
  showAnchors: boolean
  showGround: boolean
}

export interface PanelState {
  leftWidth: number
  rightWidth: number
  aiOpen: boolean
  agentWorkspaceOpen: boolean
  aeroOpen: boolean
  helpOpen: boolean
  helpAnchor: string | null
  leftTab: 'tree' | 'tag'
  checksOpen: boolean
  bottomHeight: number
}

export interface DragState {
  label: string
  mode: GizmoMode
  axis: AxisId
  hudText: string
}

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
}

export interface AiState {
  busy: boolean
  prompt: string
  preview: AiPreviewLike | null
  /** 最近一次生成树候选报告；失败也保留，供逐项修复。 */
  candidateReport: AiCandidateReport | null
  currentPlan: AiPlanCard | null
  message: string | null
  messages: AiChatMessage[]
  webSearchEnabled: boolean
  includeDesign: boolean
  includeHistory: boolean
  autoApply: boolean
  mode: CopilotMode
  reasoningEffort: CopilotEffort
  sessionId: string
  sessionTitle: string
  currentRunId: string | null
  streamingText: string | null
  activities: AiActivity[]
  pendingApproval: AiApprovalRequest | null
  capabilities: AiCapabilities | null
  attachments: CopilotAttachment[]
  sessions: AiSessionSummary[]
  usageHistory: AiUsageHistory | null
  consultations: AiConsultRecord[]
  consultBusy: boolean
  checkpoints: AiCheckpointSummary[]
  mcpServers: McpServerState[]
  agents: AiAgentState[]
  evidence: AiEvidenceSnapshot
  memories: AiMemoryRecord[]
  memorySettings: AiMemorySettings
}

export interface EditorSnapshot {
  /** 正式文档（唯一真相的只读引用）。 */
  document: DocumentLike
  /** 拖动期间的候选文档；null = 无手势。 */
  candidate: DocumentLike | null
  revision: number
  selection: ComponentId[]
  hoverId: ComponentId | null
  hiddenIds: ComponentId[]
  isolatedIds: ComponentId[]
  expandedIds: ComponentId[]
  camera: OrbitCamera
  /** 视口像素尺寸（`F` 适应视图与 mm/px 换算需要；只由 Viewport 写入）。 */
  viewport: { width: number; height: number }
  transformMode: GizmoMode
  transformSpace: GizmoSpace
  /** 单部件隔离编辑，或保留父子层级的整组变换。 */
  transformScope: 'component' | 'assembly'
  snapEnabled: boolean
  snapStepMm: number
  snapStepDeg: number
  view: ViewFlags
  panels: PanelState
  notice: BottomMessage | null
  drag: DragState | null
  checks: CheckReportLike | null
  ai: AiState
  canUndo: boolean
  canRedo: boolean
  dirty: boolean
  fileName: string | null
  /** 字段级错误：`componentId::param` → 提示（命令结果 refs 回写，S-7）。 */
  fieldErrors: Record<string, { message: string; helpAnchor?: string }>
  /** 刚被检查结果定位过的参数（右栏高亮 3 秒由组件处理）。 */
  focusedParam: { componentId: ComponentId; param: string } | null
  /** 派生融合的工作区状态；不写回源配方，也不冒充最新几何。 */
  fairingRebuilds: Record<ComponentId, FairingRebuildResult>
}

export interface EditorStoreOptions {
  ports: EditorPorts
  /** 初始会话（ui.json 恢复）；选择不在其中。 */
  initial?: {
    hiddenIds?: ComponentId[]
    isolatedIds?: ComponentId[]
    camera?: OrbitCamera
    panels?: Partial<PanelState>
    expandedIds?: ComponentId[]
  }
}

function defaultPanels(overrides?: Partial<PanelState>): PanelState {
  return {
    leftWidth: 260,
    rightWidth: 320,
    aiOpen: false,
    agentWorkspaceOpen: false,
    aeroOpen: false,
    helpOpen: false,
    helpAnchor: null,
    leftTab: 'tree',
    checksOpen: false,
    bottomHeight: 28,
    ...overrides,
  }
}

const fieldKey = (componentId: ComponentId, param: string): string => `${componentId}::${param}`

export class EditorStore {
  /** 外部能力（命令层、检查、AI、文件桥）。公开只读，供面板查询可用性（如是否配置 AI）。 */
  readonly ports: EditorPorts
  private snap: EditorSnapshot
  private readonly listeners = new Set<() => void>()
  private unsubscribeDoc: () => void
  private unsubscribeAi: (() => void) | null = null
  private dragHandle: DragHandlePort | null = null
  private aiMessageSequence = 0
  private aiActivitySequence = 0
  private aiPersistTimer: ReturnType<typeof setTimeout> | null = null
  private aiRestoreAttempted = false
  private parametricCandidates = new ParametricCandidateLedger()
  private readonly fairingRebuilds: FairingRebuildScheduler

  constructor(opts: EditorStoreOptions) {
    this.ports = opts.ports
    const doc = opts.ports.document.getDocument()
    const now = opts.ports.now ?? Date.now
    this.snap = {
      document: doc,
      candidate: null,
      revision: doc.revision,
      selection: [],
      hoverId: null,
      hiddenIds: [...(opts.initial?.hiddenIds ?? [])],
      isolatedIds: [...(opts.initial?.isolatedIds ?? [])],
      expandedIds: [...(opts.initial?.expandedIds ?? [])],
      camera: opts.initial?.camera ?? DEFAULT_CAMERA,
      viewport: { width: 900, height: 620 },
      transformMode: 'translate',
      transformSpace: 'world',
      transformScope: 'component',
      snapEnabled: true,
      snapStepMm: 1,
      snapStepDeg: 1,
      view: { wireframe: false, transparent: false, showAnchors: false, showGround: true },
      panels: defaultPanels(opts.initial?.panels),
      notice: null,
      drag: null,
      checks: null,
      ai: {
        busy: false, prompt: '', preview: null, candidateReport: null, currentPlan: null, message: null, messages: [],
        webSearchEnabled: true, includeDesign: true, includeHistory: true, autoApply: false,
        mode: 'approval', reasoningEffort: null, sessionId: `session_${now()}`, sessionTitle: '新会话',
        currentRunId: null, streamingText: null, activities: [], pendingApproval: null, capabilities: null, attachments: [], sessions: [], usageHistory: null, consultations: [], consultBusy: false, checkpoints: [], mcpServers: [], agents: [], evidence: { graphs: [], artifacts: [] }, memories: [], memorySettings: { enabled: true, includeEpisodes: true, maxContextRecords: 4, maxContextChars: 2500 },
      },
      canUndo: opts.ports.bus.canUndo?.() ?? false,
      canRedo: opts.ports.bus.canRedo?.() ?? false,
      dirty: false,
      fileName: null,
      fieldErrors: {},
      focusedParam: null,
      fairingRebuilds: {},
    }
    this.fairingRebuilds = new FairingRebuildScheduler(opts.ports, {
      document: () => this.ports.document.getDocument(),
      mode: () => this.snap.ai.mode,
      publish: fairingRebuilds => this.set({ fairingRebuilds }),
    })
    this.unsubscribeDoc = opts.ports.document.subscribe(() => this.onDocumentChanged())
    this.unsubscribeAi = opts.ports.ai?.subscribe?.(event => this.onAiEvent(event)) ?? null
    this.fairingRebuilds.onDocumentChanged()
  }

  dispose(): void {
    this.fairingRebuilds.dispose()
    this.unsubscribeDoc()
    this.unsubscribeAi?.()
    if (this.aiPersistTimer) clearTimeout(this.aiPersistTimer)
    this.listeners.clear()
  }

  // ───────────────────────────── 订阅 ─────────────────────────────

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): EditorSnapshot => this.snap

  private set(patch: Partial<EditorSnapshot>): void {
    this.snap = { ...this.snap, ...patch }
    for (const listener of this.listeners) listener()
  }

  /** 视口与面板同源：拖动手势优先，其次是已验证的隔离 AI 候选。 */
  activeDoc = (doc?: EditorSnapshot): DocumentLike => {
    const s = doc ?? this.snap
    return s.candidate ?? s.ai.preview?.candidateDocument ?? s.document
  }

  private onDocumentChanged(): void {
    const doc = this.ports.document.getDocument()
    // 提交后选择里可能包含已删除部件：清掉，避免"右栏显示幽灵参数"。
    const selection = this.snap.selection.filter((id) => Boolean(doc.components[id]))
    this.set({
      document: doc,
      revision: doc.revision,
      selection,
      canUndo: this.ports.bus.canUndo?.() ?? this.snap.canUndo,
      canRedo: this.ports.bus.canRedo?.() ?? this.snap.canRedo,
      fieldErrors: {},
    })
    this.fairingRebuilds.onDocumentChanged()
  }

  /** 手动重建或 AI 的显式调用；自动模式走后台调度，不创建审批请求。 */
  async rebuildFuseFillet(componentId: ComponentId): Promise<boolean> {
    if (this.snap.ai.mode === 'plan') {
      this.set({ ai: { ...this.snap.ai, message: '计划模式不会修改设计；请切换到审批或自动模式。' } })
      return false
    }
    if (!this.ports.fairingGeometry?.rebuild) {
      this.set({ ai: { ...this.snap.ai, message: '当前桌面端未提供光顺配方重建能力' } })
      return false
    }
    const applied = await this.fairingRebuilds.rebuildNow(componentId)
    if (!applied && this.snap.fairingRebuilds[componentId]?.status === 'rebuild_failed') {
      this.set({ notice: { text: this.snap.fairingRebuilds[componentId]!.message ?? '重建失败，旧结果已保留', tone: 'error' } })
    }
    return applied
  }

  // ───────────────────────────── 选择（会话状态） ─────────────────────────────

  select(ids: readonly ComponentId[]): void {
    const valid = ids.filter((id) => Boolean(this.snap.document.components[id]))
    const expanded = new Set(this.snap.expandedIds)
    for (const id of valid) for (const a of ancestorIds(this.snap.document, id)) expanded.add(a)
    this.set({ selection: [...new Set(valid)], expandedIds: [...expanded] })
  }

  toggleSelect(id: ComponentId): void {
    const has = this.snap.selection.includes(id)
    this.select(has ? this.snap.selection.filter((s) => s !== id) : [...this.snap.selection, id])
  }

  addToSelection(id: ComponentId): void {
    if (this.snap.selection.includes(id)) return
    this.select([...this.snap.selection, id])
  }

  clearSelection(): void {
    if (this.snap.selection.length === 0) return
    this.set({ selection: [] })
  }

  /** 全选顶层与所有叶子部件（Ctrl+A）——只在树/视口有焦点时由快捷键触发。 */
  selectAll(): void {
    this.select(Object.keys(this.snap.document.components))
  }

  setHover(id: ComponentId | null): void {
    if (this.snap.hoverId === id) return
    this.set({ hoverId: id })
  }

  setExpanded(ids: readonly ComponentId[]): void {
    this.set({ expandedIds: [...new Set(ids)] })
  }

  toggleExpanded(id: ComponentId): void {
    const set = new Set(this.snap.expandedIds)
    if (set.has(id)) set.delete(id)
    else set.add(id)
    this.set({ expandedIds: [...set] })
  }

  /** 检查结果「定位」：选择 + 展开 + 右栏高亮该参数（03 §5.12）。 */
  focusIssue(targetIds: readonly ComponentId[], paramKey: string | null): void {
    this.select(targetIds)
    const primary = targetIds[0]
    if (!primary) return
    const param = paramKey ? paramKey.replace(/^params\./, '') : null
    if (param) {
      this.set({ focusedParam: { componentId: primary, param }, panels: { ...this.snap.panels, rightWidth: Math.max(this.snap.panels.rightWidth, 320) } })
    }
  }

  clearFocusedParam(): void {
    if (!this.snap.focusedParam) return
    this.set({ focusedParam: null })
  }

  // ───────────────────────────── 视图（会话状态） ─────────────────────────────

  setCamera(camera: OrbitCamera): void {
    this.set({ camera })
  }

  orbit(dxPx: number, dyPx: number): void {
    this.set({ camera: orbitBy(this.snap.camera, dxPx, dyPx) })
  }

  pan(view: ViewportSize, dxPx: number, dyPx: number): void {
    this.set({ camera: panBy(this.snap.camera, view, dxPx, dyPx) })
  }

  zoom(wheelDelta: number): void {
    this.set({ camera: zoomBy(this.snap.camera, wheelDelta) })
  }

  applyStandardView(name: StandardView): void {
    this.set({ camera: standardView(this.snap.camera, name) })
  }

  fit(bounds: { min: [number, number, number]; max: [number, number, number] }, view: ViewportSize): void {
    this.set({ camera: fitCamera(this.snap.camera, view, bounds) })
  }

  /** Viewport 上报尺寸；不触发绘制以外的语义变化。 */
  setViewportSize(width: number, height: number): void {
    const w = Math.max(Math.round(width), 1)
    const h = Math.max(Math.round(height), 1)
    if (this.snap.viewport.width === w && this.snap.viewport.height === h) return
    this.set({ viewport: { width: w, height: h } })
  }

  /** `F` 适应视图：有选择→适应选择，无选择→适应整机（只改相机，不入历史）。 */
  fitToSelection(): void {
    const doc = this.activeDoc()
    const scene = buildScene(doc, { hiddenIds: this.snap.hiddenIds, isolatedIds: this.snap.isolatedIds })
    const target = this.snap.selection.length > 0 ? selectionBounds(scene, this.snap.selection) : scene.bounds
    this.set({ camera: fitCamera(this.snap.camera, this.snap.viewport, target) })
  }

  setMode(mode: GizmoMode): void {
    this.set({ transformMode: mode })
  }

  setSpace(space: GizmoSpace): void {
    this.set({ transformSpace: space })
  }

  setTransformScope(scope: 'component' | 'assembly'): void {
    this.set({ transformScope: scope })
  }

  toggleSnap(): void {
    this.set({ snapEnabled: !this.snap.snapEnabled })
  }

  setViewFlag(flag: keyof ViewFlags, value?: boolean): void {
    const next = { ...this.snap.view, [flag]: value ?? !this.snap.view[flag] }
    this.set({ view: next })
  }

  setPanels(patch: Partial<PanelState>): void {
    this.set({ panels: { ...this.snap.panels, ...patch } })
  }

  /** 只切换呈现，不重建、不清空当前 Agent 会话。 */
  openAgentWorkspace(): void {
    if (this.snap.panels.agentWorkspaceOpen) return
    this.set({ panels: { ...this.snap.panels, agentWorkspaceOpen: true } })
  }

  closeAgentWorkspace(): void {
    if (!this.snap.panels.agentWorkspaceOpen) return
    this.set({ panels: { ...this.snap.panels, agentWorkspaceOpen: false } })
  }

  toggleHelp(anchor?: string | null): void {
    const open = anchor ? true : !this.snap.panels.helpOpen
    this.set({ panels: { ...this.snap.panels, helpOpen: open, helpAnchor: anchor ?? (open ? this.snap.panels.helpAnchor : null) } })
  }

  // ───────────────────────────── 隐藏 / 隔离（视图状态，无命令） ─────────────────────────────

  toggleHidden(ids: readonly ComponentId[]): void {
    const set = new Set(this.snap.hiddenIds)
    const allHidden = ids.every((id) => set.has(id))
    for (const id of ids) {
      if (allHidden) set.delete(id)
      else set.add(id)
    }
    this.set({ hiddenIds: [...set] })
    this.notice({ text: clampBottomLine(allHidden ? '已恢复显示' : '已隐藏'), tone: 'info' }, false)
  }

  setIsolated(ids: readonly ComponentId[]): void {
    this.set({ isolatedIds: [...new Set(ids)] })
    this.notice({ text: ids.length > 0 ? `只显示 ${ids.length} 个部件` : '已退出隔离', tone: 'info' }, false)
  }

  // ───────────────────────────── 通知（底栏一行） ─────────────────────────────

  notice(message: BottomMessage | null, runChecks = true): void {
    this.set({ notice: message })
    if (runChecks && message) this.refreshChecks()
  }

  // ───────────────────────────── 命令提交 ─────────────────────────────

  /** 单次提交：失败**不**改文档，错位信息回写字段与底栏（绝不静默）。 */
  run(commands: readonly UiCommand[], label?: string, opts: { mergeKey?: string } = {}): CommandResultLike | null {
    if (commands.length === 0) return null
    const baseRevision = this.activeDoc().revision
    let result: CommandResultLike
    try {
      result = this.ports.bus.commit([...commands], {
        source: 'user',
        baseRevision,
        ...(label ? { label } : {}),
        ...(opts.mergeKey ? { mergeKey: opts.mergeKey } : {}),
      })
    } catch (error) {
      this.notice({ text: clampBottomLine('内部错误，操作未提交'), tone: 'error', helpAnchor: 'help/errors/overview' }, false)
      void error
      return null
    }
    this.applyResult(result, label)
    return result
  }

  /** 把命令结果转成底栏一行 + 字段级错误（01 §5.6.5 / S-7）。 */
  private applyResult(result: CommandResultLike, label?: string): void {
    const fieldErrors: Record<string, { message: string; helpAnchor?: string }> = {}
    if (!result.ok && result.error) {
      const spec = messageForError(result.error.code)
      const componentId = result.error.refs?.componentId
      const param = result.error.refs?.param
      if (componentId && param) {
        fieldErrors[fieldKey(componentId, param)] = { message: spec.fieldHint ?? spec.bottomLine, helpAnchor: spec.helpAnchor }
      }
    }
    this.set({
      fieldErrors,
      canUndo: this.ports.bus.canUndo?.() ?? this.snap.canUndo,
      canRedo: this.ports.bus.canRedo?.() ?? this.snap.canRedo,
      dirty: result.ok ? true : this.snap.dirty,
    })
    const bottom = bottomFromResult(result, label ?? '已提交')
    if (!result.ok && !result.error) bottom.helpAnchor = 'help/errors/overview'
    this.notice(bottom, result.ok)
  }

  undo(): void {
    const entry = this.ports.bus.undo()
    if (!entry) {
      this.notice({ text: '没有可撤销的操作', tone: 'info' }, false)
      return
    }
    this.afterHistory(entry, 'selectionBefore', '已撤销')
  }

  redo(): void {
    const entry = this.ports.bus.redo()
    if (!entry) {
      this.notice({ text: '没有可重做的操作', tone: 'info' }, false)
      return
    }
    this.afterHistory(entry, 'selectionAfter', '已重做')
  }

  private afterHistory(entry: HistoryEntryLike, key: 'selectionBefore' | 'selectionAfter', label: string): void {
    const ids = entry[key] ?? []
    const valid = ids.filter((id) => Boolean(this.ports.document.getDocument().components[id]))
    this.set({
      selection: valid,
      canUndo: this.ports.bus.canUndo?.() ?? this.snap.canUndo,
      canRedo: this.ports.bus.canRedo?.() ?? this.snap.canRedo,
      dirty: true,
      fieldErrors: {},
    })
    const named = entry.label ? `${label}：${entry.label}` : label
    this.notice({ text: clampBottomLine(named), tone: 'info' })
  }

  // ───────────────────────────── 拖动（一次手势 = 一个事务） ─────────────────────────────

  startDrag(label: string, mode: GizmoMode, axis: AxisId): void {
    if (this.dragHandle) this.cancelDrag()
    this.dragHandle = this.ports.bus.beginDrag(label)
    this.set({ drag: { label, mode, axis, hudText: '' }, candidate: this.snap.document })
  }

  /** 每帧只走这里：内核在 shadow document 上执行，界面拿回候选文档只读渲染。 */
  updateDrag(commands: readonly UiCommand[], hudText: string): void {
    const handle = this.dragHandle
    if (!handle) return
    const result = handle.update([...commands])
    if (!result.ok) {
      this.set({ drag: this.snap.drag ? { ...this.snap.drag, hudText } : null, candidate: this.snap.document })
      return
    }
    this.set({
      candidate: result.candidate,
      drag: this.snap.drag ? { ...this.snap.drag, hudText } : null,
    })
  }

  commitDrag(label?: string): void {
    const handle = this.dragHandle
    this.dragHandle = null
    if (!handle) return
    const result = handle.commitOnce()
    this.set({ candidate: null, drag: null })
    this.applyResult(result, label ?? '拖动')
  }

  cancelDrag(): void {
    const handle = this.dragHandle
    this.dragHandle = null
    if (!handle) return
    handle.cancel()
    this.set({ candidate: null, drag: null, notice: { text: '已取消', tone: 'info', helpAnchor: 'help/keys/overview' } })
  }

  isDragging(): boolean {
    return this.dragHandle !== null
  }

  // ───────────────────────────── 检查 ─────────────────────────────

  refreshChecks(): void {
    const port = this.ports.checks
    if (!port) return
    try {
      const report = port.run(this.ports.document.getDocument())
      this.set({ checks: report })
    } catch {
      // 检查失败不得影响设计流程：底栏给出降级提示，界面上不出现"通过"字样。
      this.set({ checks: null, notice: { text: '检查未完成', tone: 'warning', helpAnchor: 'help/errors/overview' } })
    }
  }

  checkSummary(): ReturnType<typeof summarizeChecks> {
    return summarizeChecks(this.snap.checks)
  }

  // ───────────────────────────── 文件（只经 IPC） ─────────────────────────────

  async save(): Promise<void> {
    const desktop = this.ports.desktop
    if (!desktop) {
      this.notice({ text: messageForError('E_BRIDGE_UNAVAILABLE').bottomLine, tone: 'error', helpAnchor: 'help/errors/io' }, false)
      return
    }
    try {
      const result = await desktop.saveProject(this.ports.document.getDocument(), this.exportUiSession(), this.snap.fileName ?? undefined)
      if (!result.ok) {
        if (result.code?.includes('CANCELLED')) {
          this.notice({ text: '已取消保存', tone: 'info' }, false)
          return
        }
        this.notice({ text: clampBottomLine(result.message || '保存失败'), tone: 'error', helpAnchor: 'help/errors/io' }, false)
        return
      }
      this.set({ dirty: false, fileName: result.path ?? this.snap.fileName, notice: { text: result.canceled ? '已取消保存' : '已保存', tone: 'info' } })
    } catch {
      this.notice({ text: '保存失败', tone: 'error', helpAnchor: 'help/errors/io' }, false)
    }
  }

  async open(): Promise<void> {
    const desktop = this.ports.desktop
    if (!desktop) {
      this.notice({ text: messageForError('E_BRIDGE_UNAVAILABLE').bottomLine, tone: 'error', helpAnchor: 'help/errors/io' }, false)
      return
    }
    try {
      const result = await desktop.openProject()
      if (!result.ok) {
        this.notice({ text: clampBottomLine(result.message || '打开失败'), tone: 'error', helpAnchor: 'help/errors/io' }, false)
        return
      }
      if (result.canceled) {
        this.notice({ text: '已取消打开', tone: 'info' }, false)
        return
      }
      // 打开成功后文档已被换成新总线：从端口重新读一次（历史不跨项目，01 决策 D10）。
      this.reloadFromPort()
      this.set({ fileName: result.path ?? null })
      this.notice({ text: '已打开项目', tone: 'info' })
    } catch {
      this.notice({ text: '打开失败', tone: 'error', helpAnchor: 'help/errors/io' }, false)
    }
  }

  /** 端口侧的文档被整体替换后（打开项目 / 崩溃恢复），把会话状态对齐到新文档。 */
  reloadFromPort(): void {
    this.parametricCandidates = new ParametricCandidateLedger()
    this.unsubscribeDoc()
    this.unsubscribeDoc = this.ports.document.subscribe(() => this.onDocumentChanged())
    const doc = this.ports.document.getDocument()
    this.set({
      document: doc,
      candidate: null,
      revision: doc.revision,
      selection: [],
      hiddenIds: [],
      isolatedIds: [],
      expandedIds: [],
      fieldErrors: {},
      dirty: false,
      canUndo: this.ports.bus.canUndo?.() ?? false,
      canRedo: this.ports.bus.canRedo?.() ?? false,
    })
    this.fairingRebuilds.reset()
  }

  async exportGlb(): Promise<void> {
    const desktop = this.ports.desktop
    if (!desktop) {
      this.notice({ text: messageForError('E_BRIDGE_UNAVAILABLE').bottomLine, tone: 'error', helpAnchor: 'help/errors/io' }, false)
      return
    }
    try {
      // 隐藏是视图状态、不改变几何 → 导出默认包含隐藏件（05 §5.2 / A-10）。
      // `hiddenIds` 只在将来加"仅导出可见部件"勾选（includeHidden:false）时才参与过滤。
      const result = await desktop.exportGlb({
        document: this.ports.document.getDocument(),
        includeHidden: true,
        hiddenIds: this.snap.hiddenIds,
      })
      if (!result.ok) {
        this.notice({ text: clampBottomLine(result.message || '导出失败'), tone: 'error', helpAnchor: 'help/errors/io' }, false)
        return
      }
      // 回读校验结论与旁车清单路径由主进程给（`result.data`），底栏只留一行结果。
      this.notice({ text: result.canceled ? '已取消导出' : '已导出 GLB', tone: 'info' }, false)
    } catch {
      this.notice({ text: '导出失败', tone: 'error', helpAnchor: 'help/errors/io' }, false)
    }
  }

  async exportStl(): Promise<void> {
    const exportStl = this.ports.desktop?.exportStl
    if (!exportStl) {
      this.notice({ text: '当前环境无法导出 STL', tone: 'error', helpAnchor: 'help/errors/io' }, false)
      return
    }
    try {
      const result = await exportStl({
        document: this.ports.document.getDocument(),
        includeHidden: true,
        hiddenIds: this.snap.hiddenIds,
      })
      if (!result.ok) {
        this.notice({ text: clampBottomLine(result.message || 'STL 导出失败'), tone: 'error', helpAnchor: 'help/errors/io' }, false)
        return
      }
      this.notice({ text: result.canceled ? '已取消导出' : '已导出 STL', tone: 'info' }, false)
    } catch {
      this.notice({ text: 'STL 导出失败', tone: 'error', helpAnchor: 'help/errors/io' }, false)
    }
  }

  async exportStep(): Promise<void> {
    const exportStep = this.ports.desktop?.exportStep
    if (!exportStep) {
      this.notice({ text: '当前环境无法导出 STEP', tone: 'error', helpAnchor: 'help/errors/io' }, false)
      return
    }
    try {
      this.notice({ text: '正在生成 STEP，首次使用需加载 CAD 内核…', tone: 'info' }, false)
      const result = await exportStep({ document: this.ports.document.getDocument() })
      if (!result.ok) {
        this.notice({ text: clampBottomLine(result.message || 'STEP 导出失败'), tone: 'error', helpAnchor: 'help/errors/io' }, false)
        return
      }
      this.notice({ text: '已导出 STEP（实验；网格转换部件保留三角面边界）', tone: 'info' }, false)
    } catch {
      this.notice({ text: 'STEP 导出失败', tone: 'error', helpAnchor: 'help/errors/io' }, false)
    }
  }

  async exportDesignData(format: 'document-json' | 'tree-json' | 'components-csv' | 'airfoil-polars-json', airfoilPolars?: Record<string, AeroAirfoilPolarData>): Promise<void> {
    const exportData = this.ports.desktop?.exportDesignData
    if (!exportData) {
      this.notice({ text: '当前环境无法导出设计数据', tone: 'error', helpAnchor: 'help/errors/io' }, false)
      return
    }
    try {
      const result = await exportData({ document: this.ports.document.getDocument(), format, airfoilPolars })
      if (!result.ok) {
        this.notice({ text: clampBottomLine(result.message || '设计数据导出失败'), tone: 'error', helpAnchor: 'help/errors/io' }, false)
        return
      }
      this.notice({ text: '已导出设计数据', tone: 'info' }, false)
    } catch {
      this.notice({ text: '设计数据导出失败', tone: 'error', helpAnchor: 'help/errors/io' }, false)
    }
  }

  setFileName(name: string | null): void {
    this.set({ fileName: name })
  }

  // ───────────────────────────── AI 面板 ─────────────────────────────

  setAiPrompt(prompt: string): void {
    this.set({ ai: { ...this.snap.ai, prompt } })
  }

  setAiOptions(patch: Partial<Pick<AiState, 'webSearchEnabled' | 'includeDesign' | 'includeHistory' | 'autoApply' | 'mode' | 'reasoningEffort'>>): void {
    const mode = patch.mode ?? this.snap.ai.mode
    const autoApply = patch.mode === undefined ? patch.autoApply ?? this.snap.ai.autoApply : mode === 'auto' || mode === 'develop'
    this.set({ ai: { ...this.snap.ai, ...patch, mode, autoApply } })
    this.fairingRebuilds.schedule()
    this.persistAiSession()
  }

  private appendAiMessage(role: 'user' | 'assistant', text: string): void {
    const clean = text.trim()
    if (!clean) return
    this.aiMessageSequence += 1
    const message = { id: `chat_${this.aiMessageSequence}`, role, text: clean }
    const firstUserMessage = role === 'user' && !this.snap.ai.messages.some(item => item.role === 'user')
    this.set({ ai: {
      ...this.snap.ai,
      ...(firstUserMessage && this.snap.ai.sessionTitle === '新会话' ? { sessionTitle: clean.slice(0, 100) } : {}),
      messages: [...this.snap.ai.messages, message].slice(-40),
    } })
    this.persistAiSession()
  }

  private persistAiSession(): void {
    const save = this.ports.ai?.saveSession
    if (!save) return
    if (this.aiPersistTimer) clearTimeout(this.aiPersistTimer)
    this.aiPersistTimer = setTimeout(() => {
      const ai = this.snap.ai
      const title = ai.sessionTitle || ai.messages.find(message => message.role === 'user')?.text.slice(0, 100) || '新会话'
      void save({ id: ai.sessionId, title, mode: ai.mode, reasoningEffort: ai.reasoningEffort, messages: ai.messages, activities: ai.activities, attachments: ai.attachments })
        .then(ok => {
          if (!ok) this.set({ ai: { ...this.snap.ai, message: '会话保存失败；当前对话仍可继续。' } })
          else void this.refreshAiSessions()
        })
        .catch(error => this.set({ ai: { ...this.snap.ai, message: `会话保存失败：${error instanceof Error ? error.message : String(error)}` } }))
    }, 250)
  }

  async restoreLatestAiSession(): Promise<void> {
    if (this.aiRestoreAttempted) return
    this.aiRestoreAttempted = true
    const load = this.ports.ai?.loadSession
    if (!load) return
    const session = await load()
    if (session && this.snap.ai.messages.length === 0) this.applyAiSession(session)
    await Promise.all([this.refreshAiSessions(), this.refreshAiConsultations()])
  }

  async loadAiSession(id: string): Promise<void> {
    const load = this.ports.ai?.loadSession
    if (!load) return
    if (this.snap.ai.busy || this.snap.ai.pendingApproval || this.snap.ai.consultBusy) {
      this.set({ ai: { ...this.snap.ai, message: '请先完成或停止当前运行，再切换会话' } })
      return
    }
    const session = await load(id)
    if (session) {
      this.applyAiSession(session)
      await this.refreshAiConsultations()
    } else this.set({ ai: { ...this.snap.ai, message: '会话不存在或已损坏' } })
  }

  private applyAiSession(session: { id: string; title?: string; mode: CopilotMode; reasoningEffort: CopilotEffort; messages: AiChatMessage[]; activities: AiActivity[]; attachments: CopilotAttachment[] }): void {
    this.parametricCandidates = new ParametricCandidateLedger()
    if (this.snap.ai.preview) this.ports.bus.rejectPreview?.(this.snap.ai.preview.previewId)
    this.aiMessageSequence = Math.max(this.aiMessageSequence, session.messages.length)
    this.set({ ai: {
      ...this.snap.ai, sessionId: session.id,
      sessionTitle: session.title ?? session.messages.find(message => message.role === 'user')?.text.slice(0, 100) ?? '新会话',
      mode: session.mode, reasoningEffort: session.reasoningEffort,
      autoApply: session.mode === 'auto' || session.mode === 'develop', messages: session.messages,
      activities: session.activities, attachments: session.attachments, busy: false, currentRunId: null, streamingText: null,
      pendingApproval: null, preview: null, candidateReport: null, currentPlan: null, message: null, agents: [], checkpoints: [], consultations: [], consultBusy: false, evidence: { graphs: [], artifacts: [] },
    } })
  }

  async refreshAiSessions(): Promise<void> {
    const sessions = await this.ports.ai?.listSessions?.()
    if (sessions) this.set({ ai: { ...this.snap.ai, sessions } })
  }

  async refreshAiUsageHistory(query: AiUsageHistoryQuery = {}): Promise<AiUsageHistory | null> {
    const read = this.ports.ai?.getUsageHistory
    if (!read) return null
    try {
      const history = await read(query)
      this.set({ ai: { ...this.snap.ai, usageHistory: history, message: null } })
      return history
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: `历史用量读取失败：${error instanceof Error ? error.message : String(error)}` } })
      return null
    }
  }

  async refreshAiConsultations(): Promise<void> {
    const sessionId = this.snap.ai.sessionId
    const consultations = await this.ports.ai?.listConsultations?.(sessionId)
    if (consultations && this.snap.ai.sessionId === sessionId) this.set({ ai: { ...this.snap.ai, consultations } })
  }

  async consultAiSession(toSessionId: string, query: string): Promise<AiConsultRecord | null> {
    const consult = this.ports.ai?.consultSession
    const clean = query.trim()
    const ai = this.snap.ai
    if (!consult || !clean || ai.consultBusy || ai.busy || ai.pendingApproval) return null
    if (toSessionId === ai.sessionId) {
      this.set({ ai: { ...this.snap.ai, message: '请选择另一个会话' } })
      return null
    }
    this.set({ ai: { ...this.snap.ai, consultBusy: true, message: null } })
    try {
      if (this.ports.ai?.saveSession && !await this.ports.ai.saveSession({ id: ai.sessionId, title: ai.sessionTitle, mode: ai.mode, reasoningEffort: ai.reasoningEffort, messages: ai.messages, activities: ai.activities, attachments: ai.attachments })) {
        throw new Error('来源会话保存失败')
      }
      const result = await consult({ fromSessionId: ai.sessionId, toSessionId, query: clean })
      if (!result.ok) {
        if (this.snap.ai.sessionId === ai.sessionId) this.set({ ai: { ...this.snap.ai, message: result.message } })
        return null
      }
      await Promise.all([this.refreshAiConsultations(), this.refreshAiSessions()])
      return result.consultation
    } catch (error) {
      if (this.snap.ai.sessionId === ai.sessionId) this.set({ ai: { ...this.snap.ai, message: `咨询未完成：${error instanceof Error ? error.message : String(error)}` } })
      return null
    } finally {
      this.set({ ai: { ...this.snap.ai, consultBusy: false } })
    }
  }

  async cancelAiConsultation(id: string): Promise<void> {
    const consultation = await this.ports.ai?.cancelConsultation?.(id)
    if (consultation) this.set({ ai: { ...this.snap.ai, consultations: this.snap.ai.consultations.map(item => item.id === id ? consultation : item) } })
    await this.refreshAiConsultations()
  }

  async resumeAiConsultation(id: string): Promise<void> {
    const resume = this.ports.ai?.respondConsultation
    if (!resume || this.snap.ai.consultBusy) return
    this.set({ ai: { ...this.snap.ai, consultBusy: true, message: null } })
    try {
      const consultation = await resume(id)
      if (!consultation) this.set({ ai: { ...this.snap.ai, message: '咨询无法继续，请检查记录状态' } })
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: `咨询未完成：${error instanceof Error ? error.message : String(error)}` } })
    } finally {
      this.set({ ai: { ...this.snap.ai, consultBusy: false } })
      await this.refreshAiConsultations()
    }
  }

  async renameAiSession(id: string, title: string): Promise<boolean> {
    const rename = this.ports.ai?.renameSession
    const clean = title.trim()
    if (!rename || !clean) return false
    try {
      if (!await rename(id, clean)) {
        this.set({ ai: { ...this.snap.ai, message: '会话重命名失败' } })
        return false
      }
      this.set({ ai: {
        ...this.snap.ai,
        ...(this.snap.ai.sessionId === id ? { sessionTitle: clean } : {}),
        sessions: this.snap.ai.sessions.map(session => session.id === id ? { ...session, title: clean } : session),
        message: null,
      } })
      await this.refreshAiSessions()
      return true
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: `会话重命名失败：${error instanceof Error ? error.message : String(error)}` } })
      return false
    }
  }

  async setAiSessionPinned(id: string, pinned: boolean): Promise<boolean> {
    const setPinned = this.ports.ai?.setSessionPinned
    if (!setPinned) return false
    try {
      if (!await setPinned(id, pinned)) {
        this.set({ ai: { ...this.snap.ai, message: '会话置顶状态保存失败' } })
        return false
      }
      this.set({ ai: { ...this.snap.ai, sessions: this.snap.ai.sessions.map(session => session.id === id ? { ...session, pinned } : session), message: null } })
      await this.refreshAiSessions()
      return true
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: `会话置顶状态保存失败：${error instanceof Error ? error.message : String(error)}` } })
      return false
    }
  }

  async deleteAiSession(id: string): Promise<boolean> {
    const remove = this.ports.ai?.deleteSession
    if (!remove) return false
    if (this.snap.ai.sessionId === id && (this.snap.ai.busy || this.snap.ai.pendingApproval || this.snap.ai.consultBusy)) {
      this.set({ ai: { ...this.snap.ai, message: '当前会话仍在运行，停止后才能删除' } })
      return false
    }
    try {
      if (!await remove(id)) {
        this.set({ ai: { ...this.snap.ai, message: '会话删除失败' } })
        return false
      }
      if (this.snap.ai.sessionId === id) this.clearAiConversation()
      else this.set({ ai: { ...this.snap.ai, sessions: this.snap.ai.sessions.filter(session => session.id !== id), message: null } })
      await this.refreshAiSessions()
      return true
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: `会话删除失败：${error instanceof Error ? error.message : String(error)}` } })
      return false
    }
  }

  async refreshAiCheckpoints(runId?: string): Promise<void> {
    const checkpoints = await this.ports.ai?.listCheckpoints?.(runId)
    if (checkpoints) this.set({ ai: { ...this.snap.ai, checkpoints } })
  }

  async restoreAiCheckpoint(input: { id?: string; runId?: string }): Promise<void> {
    const restore = this.ports.ai?.restoreCheckpoint
    if (!restore) return
    const result = await restore(input, this.snap.ai.sessionId)
    this.set({ ai: { ...this.snap.ai, message: result.ok ? '检查点已恢复；反向变更也已保存。' : result.message ?? '检查点恢复失败' } })
    await this.refreshAiCheckpoints()
  }

  async refreshMcpServers(): Promise<void> {
    const servers = await this.ports.ai?.listMcpServers?.()
    if (servers) this.set({ ai: { ...this.snap.ai, mcpServers: servers } })
  }

  async addMcpServer(server: McpServerState['config']): Promise<void> {
    const add = this.ports.ai?.addMcpServer
    if (!add) return
    const result = await add(server)
    this.set({ ai: { ...this.snap.ai, mcpServers: result.servers, message: result.ok ? 'MCP 服务器已保存；连接后才会发现工具。' : result.message ?? 'MCP 配置失败' } })
  }

  async connectMcpServer(id: string): Promise<void> {
    const connect = this.ports.ai?.connectMcp
    if (!connect) return
    const result = await connect(id)
    this.set({ ai: { ...this.snap.ai, mcpServers: result.servers, message: result.ok ? null : result.message ?? 'MCP 连接失败' } })
    await this.refreshAiCapabilities()
  }

  async removeMcpServer(id: string): Promise<void> {
    const servers = await this.ports.ai?.removeMcp?.(id)
    if (servers) this.set({ ai: { ...this.snap.ai, mcpServers: servers } })
  }

  async setMcpServerEnabled(id: string, enabled: boolean): Promise<void> {
    const servers = await this.ports.ai?.setMcpEnabled?.(id, enabled)
    if (servers) this.set({ ai: { ...this.snap.ai, mcpServers: servers } })
  }

  async refreshAiAgents(): Promise<void> {
    const agents = await this.ports.ai?.listAgents?.(this.snap.ai.sessionId)
    if (agents?.length) this.set({ ai: { ...this.snap.ai, agents: agents.map(agent => {
      const messages = this.snap.ai.agents.find(item => item.id === agent.id)?.messages
      return messages ? { ...agent, messages } : agent
    }) } })
  }

  async refreshMemories(query = ''): Promise<void> {
    const clean = query.trim()
    const records = clean
      ? await this.ports.ai?.searchMemory?.(clean)
      : await this.ports.ai?.listMemory?.(true)
    if (records) this.set({ ai: { ...this.snap.ai, memories: records } })
  }

  async rememberUserMemory(input: { kind: 'preference' | 'fact' | 'instruction'; text: string; tags?: string[] }): Promise<boolean> {
    const remember = this.ports.ai?.rememberMemory
    if (!remember) return false
    try {
      const record = await remember({ ...input, sessionId: this.snap.ai.sessionId, pinned: input.kind === 'instruction' })
      if (!record) throw new Error('记忆保存失败')
      await this.refreshMemories()
      this.set({ ai: { ...this.snap.ai, message: null } })
      return true
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: error instanceof Error ? error.message : String(error) } })
      return false
    }
  }

  async editUserMemory(id: string, text: string): Promise<boolean> {
    const update = this.ports.ai?.updateMemory
    if (!update) return false
    try {
      const record = await update(id, { text })
      if (!record) throw new Error('记忆更新失败')
      await this.refreshMemories()
      return true
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: error instanceof Error ? error.message : String(error) } })
      return false
    }
  }

  async setMemoryPinned(id: string, pinned: boolean): Promise<void> {
    const record = await this.ports.ai?.setMemoryPinned?.(id, pinned)
    if (record) await this.refreshMemories()
  }

  async setMemoryArchived(id: string, archived: boolean): Promise<void> {
    const record = await this.ports.ai?.setMemoryArchived?.(id, archived)
    if (record) await this.refreshMemories()
  }

  async deleteUserMemory(id: string): Promise<boolean> {
    const remove = this.ports.ai?.deleteMemory
    if (!remove) return false
    const removed = await remove(id)
    if (removed) await this.refreshMemories()
    return removed
  }

  async refreshMemorySettings(): Promise<void> {
    try {
      const settings = await this.ports.ai?.getMemorySettings?.()
      if (settings) this.set({ ai: { ...this.snap.ai, memorySettings: settings } })
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: error instanceof Error ? error.message : String(error) } })
    }
  }

  async updateMemorySettings(patch: Partial<AiMemorySettings>): Promise<void> {
    try {
      const settings = await this.ports.ai?.updateMemorySettings?.(patch)
      if (settings) this.set({ ai: { ...this.snap.ai, memorySettings: settings, message: null } })
    } catch (error) {
      this.set({ ai: { ...this.snap.ai, message: error instanceof Error ? error.message : String(error) } })
    }
  }

  async refreshAiEvidence(): Promise<void> {
    const sessionId = this.snap.ai.sessionId
    const evidence = await this.ports.ai?.getAgentEvidence?.(sessionId)
    if (evidence && this.snap.ai.sessionId === sessionId) this.set({ ai: { ...this.snap.ai, evidence } })
  }

  async launchAiAgent(role: AiAgentState['role']): Promise<void> {
    const fallback = role === 'modeling' ? '分析当前设计并提出一个可审查的参数化建模修改' : role === 'solver' ? '读取配置，运行实际支持的计算并报告结果边界' : '独立检查当前设计并指出缺失证据'
    const agent = await this.ports.ai?.launchAgent?.(role, this.snap.ai.prompt.trim() || fallback, this.snap.ai.sessionId, this.snap.ai.mode)
    if (!agent) {
      this.set({ ai: { ...this.snap.ai, message: '子智能体服务不可用或任务未创建' } })
      return
    }
    const agents = [...this.snap.ai.agents.filter(item => item.id !== agent.id), agent]
    this.set({ ai: { ...this.snap.ai, agents, message: null } })
  }

  async postAiAgent(to: string, body: string): Promise<void> {
    const posted = await this.ports.ai?.postAgent?.(to, body, this.snap.ai.sessionId)
    if (!posted) this.set({ ai: { ...this.snap.ai, message: '协作消息未发送，请检查目标是否存在' } })
  }

  async cancelAiAgent(id: string): Promise<void> {
    await this.ports.ai?.cancelAgent?.(id)
    await this.refreshAiAgents()
  }

  private previewAgentCommands(agent: AiAgentState): void {
    if (!agent.commands?.length || this.snap.ai.mode === 'plan') return
    if (this.snap.ai.preview) {
      this.set({ ai: { ...this.snap.ai, message: '已有待审查预览；处理后可重新读取子智能体命令。' } })
      return
    }
    const session = this.ports.bus.preview?.(agent.commands, { source: 'ai', baseRevision: agent.baseRevision ?? this.snap.revision, label: `子智能体：${agent.task}` })
    if (!session) {
      this.set({ ai: { ...this.snap.ai, message: '当前命令层无法预览子智能体命令' } })
      return
    }
    if ('ok' in session) {
      this.set({ ai: { ...this.snap.ai, message: session.error?.message ?? '子智能体命令未通过校验' } })
      return
    }
    this.set({ ai: { ...this.snap.ai, preview: { previewId: session.id, baseRevision: session.baseRevision, summary: agent.result || agent.task, affectedIds: [...(session.affectedIds ?? [])], commands: agent.commands, ...(session.diff ? { diff: session.diff } : {}) } } })
    if (this.snap.ai.autoApply) this.applyAiPreview(true)
  }

  private onAiEvent(event: AiRunEvent): void {
    if (event.sessionId && event.sessionId !== this.snap.ai.sessionId) return
    if (event.type.startsWith('agent.')) {
      const previous = this.snap.ai.agents.find(item => item.id === event.agentId)
      const agent = reduceAgentEvent(previous, event)
      if (!agent) return
      const agents = [...this.snap.ai.agents.filter(item => item.id !== agent.id), agent].sort((a, b) => a.id.localeCompare(b.id))
      this.set({ ai: { ...this.snap.ai, agents } })
      if (event.type === 'agent.completed') this.previewAgentCommands(agent)
      this.persistAiSession()
      return
    }
    if (event.type === 'native.call') {
      this.recordModelingActivity(event)
      void this.executeNativeCall(event)
      return
    }
    if (event.type === 'run.started') {
      this.set({ ai: { ...this.snap.ai, busy: true, currentRunId: event.aiRunId, streamingText: null, message: null } })
      return
    }
    if (event.type === 'model.delta') {
      this.set({ ai: { ...this.snap.ai, streamingText: `${this.snap.ai.streamingText ?? ''}${event.message ?? ''}` } })
      return
    }
    if (event.type === 'approval.requested' && event.approvalId && event.toolName) {
      this.set({ ai: { ...this.snap.ai, pendingApproval: {
        approvalId: event.approvalId, aiRunId: event.aiRunId, toolName: event.toolName,
        summary: event.summary ?? event.toolName, args: event.args ?? {},
      } } })
    } else if (event.type === 'approval.resolved') {
      this.set({ ai: { ...this.snap.ai, pendingApproval: null } })
    }
    if (event.type === 'run.completed' || event.type === 'run.failed' || event.type === 'run.cancelled') {
      const status: AiActivity['status'] = event.type === 'run.failed' ? 'error' : event.type === 'run.cancelled' ? 'cancelled' : 'ok'
      const activities = this.snap.ai.activities.map(activity => activity.status !== 'running' || (activity.aiRunId !== undefined && activity.aiRunId !== event.aiRunId) ? activity : {
        ...activity, status,
        summary: activity.type === 'thought.summary' ? `本轮已${status === 'ok' ? '完成' : status === 'cancelled' ? '取消' : '结束'}` : activity.summary,
      })
      this.set({ ai: {
        ...this.snap.ai, activities, busy: false, currentRunId: null, streamingText: null, pendingApproval: null,
        message: event.type === 'run.failed' ? event.error?.message ?? this.snap.ai.message : this.snap.ai.message,
      } })
      this.persistAiSession()
    }
    if (event.type === 'model.completed') {
      const activities = this.snap.ai.activities.map(activity => activity.type === 'model.started' && activity.status === 'running' && activity.aiRunId === event.aiRunId
        ? { ...activity, status: event.status === 'error' ? 'error' as const : event.status === 'cancelled' ? 'cancelled' as const : 'ok' as const, summary: `${activity.summary} · 本次调用已结束` }
        : activity)
      this.set({ ai: { ...this.snap.ai, activities } })
    }
    if (event.type === 'model.reasoning') {
      const id = `reasoning:${event.aiRunId}`
      const previous = this.snap.ai.activities.find(item => item.id === id)
      const activity: AiActivity = {
        id, type: event.type, status: event.status ?? 'running',
        summary: event.summary ?? '模型思考（接口返回）',
        detail: event.message ?? previous?.detail ?? '',
        timestampMs: event.timestampMs, aiRunId: event.aiRunId,
      }
      const activities = [...this.snap.ai.activities]
      const index = activities.findIndex(item => item.id === id)
      if (index >= 0) activities[index] = { ...activities[index]!, ...activity }
      else activities.push(activity)
      this.set({ ai: { ...this.snap.ai, activities: activities.slice(-60) } })
    }
    if (event.type === 'thought.summary' || event.type === 'model.started' || event.type === 'model.completed' || event.type === 'tool.started' || event.type === 'tool.completed' || event.type === 'tool.failed' || event.type === 'notice') {
      const id = event.type === 'thought.summary' ? `thought:${event.aiRunId}:${++this.aiActivitySequence}` : event.callId ? `tool:${event.callId}` : `activity:${++this.aiActivitySequence}`
      const summary = event.summary ?? event.message ?? (event.toolName?.startsWith('design.task_') ? modelingOperationSummary(event.toolName, event.args ?? {}) : event.toolName ? `${event.toolName} · ${event.type.endsWith('started') ? '执行中' : event.type.endsWith('completed') ? '完成' : '失败'}` : event.type)
      let detail = event.error ? `${event.error.code}: ${event.error.message}${event.error.hint ? `\n${event.error.hint}` : ''}` : undefined
      if (!detail && event.result !== undefined) {
        try { detail = JSON.stringify(event.result, null, 2).slice(0, 3000) } catch { detail = String(event.result).slice(0, 1000) }
      }
      const activity: AiActivity = {
        id, type: event.type, ...(event.toolName ? { toolName: event.toolName } : {}),
        status: event.status ?? (event.type.endsWith('failed') ? 'error' : event.type.endsWith('started') ? 'running' : 'ok'),
        summary, ...(detail ? { detail } : {}), timestampMs: event.timestampMs, aiRunId: event.aiRunId,
        ...(event.type === 'model.completed' ? {
          ...(event.callId ? { callId: event.callId } : {}),
          ...(event.requestedModel ? { requestedModel: event.requestedModel } : {}),
          ...(event.actualModel !== undefined ? { actualModel: event.actualModel } : {}),
          ...(event.reasoningEffort !== undefined ? { reasoningEffort: event.reasoningEffort } : {}),
          ...(event.usage ? { usage: event.usage } : {}),
          ...(event.cost ? { cost: event.cost } : {}),
        } : {}),
      }
      const activities = [...this.snap.ai.activities]
      const index = activities.findIndex(item => item.id === id)
      if (index >= 0) activities[index] = { ...activities[index]!, ...activity }
      else activities.push(activity)
      this.set({ ai: { ...this.snap.ai, activities: activities.slice(-60) } })
    }
  }

  private recordModelingActivity(event: AiRunEvent, result?: unknown): void {
    if (!event.callId || !event.toolName) return
    const failed = typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false
    const previous = this.snap.ai.activities.find(item => item.id === `tool:${event.callId}`)
    const activity: AiActivity = {
      id: `tool:${event.callId}`, type: result === undefined ? 'native.call' : 'native.completed',
      toolName: event.toolName, aiRunId: event.aiRunId,
      status: result === undefined ? 'running' : failed ? 'error' : 'ok',
      summary: modelingOperationSummary(event.toolName, event.args ?? {}, result),
      detail: result === undefined ? `输入：${modelingActivityDetail(event.args ?? {})}` : `${previous?.detail ?? ''}\n结果：${modelingActivityDetail(result)}`,
      timestampMs: previous?.timestampMs ?? event.timestampMs,
    }
    const activities = [...this.snap.ai.activities]
    const index = activities.findIndex(item => item.id === activity.id)
    if (index >= 0) activities[index] = activity
    else activities.push(activity)
    this.set({ ai: { ...this.snap.ai, activities: activities.slice(-60) } })
  }

  private async executeNativeCall(event: AiRunEvent): Promise<void> {
    const respond = this.ports.ai?.respondNative
    if (!event.callId || !event.toolName) return
    if (!respond) {
      this.recordModelingActivity(event, { ok: false, code: 'E_NATIVE_UNAVAILABLE', message: '当前界面无法执行原生建模调用' })
      return
    }
    // 先让“执行中”状态离开当前事件栈，再运行可能耗时的真实几何与预览操作。
    await Promise.resolve()
    let response: unknown
    try {
      const name = event.toolName
      const args = event.args ?? {}
      if (name === 'design.commit_preview') {
        response = this.commitTaskPreview(args, event.taskGraphId)
      } else if (name === 'design.fuse_fillet') {
        const evaluated = await this.previewFairing(args as unknown as FuseFilletInput)
        const session = evaluated.preview
        this.set({ ai: { ...this.snap.ai, preview: {
          previewId: session.id, baseRevision: session.baseRevision, summary: evaluated.intent,
          affectedIds: [...session.affectedIds], commands: session.commands as unknown as UiCommand[],
          candidate: true, candidateDocument: session.shadowDocument as unknown as DocumentLike,
          candidateReport: evaluated.candidateReport,
          ...(session.diff ? { diff: session.diff } : {}),
        }, message: null } })
        response = {
          intent: evaluated.intent, evidence: evaluated.evidence,
          preview: {
            previewId: session.id, baseRevision: session.baseRevision, commands: session.commands,
            affectedIds: session.affectedIds, warnings: session.warnings, diff: session.diff,
          },
        }
      } else if (name === 'design.rebuild_fairing') {
        const componentId = typeof args.componentId === 'string' ? args.componentId : ''
        if (!componentId) throw new Error('E_SCHEMA: componentId 必填')
        const applied = await this.rebuildFuseFillet(componentId)
        if (!applied) {
          const error = new Error(this.snap.fairingRebuilds[componentId]?.message ?? this.snap.ai.message ?? '重建未应用；可能正在执行或源已缺失') as Error & { code: string }
          error.code = 'E_FAIRING_REBUILD_FAILED'
          throw error
        }
        response = { componentId, applied: true, revision: this.snap.revision, message: '已保留派生 ID 完成重建，可单次撤销。' }
      } else if (name === 'design.preview_parametric_edit') {
        response = previewParametricCandidate(createParametricWorkflowBus(this.ports, () => this.snap.revision), this.parametricCandidates, args)
      } else if (name === 'design.inspect_candidate') {
        response = inspectParametricCandidateWorkflow(createParametricWorkflowBus(this.ports, () => this.snap.revision), this.parametricCandidates, args)
      } else if (name === 'design.finalize_candidate') {
        const finalized = finalizeParametricCandidate(createParametricWorkflowBus(this.ports, () => this.snap.revision), this.parametricCandidates, args)
        const session = finalized.preview
        this.set({ ai: { ...this.snap.ai, preview: {
          previewId: session.id,
          baseRevision: session.baseRevision,
          summary: finalized.intent,
          affectedIds: [...session.affectedIds],
          commands: session.commands as unknown as UiCommand[],
          candidate: true,
          candidateDocument: session.shadowDocument as unknown as DocumentLike,
          ...(session.diff ? { diff: session.diff } : {}),
        }, message: null } })
        response = {
          intent: finalized.intent,
          preview: {
            previewId: session.id,
            baseRevision: session.baseRevision,
            commands: session.commands,
            affectedIds: session.affectedIds,
            warnings: session.warnings,
            diff: session.diff,
          },
        }
      } else if (name.startsWith('aero.')) {
        const workspace = this.ports.aeroWorkspace
        if (!workspace) throw new Error('E_AERO_UNAVAILABLE: 当前环境未接入共享计算工作区')
        if (name === 'aero.get_capabilities') {
          response = { modes: ['hybrid', 'panel3d', 'panel3d-lifting'], features: ['VLM', 'BEM', 'source-panel', 'XFOIL', 'visualization'], progress: true, cancellation: true, boundaries: ['低阶概念分析，不是高保真 CFD', '结果绑定设计 revision', '失速和缺数据必须保留警示'] }
        } else if (name === 'aero.get_setup') {
          const current = workspace.getSnapshot()
          response = { setup: current.setup, loadedPolarCount: Object.keys(current.loadedPolars ?? {}).length, busy: current.busy }
        } else if (name === 'aero.propose_setup') {
          const source = typeof args.setup === 'object' && args.setup !== null ? args.setup as Record<string, unknown> : {}
          const allowed = ['speedMps', 'angleOfAttackDeg', 'temperatureC', 'pressureKpa', 'rpm', 'spanwisePanels', 'chordwisePanels', 'meshQuality', 'solverMode', 'useAirfoilPolars', 'polarNCrit']
          const patch = Object.fromEntries(allowed.filter(key => source[key] !== undefined).map(key => [key, source[key]])) as Partial<AeroWorkspaceSetup>
          response = { setup: workspace.setSetup(patch), changed: Object.keys(patch), designChanged: false }
        } else if (name === 'aero.run') {
          const result = await workspace.run(this.snap.document)
          const current = workspace.getSnapshot()
          response = { jobId: current.jobId, resultRevision: current.resultRevision, summary: result.summary, conditions: result.conditions, converged: result.converged, iterations: result.iterations, warnings: result.warnings }
        } else if (name === 'aero.get_progress') {
          const current = workspace.getSnapshot()
          response = { busy: current.busy, stage: current.stage, jobId: current.jobId, resultRevision: current.resultRevision, error: current.error }
        } else if (name === 'aero.cancel') {
          workspace.cancel(); response = { cancelled: true }
        } else if (name === 'aero.get_result') {
          const current = workspace.getSnapshot()
          response = current.result ? { available: true, resultRevision: current.resultRevision, stale: current.resultRevision !== this.snap.revision, summary: current.result.summary, conditions: current.result.conditions, converged: current.result.converged, iterations: current.result.iterations, warnings: current.result.warnings } : { available: false }
        } else throw new Error(`E_NATIVE_UNKNOWN: ${name}`)
      } else if (name === 'view.get_state') {
        response = { selection: this.snap.selection, hiddenIds: this.snap.hiddenIds, isolatedIds: this.snap.isolatedIds, camera: this.snap.camera, revision: this.snap.revision }
      } else if (name === 'view.select') {
        const ids = Array.isArray(args.componentIds) ? args.componentIds.filter((id): id is string => typeof id === 'string' && Boolean(this.snap.document.components[id])) : []
        this.select(ids); response = { selection: ids }
      } else if (name === 'view.fit') {
        this.fitToSelection(); response = { fitted: true, selection: this.snap.selection }
      } else if (name === 'design.get_modeling_context') {
        response = getModelingContext(this.snap.document as unknown as FastLDADocument, args, { selection: this.snap.selection })
      } else if (name === 'geometry.measure') {
        response = measureGeometry(this.snap.document as unknown as FastLDADocument, args, { selection: this.snap.selection })
      } else if (name === 'checks.run') {
        if (!this.ports.checks) throw new Error('E_CHECKS_UNAVAILABLE: 当前环境未接入检查器')
        const report = this.ports.checks.run(this.snap.document)
        response = { revision: report.revision, issueCount: report.issues.length, issues: report.issues.slice(0, 100) }
      } else if (name === 'project.save') {
        if (!this.ports.desktop) throw new Error('E_IO_UNAVAILABLE')
        response = await this.ports.desktop.saveProject(this.snap.document, this.exportUiSession(), this.snap.fileName ?? undefined)
      } else if (name === 'project.open') {
        if (!this.ports.desktop) throw new Error('E_IO_UNAVAILABLE')
        const result = await this.ports.desktop.openProject()
        if (result.ok && result.document) this.reloadFromPort()
        response = result
      } else if (name === 'project.export') {
        const desktop = this.ports.desktop
        if (!desktop) throw new Error('E_IO_UNAVAILABLE')
        const format = args.format
        if (format === 'glb') response = await desktop.exportGlb({ document: this.snap.document, includeHidden: true })
        else if (format === 'stl' && desktop.exportStl) response = await desktop.exportStl({ document: this.snap.document, includeHidden: true })
        else if (format === 'step' && desktop.exportStep) response = await desktop.exportStep({ document: this.snap.document })
        else if ((format === 'document-json' || format === 'tree-json' || format === 'components-csv') && desktop.exportDesignData) response = await desktop.exportDesignData({ document: this.snap.document, format })
        else throw new Error('E_EXPORT_UNAVAILABLE: 当前格式未接入')
      } else throw new Error(`E_NATIVE_UNKNOWN: ${name}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const structuredCode = typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : undefined
      response = { ok: false, code: structuredCode ?? message.match(/^(?:AI|E)_[A-Z_]+/)?.[0] ?? 'E_NATIVE_FAILED', message }
    }
    this.recordModelingActivity(event, response)
    // 主进程只取最新设计快照；真实工具返回给模型的内容不包含整份文档。
    const result = typeof response === 'object' && response !== null ? response as Record<string, unknown> : { result: response }
    await respond(event.callId, { ...result, document: this.snap.document })
  }

  async refreshAiCapabilities(): Promise<void> {
    const ai = this.ports.ai
    if (!ai?.getCapabilities) return
    const result = await ai.getCapabilities()
    this.set({ ai: {
      ...this.snap.ai,
      ...(result.ok ? { capabilities: result.capabilities, message: null } : { message: result.message }),
    } })
  }

  async resolveAiApproval(approved: boolean): Promise<void> {
    const pending = this.snap.ai.pendingApproval
    if (!pending || !this.ports.ai?.resolveApproval) return
    const resolved = await this.ports.ai.resolveApproval(pending.approvalId, approved)
    if (resolved) this.set({ ai: { ...this.snap.ai, pendingApproval: null } })
    else this.set({ ai: { ...this.snap.ai, message: '审批已失效或运行已经结束' } })
  }

  async cancelAi(): Promise<void> {
    const runId = this.snap.ai.currentRunId
    if (runId && this.ports.ai?.cancel) await this.ports.ai.cancel(runId)
    this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, pendingApproval: null, message: '已请求停止；正在终止当前调用。' } })
  }

  async setAiWorkspace(): Promise<void> {
    if (!this.ports.ai?.setWorkspace) return
    const result = await this.ports.ai.setWorkspace()
    if (result.ok) this.set({ ai: { ...this.snap.ai, capabilities: result.capabilities, message: null } })
    else this.set({ ai: { ...this.snap.ai, message: result.message } })
  }

  async setAiExtension(kind: 'skill' | 'plugin' | 'tool', id: string, enabled: boolean): Promise<void> {
    if (!this.ports.ai?.setExtension) return
    const result = await this.ports.ai.setExtension(kind, id, enabled)
    this.set({ ai: { ...this.snap.ai, ...(result.ok ? { capabilities: result.capabilities, message: null } : { message: result.message }) } })
  }

  async installAiSkill(): Promise<void> {
    if (!this.ports.ai?.installSkill) return
    const result = await this.ports.ai.installSkill()
    this.set({ ai: { ...this.snap.ai, ...(result.ok ? { capabilities: result.capabilities, message: result.canceled ? null : '技能已安装并通过扫描。' } : { message: result.message }) } })
  }

  async installAiPlugin(): Promise<void> {
    if (!this.ports.ai?.installPlugin) return
    const result = await this.ports.ai.installPlugin()
    this.set({ ai: { ...this.snap.ai, ...(result.ok ? { capabilities: result.capabilities, message: result.canceled ? null : '插件清单已安装；动作仍需按权限审批。' } : { message: result.message }) } })
  }

  async importAiAttachments(files?: CopilotAttachmentInput[]): Promise<void> {
    const ai = this.ports.ai
    if (!ai?.importAttachments || this.snap.ai.busy) return
    this.set({ ai: { ...this.snap.ai, busy: true, message: null } })
    const result = await ai.importAttachments(files, this.snap.document)
    if (!result.ok) {
      this.set({ ai: { ...this.snap.ai, busy: false, message: `${result.message}${result.code ? `（${result.code}）` : ''}` } })
      return
    }
    this.set({ ai: { ...this.snap.ai, busy: false, attachments: [...this.snap.ai.attachments, ...result.attachments].slice(-12), message: null } })
    this.persistAiSession()
  }

  removeAiAttachment(id: string): void {
    this.set({ ai: { ...this.snap.ai, attachments: this.snap.ai.attachments.filter(item => item.id !== id) } })
    this.persistAiSession()
  }

  private previewFairing(input: FuseFilletInput): ReturnType<typeof previewFuseFilletWorkflow> {
    const geometry = this.ports.fairingGeometry
    if (!geometry) {
      const error = new Error('当前桌面端未提供光顺融合几何能力') as Error & { code: string }
      error.code = 'E_NATIVE_UNAVAILABLE'
      throw error
    }
    return previewFuseFilletWorkflow(createParametricWorkflowBus(this.ports, () => this.snap.revision), input, geometry)
  }

  /** 长程执行器的内部提交：复用候选、版本守卫与撤销，不接受无任务上下文的提交。 */
  private commitTaskPreview(args: Record<string, unknown>, taskGraphId?: string): Record<string, unknown> {
    if (!taskGraphId) throw new Error('AI_E_PERMISSION_DENIED: 缺少长程任务上下文')
    if (this.snap.ai.mode !== 'auto' && this.snap.ai.mode !== 'develop') throw new Error('AI_E_PERMISSION_DENIED: 长程自动提交需要自动模式')
    const inputs = [typeof args.previewId === 'string', typeof args.candidateText === 'string', Array.isArray(args.commands)].filter(Boolean).length
    if (inputs !== 1) throw new Error('E_TASK_COMMIT_INPUT: 必须且只能提供 previewId、candidateText 或 commands 之一')
    const previousPreviewId = this.snap.ai.preview?.previewId
    if (typeof args.candidateText === 'string') {
      this.previewGeneratedDesign(args.candidateText, true)
    } else if (Array.isArray(args.commands)) {
      if (!this.ports.bus.preview) throw new Error('E_NATIVE_UNAVAILABLE: 当前命令层不支持候选预览')
      const baseRevision = typeof args.baseRevision === 'number' ? args.baseRevision : this.snap.revision
      const commands = args.commands as UiCommand[]
      const session = this.ports.bus.preview(commands, { source: 'ai', baseRevision, label: typeof args.intent === 'string' ? args.intent : '长程建模节点' })
      if ('ok' in session) throw new Error(session.error?.message ?? 'E_TASK_PREVIEW_FAILED: 候选未通过命令预览')
      this.set({ ai: { ...this.snap.ai, preview: {
        previewId: session.id, baseRevision: session.baseRevision, summary: typeof args.intent === 'string' ? args.intent : '长程建模节点',
        affectedIds: [...(session.affectedIds ?? [])], commands,
        ...(session.shadowDocument ? { candidate: true as const, candidateDocument: session.shadowDocument } : {}),
        ...(session.diff ? { diff: session.diff } : {}),
      }, message: null } })
    }
    const preview = this.snap.ai.preview
    if (!preview || (typeof args.candidateText === 'string' && preview.previewId === previousPreviewId)) {
      throw new Error(`E_TASK_PREVIEW_NOT_READY: ${this.snap.ai.message ?? '候选未通过本地校验'}`)
    }
    if (typeof args.previewId === 'string' && preview.previewId !== args.previewId) throw new Error('E_TASK_PREVIEW_MISMATCH: 当前预览与指定 previewId 不一致')
    const beforeRevision = this.snap.revision
    this.applyAiPreview(true)
    if (this.snap.revision === beforeRevision) throw new Error(`E_TASK_COMMIT_FAILED: ${this.snap.ai.message ?? '预览未应用'}`)
    return { applied: true, previewId: preview.previewId, baseRevision: preview.baseRevision, revision: this.snap.revision }
  }

  /** 两两融合：手动选择与 AI 调用共用同一构建器、候选报告和撤销事务。 */
  async previewFuseFillet(input: FuseFilletInput): Promise<boolean> {
    if (this.snap.ai.busy) return false
    if (this.snap.ai.mode === 'plan') {
      this.set({ ai: { ...this.snap.ai, message: '计划模式不会执行融合；请切换到审批或自动模式。' } })
      return false
    }
    this.set({ ai: { ...this.snap.ai, busy: true, message: null } })
    try {
      const evaluated = await this.previewFairing(input)
      const session = evaluated.preview
      this.set({ ai: {
        ...this.snap.ai, busy: false, message: null,
        preview: {
          previewId: session.id, baseRevision: session.baseRevision, summary: evaluated.intent,
          affectedIds: [...session.affectedIds], commands: session.commands as unknown as UiCommand[],
          candidate: true, candidateDocument: session.shadowDocument as unknown as DocumentLike,
          candidateReport: evaluated.candidateReport,
          ...(session.diff ? { diff: session.diff } : {}),
        },
      } })
      return true
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : 'E_FAIRING_FAILED'
      this.set({ ai: { ...this.snap.ai, busy: false, message: `${code}: ${error instanceof Error ? error.message : String(error)}` } })
      return false
    }
  }

  /** 从当前文本生成隔离候选；解析、编译、干跑任何一步失败都不会碰正式文档。 */
  previewGeneratedDesign(text = this.snap.ai.prompt, allowBusy = false): void {
    if (this.snap.ai.busy && !allowBusy) return
    if (!text.trim()) {
      this.set({ ai: { ...this.snap.ai, message: '请先粘贴生成树或严格设计树 JSON。' } })
      return
    }
    if (Object.keys(this.snap.document.components).length > 0) {
      this.set({ ai: { ...this.snap.ai, message: '完整设计候选只能在空文档中创建。当前项目不会被覆盖；请先新建空项目。' } })
      return
    }
    const bus = this.ports.bus
    if (!bus.preview) {
      this.set({ ai: { ...this.snap.ai, message: '当前命令层不支持隔离候选预览。' } })
      return
    }
    try {
      const parsed = parseLlmDesignText(text)
      if (parsed.schema === 'fastlda.design/v1') throw new Error('E_SCHEMA: 此入口接收生成树或严格设计树；完整文档请使用“打开项目”')
      const sourceFormat = parsed.schema === 'fastlda.design-tree-gen/v1' ? 'design-tree-gen' : 'design-tree'
      let document: FastLDADocument
      let schemaHash: string
      let defaultsApplied: AiCandidateReport['defaultsApplied'] = []
      let templateVersions: Record<string, string> = {}
      let acceptance: unknown[] = []
      let idMap: Record<string, string> = {}
      if (sourceFormat === 'design-tree-gen') {
        const compiled = compileDesignTreeGen(parsed.value, {
          seed: this.snap.ai.sessionId,
          appVersion: this.ports.desktop?.appInfo?.().version ?? '1.0.0',
          createdAtMs: 0,
          baseRevision: this.snap.revision,
          sourceHash: parsed.sourceHash,
        })
        schemaHash = compiled.schemaHash
        defaultsApplied = compiled.defaultsApplied
        templateVersions = compiled.templateVersions
        if (!compiled.ok || !compiled.document) {
          const candidateReport: AiCandidateReport = {
            sourceFormat, sourceHash: parsed.sourceHash, schemaHash, componentCount: compiled.componentCount,
            defaultsApplied, templateVersions, validation: null, issues: compiled.issues, checks: [],
          }
          this.set({ ai: { ...this.snap.ai, candidateReport, message: `候选编译未通过：${compiled.issues.filter(issue => issue.severity === 'error').length} 项错误；请按路径修复。` } })
          return
        }
        document = compiled.document
        acceptance = compiled.acceptance
        idMap = compiled.idMap
      } else {
        document = designTreeToDocument(parsed.value)
        schemaHash = sha256Digest('fastlda.design-tree/v1')
        for (const component of Object.values(document.components)) {
          if (component.geometry) templateVersions[component.geometry.templateId] = component.geometry.generatorVersion
        }
      }
      const validation = validateDesignCandidate(document, { acceptance, idMap, validationMode: 'strict' })
      const candidateReport: AiCandidateReport = {
        sourceFormat, sourceHash: parsed.sourceHash, schemaHash, contentHash: validation.contentHash,
        componentCount: validation.componentCount, defaultsApplied, templateVersions,
        validation: {
          structureStatus: validation.structureStatus, geometryStatus: validation.geometryStatus,
          requirementsStatus: validation.requirementsStatus,
        },
        issues: validation.issues,
        checks: validation.checks.map(check => ({ check: check.check, status: check.status, path: check.path, message: check.message })),
      }
      if (!validation.ok) {
        this.set({ ai: { ...this.snap.ai, candidateReport, message: '候选未通过结构、几何或需求检查，尚未创建可提交的预览。' } })
        return
      }
      if (this.snap.ai.preview) bus.rejectPreview?.(this.snap.ai.preview.previewId)
      const command: UiCommand = {
        type: 'doc.import_candidate',
        payload: {
          candidate: document as unknown as Record<string, unknown>, sourceFormat,
          contentHash: validation.contentHash, schemaHash,
        },
      }
      const session = bus.preview([command], { source: 'import', baseRevision: this.snap.revision, label: '创建 LLM 设计候选' })
      if ('ok' in session) {
        this.set({ ai: { ...this.snap.ai, candidateReport, message: session.error?.message ?? '候选未通过核心预览校验。' } })
        return
      }
      this.set({ ai: { ...this.snap.ai, candidateReport, preview: {
        previewId: session.id, baseRevision: session.baseRevision,
        summary: `已生成 ${validation.componentCount} 个部件；几何干跑通过，等待你明确确认。`,
        affectedIds: [...(session.affectedIds ?? [])], commands: [command], candidate: true, candidateReport,
        candidateDocument: session.shadowDocument ?? document as unknown as DocumentLike,
        ...(session.diff ? { diff: session.diff } : {}),
      }, message: null } })
    } catch (error) {
      const parseError = error instanceof LlmDesignParseError ? error : null
      const message = error instanceof Error ? error.message : String(error)
      const code = parseError?.code ?? message.match(/^[A-Z][A-Z0-9_]+/)?.[0] ?? 'E_CANDIDATE'
      const candidateReport: AiCandidateReport = {
        sourceFormat: 'design-tree-gen', sourceHash: sha256Digest(text), schemaHash: null, componentCount: 0,
        defaultsApplied: [], templateVersions: {}, validation: null, checks: [],
        issues: [{ code, severity: 'error', path: parseError?.path ?? '$', message, repairHint: '保留原始文本，按行列和 JSON 路径修复后重新解析。' }],
      }
      this.set({ ai: { ...this.snap.ai, candidateReport, message: '候选解析失败，正式设计未修改。' } })
    }
  }

  dismissAiCandidateReport(): void {
    this.set({ ai: { ...this.snap.ai, candidateReport: null, message: null } })
  }

  previewAiAttachment(id: string): void {
    const attachment = this.snap.ai.attachments.find(item => item.id === id)
    const bus = this.ports.bus
    if (!attachment?.commands?.length || !bus.preview) return
    if (this.snap.ai.preview) bus.rejectPreview?.(this.snap.ai.preview.previewId)
    const session = bus.preview(attachment.commands, { source: 'ai', baseRevision: this.snap.revision, label: attachment.actionLabel ?? attachment.title })
    if ('ok' in session) {
      this.set({ ai: { ...this.snap.ai, message: session.error?.message ?? '附件命令未通过校验' } })
      return
    }
    this.set({ ai: { ...this.snap.ai, preview: {
      previewId: session.id, baseRevision: session.baseRevision, summary: attachment.actionLabel ?? attachment.title,
      affectedIds: [...(session.affectedIds ?? [])], commands: attachment.commands,
      ...(session.shadowDocument ? { candidateDocument: session.shadowDocument } : {}),
      ...(session.diff ? { diff: session.diff } : {}),
    }, message: null } })
  }

  async approveAiPlan(): Promise<void> {
    const plan = this.snap.ai.currentPlan
    const update = this.ports.ai?.updatePlan
    if (!plan || plan.status !== 'pending' || !update) return
    const updated = await update(plan.id, 'approved')
    if (!updated) {
      this.set({ ai: { ...this.snap.ai, message: '计划状态保存失败，尚未开始执行。' } })
      return
    }
    this.set({ ai: { ...this.snap.ai, currentPlan: updated, mode: 'approval', autoApply: false } })
    this.setAiPrompt(`请执行已批准的计划 ${updated.id}：\n${updated.title}\n${updated.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}\n请先读取最新上下文；所有工具和设计修改仍按当前审批模式执行。`)
    await this.requestAi()
  }

  async rejectAiPlan(): Promise<void> {
    const plan = this.snap.ai.currentPlan
    const update = this.ports.ai?.updatePlan
    if (!plan || plan.status !== 'pending' || !update) return
    const updated = await update(plan.id, 'rejected')
    this.set({ ai: { ...this.snap.ai, currentPlan: updated, message: updated ? '计划已拒绝，未开始执行。' : '计划状态保存失败' } })
  }

  clearAiConversation(): void {
    if (this.snap.ai.busy || this.snap.ai.pendingApproval || this.snap.ai.consultBusy) {
      this.set({ ai: { ...this.snap.ai, message: '请先完成或停止当前运行，再新建会话' } })
      return
    }
    const preview = this.snap.ai.preview
    if (preview) this.ports.bus.rejectPreview?.(preview.previewId)
    this.set({ ai: {
      ...this.snap.ai, messages: [], activities: [], attachments: [], agents: [], checkpoints: [], consultations: [], evidence: { graphs: [], artifacts: [] }, preview: null, candidateReport: null, currentPlan: null, pendingApproval: null,
      busy: false, currentRunId: null, streamingText: null, consultBusy: false, message: null, sessionId: `session_${(this.ports.now ?? Date.now)()}`, sessionTitle: '新会话',
    } })
  }

  private runCopilotOperation(prompt: string): string | null {
    const text = prompt.trim().replace(/[。！？!?]+$/, '')
    if (text === '撤销' || text === '重做') {
      const available = text === '撤销' ? this.snap.canUndo : this.snap.canRedo
      if (!available) return text === '撤销' ? '没有可撤销的操作。' : '没有可重做的操作。'
      if (text === '撤销') this.undo()
      else this.redo()
      return `已${text}。`
    }
    if (/^(退出隔离|取消隔离|显示全部)$/.test(text)) {
      this.setIsolated([])
      return '已显示全部部件。'
    }
    if (/^(适应视图|显示整机|查看整机)$/.test(text)) {
      this.fitToSelection()
      return '已调整视图。'
    }
    const match = text.match(/^(?:请|帮我|请帮我)?\s*(选中|选择|隔离|聚焦|查看|适应)\s*(.+)$/)
    if (!match) return null
    const action = match[1]!
    const query = match[2]!.replace(/^(?:一下|下)/, '').replace(/(?:一下|部件|视图)$/, '').trim()
    if (!query || /[，,；;]|并把|然后|同时/.test(query)) return null
    const components = Object.values(this.snap.document.components)
    const exact = components.filter(component => component.id === query || component.name === query)
    const candidates = exact.length > 0 ? exact : components.filter(component => component.name.includes(query))
    if (candidates.length === 0) return `没有找到“${query}”。`
    if (candidates.length > 1) return `找到 ${candidates.length} 个相关部件，请说出完整名称。`
    const component = candidates[0]!
    this.select([component.id])
    if (action === '隔离') this.setIsolated([component.id])
    if (action === '聚焦' || action === '查看' || action === '适应') this.fitToSelection()
    if (action === '隔离') return `已隔离${component.name}。`
    if (action === '聚焦' || action === '查看' || action === '适应') return `已聚焦${component.name}。`
    return `已选中${component.name}。`
  }

  async requestAi(): Promise<void> {
    if (this.snap.ai.busy) return
    const prompt = this.snap.ai.prompt.trim() || (this.snap.ai.attachments.length ? '请分析这些附件，并说明可以执行的导入或配置动作。' : '')
    const localResponse = prompt && this.snap.ai.mode !== 'plan' ? this.runCopilotOperation(prompt) : null
    if (localResponse !== null) {
      this.appendAiMessage('user', prompt)
      this.set({ ai: { ...this.snap.ai, prompt: '', message: null } })
      this.appendAiMessage('assistant', localResponse)
      return
    }
    const ai = this.ports.ai
    if (!ai) {
      this.set({ ai: { ...this.snap.ai, message: '未配置 AI 服务' }, panels: { ...this.snap.panels, aiOpen: true } })
      if (prompt) {
        this.appendAiMessage('user', prompt)
        this.appendAiMessage('assistant', '未配置 AI 服务，请先打开模型设置。')
      }
      return
    }
    if (!prompt) {
      this.set({ ai: { ...this.snap.ai, message: '请输入问题、任务，或先添加附件' } })
      return
    }
    const history = this.snap.ai.includeHistory
      ? this.snap.ai.messages.slice(-12).map(message => ({ role: message.role, content: message.text }))
      : []
    const useWebSearch = this.snap.ai.webSearchEnabled || /(联网搜索|网页搜索|搜索|检索|查一查|查一下|查资料)/.test(prompt)
    const attachmentContext = this.snap.ai.attachments.map(item => item.context).filter(Boolean).join('\n\n').slice(0, 100_000)
    const enabledTools = this.snap.ai.capabilities
      ? [...this.snap.ai.capabilities.tools.filter(tool => tool.enabled).map(tool => tool.name),
        'design.get_state', 'design.get_selection', 'design.list_parts', 'design.query_spatial',
        'design.get_available_rules', 'design.validate', 'design.preview_commands',
        'design.get_modeling_context', 'geometry.measure',
        'design.preview_parametric_edit', 'design.inspect_candidate', 'design.finalize_candidate']
      : undefined
    const previousPreview = this.snap.ai.preview
    this.parametricCandidates = new ParametricCandidateLedger()
    if (previousPreview) this.ports.bus.rejectPreview?.(previousPreview.previewId)
    this.appendAiMessage('user', prompt)
    this.set({ ai: { ...this.snap.ai, busy: true, prompt: '', preview: null, candidateReport: null, currentPlan: null, streamingText: null, message: null, pendingApproval: null, activities: [] } })
    try {
      const result = await ai.requestDesign({
        prompt, selection: this.snap.selection, revision: this.snap.revision,
        webSearch: useWebSearch, searchQuery: prompt, includeDesign: this.snap.ai.includeDesign,
        mode: this.snap.ai.mode, reasoningEffort: this.snap.ai.reasoningEffort, sessionId: this.snap.ai.sessionId,
        ...(enabledTools ? { enabledTools } : {}), ...(history.length ? { history } : {}),
        ...(attachmentContext ? { attachmentContext } : {}),
      })
      if (!result.ok) {
        const diagnostic = `${result.message}${result.code ? `\n错误码：${result.code}` : ''}${result.hint ? `\n诊断键：${result.hint}` : ''}`
        this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, pendingApproval: null, message: diagnostic } })
        this.appendAiMessage('assistant', diagnostic)
        return
      }
      if (result.candidateText) {
        this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, currentPlan: result.plan ?? null, message: null } })
        if (result.answer) this.appendAiMessage('assistant', result.answer)
        this.previewGeneratedDesign(result.candidateText)
        return
      }
      if (result.answer) {
        this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, currentPlan: result.plan ?? null, message: null } })
        this.appendAiMessage('assistant', result.answer)
        return
      }
      if (result.preview) {
        const currentPreview = this.snap.ai.preview
        const preview = currentPreview?.previewId === result.preview.previewId && currentPreview.candidateDocument
          ? { ...result.preview, candidate: true as const, candidateDocument: currentPreview.candidateDocument }
          : result.preview
        this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, preview, message: null } })
        if (this.snap.ai.autoApply && this.snap.ai.mode !== 'plan') {
          this.appendAiMessage('assistant', result.preview.summary || '修改方案已生成')
          this.applyAiPreview(true)
        }
        return
      }
      this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, message: 'AI 未返回有效内容' } })
      this.appendAiMessage('assistant', 'AI 未返回有效内容。')
    } catch (error) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      this.set({ ai: { ...this.snap.ai, busy: false, currentRunId: null, pendingApproval: null, message: detail } })
      this.appendAiMessage('assistant', `运行中断：${detail}`)
    }
  }

  /** 接受 AI 预览：1 个事务、1 个历史项；版本过期必须拒绝（A-16）。 */
  applyAiPreview(automatic = false): void {
    const bus = this.ports.bus
    const preview = this.snap.ai.preview
    if (!preview) return
    // 自动模式允许应用已通过结构、几何与需求校验的候选；计划模式仍强制只读。
    if (this.snap.ai.mode === 'plan') {
      this.set({ ai: { ...this.snap.ai, message: '计划模式不会提交修改；请先切换到审批或自动模式。' } })
      return
    }
    if (!bus.applyPreview) {
      this.set({ ai: { ...this.snap.ai, message: '当前命令层不支持预览' } })
      this.appendAiMessage('assistant', '当前命令层不支持预览。')
      return
    }
    const result = bus.applyPreview(preview.previewId, preview.baseRevision)
    this.set({ ai: { ...this.snap.ai, preview: null, candidateReport: preview.candidate ? null : this.snap.ai.candidateReport } })
    this.applyResult(result, automatic ? 'Copilot 自动执行' : '应用 AI 预览')
    this.appendAiMessage('assistant', result.ok ? automatic ? '修改已自动应用，可撤销。' : '修改已应用。' : result.error?.message ?? '修改未能应用。')
  }

  rejectAiPreview(): void {
    const bus = this.ports.bus
    const preview = this.snap.ai.preview
    if (preview && bus.rejectPreview) bus.rejectPreview(preview.previewId)
    this.set({ ai: { ...this.snap.ai, preview: null, candidateReport: preview?.candidate ? null : this.snap.ai.candidateReport, message: null } })
    this.appendAiMessage('assistant', preview?.candidate ? '已拒绝设计候选，正式设计未修改。' : '已取消这次修改。')
  }

  // ───────────────────────────── ui.json 会话（可丢） ─────────────────────────────

  exportUiSession(): UiSessionLike {
    const s = this.snap
    return {
      schema: 'fastlda.session/v1',
      documentId: s.document.documentId,
      basedOnRevision: s.revision,
      hiddenIds: [...s.hiddenIds],
      isolatedIds: [...s.isolatedIds],
      camera: { position: cameraPosition(s.camera), target: s.camera.target, up: [0, 0, 1], projection: s.camera.projection },
      panel: { activeTab: s.panels.leftTab, collapsedGroups: [] },
      expandedIds: [...s.expandedIds],
      cameraOrbit: { yawDeg: s.camera.yawDeg, pitchDeg: s.camera.pitchDeg, distance: s.camera.distance, fovDeg: s.camera.fovDeg },
    }
    // 注意：**selection 不落盘**（01 决策 D11 / 03 A-30）。
  }
}

export interface UiSessionLike {
  schema: 'fastlda.session/v1'
  documentId: string
  basedOnRevision: number
  hiddenIds: ComponentId[]
  isolatedIds?: ComponentId[]
  camera: { position: [number, number, number]; target: [number, number, number]; up: [number, number, number]; projection: 'persp' | 'ortho' }
  panel?: { activeTab?: string; collapsedGroups?: string[] }
  expandedIds?: ComponentId[]
  cameraOrbit?: { yawDeg: number; pitchDeg: number; distance: number; fovDeg: number }
}

function cameraPosition(cam: OrbitCamera): [number, number, number] {
  const yaw = (cam.yawDeg * Math.PI) / 180
  const pitch = (cam.pitchDeg * Math.PI) / 180
  return [
    cam.target[0] + Math.cos(pitch) * Math.cos(yaw) * cam.distance,
    cam.target[1] + Math.cos(pitch) * Math.sin(yaw) * cam.distance,
    cam.target[2] + Math.sin(pitch) * cam.distance,
  ]
}

export function createEditorStore(opts: EditorStoreOptions): EditorStore {
  return new EditorStore(opts)
}

/** 供测试与"把 store 传给 port"的地方用：只读访问器。 */
export function snapshotDocumentBus(snapshot: EditorSnapshot): { doc: DocumentLike; bus?: CommandBusPort } {
  return { doc: snapshot.candidate ?? snapshot.document }
}
