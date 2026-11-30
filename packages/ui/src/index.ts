/**
 * `@fastlda/ui` 公共出口。
 *
 * 依赖方向：ui ← react（peer）。**禁止**从本包引出 electron、Node 的 fs/path 模块或 three。
 * 渲染进程只通过 `EditorApp` + `EditorPorts` 接入命令层与文件桥。
 */

// 根组件
export { EditorApp, applyShortcut } from './EditorApp'
export type { EditorAppProps } from './EditorApp'
export { AppShell } from './components/AppShell'

// 会话状态
export { EditorStore, createEditorStore } from './session/store'
export type { EditorSnapshot, EditorStoreOptions, PanelState, UiSessionLike, ViewFlags } from './session/store'
export { EditorContext, useEditor, useEditorStore } from './hooks/useEditor'

// 端口与视图模型（结构类型，不依赖其它 @fastlda 包）
export type * from './ports'

// 命令构造（唯一拼装点）
export {
  COMMAND_WHITELIST,
  cloneCommands,
  createCommand,
  deleteCommands,
  initFromTemplateCommand,
  linkRemoveCommand,
  linkUpsertCommand,
  relationRemoveCommand,
  relationUpdateRuleCommand,
  relationUpsertCommand,
  renameCommand,
  replaceAssetCommand,
  reparentCommand,
  setFrameCommand,
  setFrameCommands,
  setParamCommand,
  setParamCommands,
  setParamsCommand,
  unknownCommandTypes,
} from './commands/builders'

// 文案与呈现
export {
  EVIDENCE_LABEL,
  SEVERITY_LABEL,
  bottomFromResult,
  clampBottomLine,
  formatMeasured,
  messageForError,
  messageForWarning,
  summarizeChecks,
} from './commands/messages'
export type { BottomMessage, CheckSummary, MessageSpec } from './commands/messages'

// 部件树
export { ancestorIds, deriveTree, findTreeItem, flattenTree, selfAndDescendants, visibleRows } from './tree/deriveTree'
export type { TreeRow } from './tree/deriveTree'

// 参数面板
export {
  checkNumberInput,
  defaultExpandedGroups,
  deriveFrameFields,
  deriveParams,
  formatParamValue,
  sourceLabel,
} from './params/deriveParams'

// 三维：数学 / 相机 / 场景 / 拾取 / 拖动
export * as math from './math/vec'
export type { Aabb, Mat3, Ray, Transform } from './math/vec'
export {
  DEFAULT_CAMERA,
  cameraBasis,
  fitView,
  orbitBy,
  panBy,
  projectPoint,
  screenRay,
  standardView,
  zoomBy,
} from './scene/camera'
export type { OrbitCamera, StandardView, ViewportSize } from './scene/camera'
export { buildScene, selectionBounds, selectionCenter, worldTransforms } from './scene/sceneModel'
export type { SceneModel, ScenePart } from './scene/sceneModel'
export { pickAt, pickAll, pickInRect } from './scene/pick'
export type { PickHit } from './scene/pick'
export {
  beginGizmoDrag,
  dragHudText,
  dragRotateDeg,
  dragScaleFactor,
  dragTranslateMm,
  gizmoLengthMm,
  hitGizmo,
  rotateFrames,
  scaleFrames,
  scaleParamOf,
  scaleParamPatches,
  translateFrames,
} from './interaction/transform'
export type { AxisId, DragBegin, FramePatch, GizmoMode, GizmoSpace, ParamPatch } from './interaction/transform'
export { renderViewport } from './render/canvas'

// 快捷键（帮助表与实现同源）
export { KEYMAP, KEYMAP_GROUPS, isTextInputTarget, keymapTable, resolveShortcut, toKeyEventLike } from './keys/keymap'
export type { KeyBinding, KeyEventLike, KeymapRow, ShortcutId, ShortcutIntent } from './keys/keymap'

// 帮助
export { HELP_HOME_ANCHOR, HELP_SECTIONS, findHelpSection, helpIndex, normalizeAnchor } from './help/helpContent'
export type { HelpSection } from './help/helpContent'

// 设计令牌
export { COLORS, FONT, PART_COLORS, SIZE, SPACE } from './styles/tokens'

// Copilot 附件复用的既有语义解析器
export { parsePlanarFile } from './wing/planImport'
export type { PlanarContour } from './wing/planImport'
export { planformOutlinePayload, sectionsFromPlanformOutline } from './wing/planform'
export type { PlanPoint } from './wing/planform'
