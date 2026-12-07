import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import type { AiMemoryRecord } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn, Empty } from './common'

const kindLabels: Record<AiMemoryRecord['kind'], string> = { preference: '偏好', fact: '事实', instruction: '指令', episode: '回合摘要' }
const verificationLabels: Record<AiMemoryRecord['verification'], string> = { 'user-confirmed': '用户确认', 'tool-verified': '工具验证', unverified: '未验证' }
const inputStyle: CSSProperties = { boxSizing: 'border-box', width: '100%', minHeight: 32, padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 6, background: COLORS.panel, color: COLORS.text, font: FONT.body }

export function MemorySettings(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [kind, setKind] = useState<'preference' | 'fact' | 'instruction'>('preference')
  const [text, setText] = useState('')
  const [tags, setTags] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [stats, setStats] = useState<{ active: number; archived: number; corrupted: number } | null>(null)

  useEffect(() => {
    void store.refreshMemories()
    void store.refreshMemorySettings()
    void store.ports.ai?.memoryStats?.().then(setStats)
  }, [store])
  const search = (event: FormEvent): void => { event.preventDefault(); void store.refreshMemories(query) }
  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!text.trim()) return
    const saved = await store.rememberUserMemory({ kind, text, tags: tags.split(/[,，]/).map(item => item.trim()).filter(Boolean) })
    if (saved) { setAdding(false); setText(''); setTags('') }
  }

  return (
    <section aria-label="长期记忆设置" style={{ display: 'flex', flexDirection: 'column', gap: SPACE.lg }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <strong style={{ font: FONT.panelTitle }}>长期记忆</strong>
        <div style={{ display: 'flex', gap: SPACE.xs }}><Btn label="说明" subtle onClick={() => store.toggleHelp('help/ai/memory')} /><Btn label={adding ? '取消' : '＋ 新增'} subtle active={adding} onClick={() => setAdding(!adding)} /></div>
      </div>

      <div style={{ display: 'grid', gap: SPACE.sm, paddingBottom: SPACE.md, borderBottom: `1px solid ${COLORS.border}` }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm }}><input type="checkbox" aria-label="启用长期记忆" checked={snap.ai.memorySettings.enabled} onChange={event => void store.updateMemorySettings({ enabled: event.target.checked })} />使用长期记忆</label>
        <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm }}><input type="checkbox" aria-label="启用回合摘要" checked={snap.ai.memorySettings.includeEpisodes} onChange={event => void store.updateMemorySettings({ includeEpisodes: event.target.checked })} />允许召回回合摘要</label>
      </div>

      {adding ? (
        <form onSubmit={event => void add(event)} style={{ display: 'grid', gap: SPACE.sm, paddingBottom: SPACE.md, borderBottom: `1px solid ${COLORS.border}` }}>
          <select aria-label="记忆类型" value={kind} onChange={event => setKind(event.target.value as typeof kind)} style={inputStyle}><option value="preference">偏好</option><option value="fact">事实</option><option value="instruction">指令</option></select>
          <textarea aria-label="新记忆内容" rows={3} value={text} onChange={event => setText(event.target.value)} placeholder="要记住的内容" style={{ ...inputStyle, resize: 'vertical' }} />
          <input aria-label="记忆标签" value={tags} onChange={event => setTags(event.target.value)} placeholder="标签，以逗号分隔（可选）" style={inputStyle} />
          <div><button type="submit" disabled={!text.trim()} style={{ minHeight: 28, border: 0, borderRadius: 5, padding: `0 ${SPACE.lg}px`, background: COLORS.accent, color: '#fff', font: FONT.body, cursor: text.trim() ? 'pointer' : 'default', opacity: text.trim() ? 1 : 0.55 }}>保存记忆</button></div>
        </form>
      ) : null}

      <form onSubmit={search} style={{ display: 'flex', gap: SPACE.sm }}>
        <input aria-label="搜索记忆" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索记忆" style={inputStyle} />
        <Btn label="搜索" onClick={() => void store.refreshMemories(query)} />
        {query ? <Btn label="清除" subtle onClick={() => { setQuery(''); void store.refreshMemories() }} /> : null}
      </form>

      {stats?.corrupted ? <div role="status" style={{ color: COLORS.warning }}>有 {stats.corrupted} 条损坏记录未加载</div> : null}
      <div style={{ borderTop: `1px solid ${COLORS.border}` }}>
        {snap.ai.memories.map(record => (
          <article key={record.id} style={{ padding: `${SPACE.md}px 0`, borderBottom: `1px solid ${COLORS.border}` }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: SPACE.md }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ color: record.status === 'archived' ? COLORS.textFaint : COLORS.text, font: FONT.body, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.pinned ? '◆ ' : ''}{record.text}</div>
                <div style={{ marginTop: 3, color: COLORS.textDim, font: FONT.aux }}>{kindLabels[record.kind]} · {verificationLabels[record.verification]} · 使用 {record.useCount} 次{record.status === 'archived' ? ' · 已归档' : ''}</div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: SPACE.xs }}>
                <Btn label={record.pinned ? '取消置顶' : '置顶'} subtle onClick={() => void store.setMemoryPinned(record.id, !record.pinned)} />
                <Btn label="编辑" subtle onClick={() => { setEditingId(editingId === record.id ? null : record.id); setEditText(record.text) }} />
                <Btn label={record.status === 'archived' ? '恢复' : '归档'} subtle onClick={() => void store.setMemoryArchived(record.id, record.status !== 'archived')} />
                <Btn label={deletingId === record.id ? '确认删除' : '删除'} subtle tone="danger" onClick={() => {
                  if (deletingId !== record.id) { setDeletingId(record.id); return }
                  void store.deleteUserMemory(record.id).then(() => setDeletingId(null))
                }} />
              </div>
            </div>
            {editingId === record.id ? (
              <div style={{ display: 'grid', gap: SPACE.sm, marginTop: SPACE.sm }}>
                <textarea aria-label={`编辑记忆 ${record.id}`} rows={3} value={editText} onChange={event => setEditText(event.target.value)} style={{ ...inputStyle, resize: 'vertical' }} />
                <div><Btn label="保存修改" tone="accent" disabled={!editText.trim()} onClick={() => void store.editUserMemory(record.id, editText).then(saved => { if (saved) setEditingId(null) })} /></div>
              </div>
            ) : null}
          </article>
        ))}
      </div>
      {!snap.ai.memories.length ? <Empty text={query ? '没有匹配的记忆' : '暂无长期记忆'} /> : null}
    </section>
  )
}
