/**
 * 编辑器根组件：装配 store、全局快捷键、五区布局。
 *
 * 快捷键的"意图 → 行为"在 `shortcuts.ts`（纯函数、可单测），这里只做 DOM 事件绑定与优先级。
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { EditorContext } from './hooks/useEditor'
import { createEditorStore, type EditorStore, type EditorStoreOptions } from './session/store'
import { AppShell } from './components/AppShell'
import { resolveShortcut, toKeyEventLike } from './keys/keymap'
import { applyShortcut } from './shortcuts'
import { initFromTemplateCommand } from './commands/builders'
import type { EditorPorts } from './ports'

export { applyShortcut }

export interface EditorAppProps {
  ports: EditorPorts
  initial?: EditorStoreOptions['initial']
  onReady?: (store: EditorStore) => void
}

export function EditorApp({ ports, initial, onReady }: EditorAppProps): ReactNode {
  const storeRef = useRef<EditorStore | null>(null)
  if (!storeRef.current) {
    storeRef.current = createEditorStore(initial ? { ports, initial } : { ports })
  }
  const store = storeRef.current

  useEffect(() => {
    onReady?.(store)
    store.refreshChecks()
    return () => store.dispose()
  }, [onReady, store])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const like = toKeyEventLike(event)
      const intent = resolveShortcut(like)
      if (!intent) return
      // 焦点在文本输入时，除 Escape 外一律不抢；Escape 也交给控件自己（退出编辑态）。
      if (like.inTextInput && intent.id === 'escape') return
      if (intent.preventDefault) event.preventDefault()
      applyShortcut(store, intent.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store])

  return (
    <EditorContext.Provider value={store}>
      <AppShell
        onFitView={() => store.fitToSelection()}
        onNewFromTemplate={(templateId) => store.run([initFromTemplateCommand(templateId)], '新建模板')}
      />
    </EditorContext.Provider>
  )
}
