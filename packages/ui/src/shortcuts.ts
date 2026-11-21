/**
 * 快捷键 → 行为（**唯一实现**，不依赖 React，可直接在 node 里测）。
 *
 * 键位表在 `keys/keymap.ts`（帮助页也从那里生成）；这里只负责"意图 → 动作"。
 * 纪律：所有改设计的动作都走命令层（store.run / bus.undo 等），
 * 视图与会话动作只改 store 的会话状态。
 */

import type { EditorStore } from './session/store'
import type { ShortcutId } from './keys/keymap'
import { cloneCommands, deleteCommands } from './commands/builders'

export function applyShortcut(store: EditorStore, id: ShortcutId): void {
  const snap = store.getSnapshot()
  switch (id) {
    case 'undo':
      store.undo()
      return
    case 'redo':
      store.redo()
      return
    case 'delete':
      if (snap.selection.length > 0) store.run(deleteCommands(snap.selection), '删除所选')
      return
    case 'duplicate':
      if (snap.selection.length > 0) store.run(cloneCommands(snap.selection), '复制所选')
      return
    case 'fitView':
      store.fitToSelection()
      return
    case 'hide':
      if (snap.selection.length > 0) store.toggleHidden(snap.selection)
      return
    case 'isolate':
      if (snap.selection.length > 0) store.setIsolated(snap.selection)
      return
    case 'escape': {
      // 优先级：取消拖动 > 拒绝 AI 预览 > 关闭面板 > 清空选择
      if (store.isDragging()) {
        store.cancelDrag()
        return
      }
      if (snap.ai.preview) {
        store.rejectAiPreview()
        return
      }
      if (snap.panels.helpOpen) {
        store.toggleHelp(null)
        return
      }
      if (snap.panels.checksOpen) {
        store.setPanels({ checksOpen: false })
        return
      }
      if (snap.selection.length > 0) store.clearSelection()
      return
    }
    case 'modeTranslate':
      store.setMode('translate')
      return
    case 'modeRotate':
      store.setMode('rotate')
      return
    case 'modeScale':
      store.setMode('scale')
      return
    case 'toggleSpace':
      store.setSpace(snap.transformSpace === 'world' ? 'local' : 'world')
      return
    case 'toggleSnap':
      store.toggleSnap()
      return
    case 'viewFront':
      store.applyStandardView('front')
      return
    case 'viewRight':
      store.applyStandardView('right')
      return
    case 'viewTop':
      store.applyStandardView('top')
      return
    case 'viewIso':
      store.applyStandardView('iso')
      return
    case 'toggleWireframe':
      store.setViewFlag('wireframe')
      return
    case 'toggleTransparent':
      store.setViewFlag('transparent')
      return
    case 'toggleAnchors':
      store.setViewFlag('showAnchors')
      return
    case 'toggleGround':
      store.setViewFlag('showGround')
      return
    case 'save':
      void store.save()
      return
    case 'open':
      void store.open()
      return
    case 'exportGlb':
      void store.exportGlb()
      return
    case 'help':
      store.toggleHelp(null)
      return
    case 'toggleAiPanel':
      store.setPanels({ aiOpen: !snap.panels.aiOpen })
      return
    case 'selectAll':
      store.selectAll()
      return
    case 'rename':
    case 'deselect':
      // 重命名由树/右栏的输入框承担；deselect 与 escape 同义。
      return
    default:
      return
  }
}
