/**
 * 快捷键键位表（**单一事实来源**）。
 *
 * 帮助页的快捷键表从这里生成，实现也从这里解析——因此"A-20 帮助与实现漂移"在结构上不可能发生。
 *
 * 焦点纪律（03 A-13 / §9.1）：焦点在输入框（input / textarea / contenteditable）时，
 * 除 `Escape` 外**所有**快捷键失效，避免在参数框里按 Delete 把部件删掉。
 */

export type ShortcutId =
  | 'undo'
  | 'redo'
  | 'delete'
  | 'duplicate'
  | 'rename'
  | 'fitView'
  | 'hide'
  | 'isolate'
  | 'escape'
  | 'modeTranslate'
  | 'modeRotate'
  | 'modeScale'
  | 'toggleSpace'
  | 'toggleSnap'
  | 'viewFront'
  | 'viewRight'
  | 'viewTop'
  | 'viewIso'
  | 'toggleWireframe'
  | 'toggleTransparent'
  | 'toggleAnchors'
  | 'toggleGround'
  | 'save'
  | 'open'
  | 'exportGlb'
  | 'help'
  | 'toggleAiPanel'
  | 'selectAll'
  | 'deselect'

export interface KeyEventLike {
  key: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  /** 焦点是否在文本输入/可编辑区域（由组件层判断后传入，便于纯函数测试）。 */
  inTextInput?: boolean
}

export type ShortcutGroup = '编辑' | '视图' | '显示' | '模式' | '文件' | '帮助'

export interface KeyBinding {
  id: ShortcutId
  /** 帮助页显示用的键位字符串。 */
  display: string
  label: string
  group: ShortcutGroup
  /** 焦点在输入框时是否仍生效（只有 Escape 允许）。 */
  allowInTextInput: boolean
  match: (e: KeyEventLike) => boolean
}

const plain = (e: KeyEventLike): boolean => !e.ctrlKey && !e.metaKey && !e.altKey
const key = (e: KeyEventLike): string => (e.key.length === 1 ? e.key.toLowerCase() : e.key)

function isCtrl(e: KeyEventLike): boolean {
  return Boolean(e.ctrlKey || e.metaKey)
}

