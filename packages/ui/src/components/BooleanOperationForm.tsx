import { useState, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { createCommand, deleteCommands } from '../commands/builders'
import { Btn } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'

export function BooleanOperationForm({ operation, onClose }: { operation: 'union' | 'subtract'; onClose: () => void }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [keepSources, setKeepSources] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const title = operation === 'union' ? '布尔并集' : '布尔减集'

  const execute = async (): Promise<void> => {
    const port = store.ports.booleanGeometry
    if (!port || busy) {
      setError('当前环境无法执行布尔运算')
      return
    }
    setBusy(true)
    setError('')
    try {
      const before = new Set(Object.keys(snap.document.components))
      const output = await port.evaluate(snap.document, snap.selection, operation)
      const baseName = snap.document.components[snap.selection[0] ?? '']?.name ?? '部件'
      const created = createCommand({
        parentId: null,
        type: 'misc',
        name: operation === 'union' ? `${snap.selection.length} 组部件并集` : `${baseName} 减集`,
        params: { 布尔运算: operation === 'union' ? '并集' : '减集' },
      })
      created.payload['mesh'] = output.mesh
      created.payload['tags'] = ['boolean-result']
      const commands = [created]
      if (!keepSources) commands.push(...deleteCommands(output.sourceIds, 'subtree'))
      const result = store.run(commands, title)
      if (!result?.ok) {
        setError(result?.error?.message ?? '布尔结果未能写入设计')
        return
      }
      const createdId = Object.keys(store.getSnapshot().document.components).find(id => !before.has(id))
      if (createdId) store.select([createdId])
      onClose()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '布尔运算失败，设计未修改')
    } finally {
      setBusy(false)
    }
  }

  return <div style={{ minWidth: 280, padding: SPACE.md, display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
    <div style={{ font: FONT.panelTitle, color: COLORS.text }}>{title}</div>
    <div style={{ font: FONT.body, color: COLORS.textDim }}>{snap.selection.length} 个选定部件</div>
    <label style={{ font: FONT.body, color: COLORS.textDim }}>
      <input type="checkbox" checked={keepSources} onChange={event => setKeepSources(event.target.checked)} disabled={busy} /> 保留原部件
    </label>
    {error ? <div style={{ color: COLORS.error, font: FONT.body }}>{error}</div> : null}
    <div style={{ display: 'flex', gap: SPACE.sm, justifyContent: 'flex-end' }}>
      <Btn label="取消" onClick={onClose} disabled={busy} />
      <Btn label={busy ? '计算中…' : '执行'} tone="accent" onClick={() => void execute()} disabled={busy} />
    </div>
  </div>
}
