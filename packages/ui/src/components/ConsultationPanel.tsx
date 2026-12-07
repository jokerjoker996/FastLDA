import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import type { AiConsultRecord } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn, Empty } from './common'

const statusLabels: Record<AiConsultRecord['status'], string> = { pending: '等待', running: '执行中', answered: '已答复', failed: '失败', cancelled: '已取消' }

/** 只呈现真实关联记录；目标回合的说明和边界统一在帮助菜单。 */
export function ConsultationPanel({ onClose }: { onClose: () => void }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const currentId = snap.ai.sessionId
  const targets = snap.ai.sessions.filter(session => session.id !== currentId)
  const [toSessionId, setToSessionId] = useState('')
  const [query, setQuery] = useState('')
  const target = targets.some(item => item.id === toSessionId) ? toSessionId : (targets[0]?.id ?? '')
  const disabled = snap.ai.consultBusy || snap.ai.busy || Boolean(snap.ai.pendingApproval)

  useEffect(() => { void store.refreshAiConsultations() }, [store, currentId])
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!target || !query.trim() || disabled) return
    const result = await store.consultAiSession(target, query)
    if (result?.status === 'answered') setQuery('')
  }

  return (
    <section aria-label="跨会话咨询" style={{ flex: '0 0 auto', maxHeight: '55%', display: 'flex', flexDirection: 'column', borderBottom: `1px solid ${COLORS.border}`, background: COLORS.panel }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `${SPACE.sm}px ${SPACE.md}px` }}>
        <strong style={{ font: FONT.panelTitle }}>咨询会话</strong>
        <div style={{ display: 'flex', gap: SPACE.xs }}><Btn label="说明" subtle onClick={() => store.toggleHelp('help/ai/consultations')} /><Btn label="关闭" subtle onClick={onClose} /></div>
      </header>
      <div style={{ overflowY: 'auto', padding: `0 ${SPACE.md}px ${SPACE.md}px` }}>
        <form onSubmit={event => void submit(event)} style={{ display: 'grid', gap: SPACE.sm }}>
          <select aria-label="目标会话" value={target} disabled={disabled || !targets.length} onChange={event => setToSessionId(event.target.value)} style={{ width: '100%', minHeight: 32, border: `1px solid ${COLORS.border}`, borderRadius: 6, padding: `0 ${SPACE.sm}px`, color: COLORS.text, background: COLORS.panelAlt, font: FONT.body }}>
            {targets.length ? targets.map(session => <option key={session.id} value={session.id}>{session.title}</option>) : <option value="">暂无其他会话</option>}
          </select>
          <textarea aria-label="咨询问题" rows={2} value={query} disabled={disabled} onChange={event => setQuery(event.target.value)} placeholder="要向该会话咨询什么？" style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', border: `1px solid ${COLORS.border}`, borderRadius: 6, padding: SPACE.sm, color: COLORS.text, background: COLORS.panelAlt, font: FONT.body }} />
          <div><button type="submit" disabled={disabled || !target || !query.trim()} style={{ minHeight: 30, border: 0, borderRadius: 6, padding: `0 ${SPACE.lg}px`, background: COLORS.accent, color: '#fff', font: FONT.body, cursor: disabled || !target || !query.trim() ? 'default' : 'pointer', opacity: disabled || !target || !query.trim() ? 0.5 : 1 }}>{snap.ai.consultBusy ? '正在咨询…' : '发送咨询'}</button></div>
        </form>
        <div style={{ marginTop: SPACE.sm }}>
          {snap.ai.consultations.slice(0, 8).map(record => <ConsultRecord key={record.id} record={record} currentId={currentId} titleOf={id => snap.ai.sessions.find(session => session.id === id)?.title ?? id} busy={snap.ai.consultBusy} onCancel={id => void store.cancelAiConsultation(id)} onResume={id => void store.resumeAiConsultation(id)} />)}
          {!snap.ai.consultations.length ? <Empty text="暂无咨询记录" /> : null}
        </div>
      </div>
    </section>
  )
}

function ConsultRecord({ record, currentId, titleOf, busy, onCancel, onResume }: { record: AiConsultRecord; currentId: string; titleOf: (id: string) => string; busy: boolean; onCancel: (id: string) => void; onResume: (id: string) => void }): ReactNode {
  const active = record.status === 'pending' || record.status === 'running'
  const otherId = record.fromSessionId === currentId ? record.toSessionId : record.fromSessionId
  return (
    <details style={{ borderTop: `1px solid ${COLORS.border}`, padding: `${SPACE.sm}px 0` }}>
      <summary style={{ cursor: 'pointer', color: record.status === 'failed' ? COLORS.error : COLORS.text, font: FONT.body }}>{record.fromSessionId === currentId ? '咨询' : '来自'} {titleOf(otherId)} · {statusLabels[record.status]}</summary>
      <div style={{ paddingTop: SPACE.sm, font: FONT.body, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.query}</div>
      {record.response || record.error ? <div style={{ marginTop: SPACE.sm, padding: SPACE.sm, borderRadius: 5, background: COLORS.panelAlt, font: FONT.body, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.response ?? record.error}</div> : null}
      {active ? <div style={{ display: 'flex', gap: SPACE.xs, marginTop: SPACE.sm }}><Btn label="继续" subtle disabled={busy} onClick={() => onResume(record.id)} /><Btn label="取消" subtle tone="danger" onClick={() => onCancel(record.id)} /></div> : null}
    </details>
  )
}
