/**
 * React 与 store 的唯一连接点。
 *
 * 用 React 19 自带的 `useSyncExternalStore`，不引入状态库：
 * 会话状态本来就集中在一个 store 里，多一层库只会让"UI 历史 vs 命令历史"更容易混淆。
 */

import { createContext, useContext, useSyncExternalStore } from 'react'
import type { EditorSnapshot, EditorStore } from '../session/store'

export const EditorContext = createContext<EditorStore | null>(null)

export function useEditorStore(): EditorStore {
  const store = useContext(EditorContext)
  if (!store) throw new Error('EditorContext 未提供 EditorStore')
  return store
}

export function useEditor(): EditorSnapshot {
  const store = useEditorStore()
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
