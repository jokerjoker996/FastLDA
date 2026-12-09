import { useState, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'

export function FairingForm({ onClose }: { onClose: () => void }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [radiusText, setRadiusText] = useState('5')
  const [radiusEndText, setRadiusEndText] = useState('')
  const [edgePolicy, setEdgePolicy] = useState<'junction' | 'all_supported'>('junction')
  const [keepSources, setKeepSources] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const first = snap.document.components[snap.selection[0] ?? '']
  const second = snap.document.components[snap.selection[1] ?? '']

  const execute = async (): Promise<void> => {
    const start = Number(radiusText)
    const end = radiusEndText.trim() ? Number(radiusEndText) : start
    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= 0) {
      setError('请输入大于 0 的圆角半径（mm）')
      return
    }
    setBusy(true)
    setError('')
    try {
      const accepted = await store.previewFuseFillet({
        sourceA: snap.selection[0]!, sourceB: snap.selection[1]!,
        radius: start === end ? start : { start, end }, edgePolicy,
        sourcePolicy: keepSources ? 'preserve' : 'consume',
      })
      if (accepted) onClose()
      else setError(store.getSnapshot().ai.message ?? '融合未通过验收，正式设计未修改')
    } finally { setBusy(false) }
  }

  return <div style={{ minWidth: 300, padding: SPACE.md, display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
    <div style={{ font: FONT.panelTitle, color: COLORS.text }}>两部件光顺融合</div>
    <div style={{ font: FONT.body, color: COLORS.textDim }}>{first?.name ?? '未知'} ＋ {second?.name ?? '未知'}</div>
    <div style={{ font: FONT.aux, color: COLORS.textFaint }}>支持椭球机身与圆截面机臂；先预览验收，再应用，可撤销。</div>
    <label style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', alignItems: 'center', gap: SPACE.sm, font: FONT.body, color: COLORS.textDim }}>
      接合边策略
      <select aria-label="接合边策略" value={edgePolicy} onChange={event => setEdgePolicy(event.target.value as 'junction' | 'all_supported')} disabled={busy} style={{ padding: 4 }}>
        <option value="junction">仅接合边（推荐）</option>
        <option value="all_supported">全部支持边</option>
      </select>
    </label>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: SPACE.sm }}>
      <label style={{ font: FONT.body, color: COLORS.textDim }}>起始半径 mm
        <input aria-label="起始圆角半径" value={radiusText} onChange={event => setRadiusText(event.target.value)} disabled={busy} style={{ boxSizing: 'border-box', width: '100%', marginTop: 3, padding: 4 }} />
      </label>
      <label style={{ font: FONT.body, color: COLORS.textDim }}>末端半径（可选）
        <input aria-label="末端圆角半径" value={radiusEndText} onChange={event => setRadiusEndText(event.target.value)} disabled={busy} placeholder="与起始相同" style={{ boxSizing: 'border-box', width: '100%', marginTop: 3, padding: 4 }} />
      </label>
    </div>
    <label style={{ font: FONT.body, color: COLORS.textDim }}>
      <input type="checkbox" checked={keepSources} onChange={event => setKeepSources(event.target.checked)} disabled={busy} /> 保留源部件（重复质量／气动排除尚未实现）
    </label>
    {error ? <div role="alert" style={{ color: COLORS.error, font: FONT.body, whiteSpace: 'pre-wrap' }}>{error}</div> : null}
    <div style={{ display: 'flex', gap: SPACE.sm, justifyContent: 'flex-end' }}>
      <Btn label="取消" onClick={onClose} disabled={busy} />
      <Btn label={busy ? '计算中…' : '预览并应用'} tone="accent" onClick={() => void execute()} disabled={busy} />
    </div>
  </div>
}
