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
  AiPreviewLike,
  CheckReportLike,
  CommandBusPort,
  CommandResultLike,
  ComponentId,
  DocumentLike,
  DragHandlePort,
  EditorPorts,
  HistoryEntryLike,
  UiCommand,
} from '../ports'
import { DEFAULT_CAMERA, fitView as fitCamera, orbitBy, panBy, standardView, zoomBy, type OrbitCamera, type StandardView, type ViewportSize } from '../scene/camera'
import { buildScene, selectionBounds } from '../scene/sceneModel'
import type { AxisId, GizmoMode, GizmoSpace } from '../interaction/transform'
import { bottomFromResult, clampBottomLine, messageForError, summarizeChecks, type BottomMessage } from '../commands/messages'
import { ancestorIds } from '../tree/deriveTree'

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

export interface AiState {
  busy: boolean
  prompt: string
  preview: AiPreviewLike | null
  message: string | null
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
  private dragHandle: DragHandlePort | null = null

  constructor(opts: EditorStoreOptions) {
    this.ports = opts.ports
    const doc = opts.ports.document.getDocument()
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
      ai: { busy: false, prompt: '', preview: null, message: null },
      canUndo: opts.ports.bus.canUndo?.() ?? false,
      canRedo: opts.ports.bus.canRedo?.() ?? false,
      dirty: false,
      fileName: null,
      fieldErrors: {},
      focusedParam: null,
    }
    this.unsubscribeDoc = opts.ports.document.subscribe(() => this.onDocumentChanged())
  }

  dispose(): void {
    this.unsubscribeDoc()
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

  /** 视口与面板都读这个：拖动中返回候选文档（01 决策 D13）。 */
  activeDoc = (doc?: EditorSnapshot): DocumentLike => {
    const s = doc ?? this.snap
    return s.candidate ?? s.document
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

  setFileName(name: string | null): void {
    this.set({ fileName: name })
  }

  // ───────────────────────────── AI 面板 ─────────────────────────────

  setAiPrompt(prompt: string): void {
    this.set({ ai: { ...this.snap.ai, prompt } })
  }

  async requestAi(): Promise<void> {
    const ai = this.ports.ai
    if (!ai) {
      this.set({ ai: { ...this.snap.ai, message: '未配置 AI 服务' }, panels: { ...this.snap.panels, aiOpen: true } })
      return
    }
    this.set({ ai: { ...this.snap.ai, busy: true, message: null } })
    try {
      const result = await ai.requestDesign({
        prompt: this.snap.ai.prompt,
        selection: this.snap.selection,
        revision: this.snap.revision,
      })
      if (!result.ok) {
        this.set({ ai: { ...this.snap.ai, busy: false, message: result.message } })
        return
      }
      this.set({ ai: { ...this.snap.ai, busy: false, preview: result.preview, message: null } })
    } catch {
      this.set({ ai: { ...this.snap.ai, busy: false, message: '请求失败' } })
    }
  }

  /** 接受 AI 预览：1 个事务、1 个历史项；版本过期必须拒绝（A-16）。 */
  applyAiPreview(): void {
    const bus = this.ports.bus
    const preview = this.snap.ai.preview
    if (!preview) return
    if (!bus.applyPreview) {
      this.set({ ai: { ...this.snap.ai, message: '当前命令层不支持预览' } })
      return
    }
    const result = bus.applyPreview(preview.previewId, preview.baseRevision)
    this.set({ ai: { ...this.snap.ai, preview: null } })
    this.applyResult(result, '应用 AI 预览')
  }

  rejectAiPreview(): void {
    const bus = this.ports.bus
    const preview = this.snap.ai.preview
    if (preview && bus.rejectPreview) bus.rejectPreview(preview.previewId)
    this.set({ ai: { ...this.snap.ai, preview: null, message: '已拒绝预览' } })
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