export const KEYMAP: readonly KeyBinding[] = [
  { id: 'undo', display: 'Ctrl+Z', label: '撤销', group: '编辑', allowInTextInput: false, match: (e) => isCtrl(e) && !e.shiftKey && key(e) === 'z' },
  { id: 'redo', display: 'Ctrl+Y', label: '重做', group: '编辑', allowInTextInput: false, match: (e) => isCtrl(e) && ((!e.shiftKey && key(e) === 'y') || (e.shiftKey === true && key(e) === 'z')) },
  { id: 'delete', display: 'Delete', label: '删除所选', group: '编辑', allowInTextInput: false, match: (e) => plain(e) && (e.key === 'Delete' || e.key === 'Backspace') },
  { id: 'duplicate', display: 'Ctrl+D', label: '复制所选', group: '编辑', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 'd' },
  { id: 'rename', display: 'F2', label: '重命名', group: '编辑', allowInTextInput: false, match: (e) => plain(e) && e.key === 'F2' },
  { id: 'selectAll', display: 'Ctrl+A', label: '全选', group: '编辑', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 'a' },
  { id: 'escape', display: 'Esc', label: '取消拖动 / 取消选择 / 关闭面板', group: '编辑', allowInTextInput: true, match: (e) => e.key === 'Escape' },

  { id: 'fitView', display: 'F', label: '适应视图', group: '视图', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'f' },
  { id: 'viewFront', display: '1', label: '前视', group: '视图', allowInTextInput: false, match: (e) => plain(e) && e.key === '1' },
  { id: 'viewRight', display: '3', label: '右视', group: '视图', allowInTextInput: false, match: (e) => plain(e) && e.key === '3' },
  { id: 'viewTop', display: '7', label: '顶视', group: '视图', allowInTextInput: false, match: (e) => plain(e) && e.key === '7' },
  { id: 'viewIso', display: '5', label: '轴测', group: '视图', allowInTextInput: false, match: (e) => plain(e) && e.key === '5' },

  { id: 'modeTranslate', display: 'W', label: '移动模式', group: '模式', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'w' },
  { id: 'modeRotate', display: 'E', label: '旋转模式', group: '模式', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'e' },
  { id: 'modeScale', display: 'R', label: '缩放模式', group: '模式', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'r' },
  { id: 'toggleSpace', display: 'X', label: '世界/局部坐标', group: '模式', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'x' },
  { id: 'toggleSnap', display: 'Ctrl+G', label: '吸附开关', group: '模式', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 'g' },

  { id: 'hide', display: 'H', label: '隐藏所选', group: '显示', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'h' },
  { id: 'isolate', display: 'Shift+H', label: '只显示所选', group: '显示', allowInTextInput: false, match: (e) => plain(e) && e.shiftKey === true && key(e) === 'h' },
  { id: 'toggleWireframe', display: 'Z', label: '线框显示', group: '显示', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'z' },
  { id: 'toggleTransparent', display: 'T', label: '半透明显示', group: '显示', allowInTextInput: false, match: (e) => plain(e) && key(e) === 't' },
  { id: 'toggleAnchors', display: 'A', label: '安装点显示', group: '显示', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'a' },
  { id: 'toggleGround', display: 'G', label: '地面参考', group: '显示', allowInTextInput: false, match: (e) => plain(e) && key(e) === 'g' },

  { id: 'save', display: 'Ctrl+S', label: '保存项目', group: '文件', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 's' },
  { id: 'open', display: 'Ctrl+O', label: '打开项目', group: '文件', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 'o' },
  { id: 'exportGlb', display: 'Ctrl+E', label: '导出 GLB', group: '文件', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 'e' },

  { id: 'help', display: 'F1', label: '帮助', group: '帮助', allowInTextInput: false, match: (e) => e.key === 'F1' },
  { id: 'toggleAiPanel', display: 'Ctrl+K', label: 'AI 设计面板', group: '帮助', allowInTextInput: false, match: (e) => isCtrl(e) && key(e) === 'k' },
]

export interface ShortcutIntent {
  id: ShortcutId
  /** 是否应该 `preventDefault()`（避免浏览器自带行为，如 Ctrl+S 存网页）。 */
  preventDefault: boolean
}

/** 解析键盘事件 → 意图；未命中返回 null（不吞掉事件）。 */
export function resolveShortcut(e: KeyEventLike): ShortcutIntent | null {
  for (const binding of KEYMAP) {
    if (!binding.match(e)) continue
    if (e.inTextInput && !binding.allowInTextInput) return null
    return { id: binding.id, preventDefault: true }
  }
  return null
}

/** 帮助页的快捷键表（A-20 的"自动比对"就是比对这张表与 KEYMAP）。 */
export interface KeymapRow {
  group: ShortcutGroup
  display: string
  label: string
  allowInTextInput: boolean
}

export const KEYMAP_GROUPS: readonly ShortcutGroup[] = ['编辑', '模式', '视图', '显示', '文件', '帮助']

export function keymapTable(): KeymapRow[] {
  return KEYMAP.map((b) => ({
    group: b.group,
    display: b.display,
    label: b.label,
    allowInTextInput: b.allowInTextInput,
  }))
}

/** 判断事件目标是否在文本输入/可编辑区域（组件层调用；不依赖 DOM 类型以便测试）。 */
export function isTextInputTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: unknown; isContentEditable?: unknown; type?: unknown; closest?: unknown }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable === true) return true
  return false
}

/** 从原生事件构造纯数据（便于把 DOM 事件隔在组件层之外）。 */
export function toKeyEventLike(event: {
  key: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  target?: unknown
}): KeyEventLike {
  const out: KeyEventLike = {
    key: event.key,
    ctrlKey: Boolean(event.ctrlKey),
    metaKey: Boolean(event.metaKey),
    shiftKey: Boolean(event.shiftKey),
    altKey: Boolean(event.altKey),
    inTextInput: isTextInputTarget(event.target),
  }
  if (event.code) out.code = event.code
  return out
}
