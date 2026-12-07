import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import type { AiAgentState, AiSessionSummary } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { AiPanel } from './AiPanel'
import { Btn, Empty } from './common'

/** 搜索只读摘要；排序不修改端口返回的原数组。 */
export function filterAgentSessions(sessions: readonly AiSessionSummary[], query: string): AiSessionSummary[] {
  const needle = query.trim().toLocaleLowerCase()
  return sessions
    .filter(session => !needle || [session.title, session.id, session.project, session.task]
      .some(value => value?.toLocaleLowerCase().includes(needle)))
    .slice()
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
      || b.updatedAtMs - a.updatedAtMs
      || a.title.localeCompare(b.title)
      || a.id.localeCompare(b.id))
}

export function AgentWorkspace(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [query, setQuery] = useState('')
  const [managementSessionId, setManagementSessionId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null)
  const [managementBusy, setManagementBusy] = useState(false)
  const sessions = useMemo(() => filterAgentSessions(snap.ai.sessions, query), [snap.ai.sessions, query])
  const ai = store.ports.ai
  const canPin = Boolean(ai?.setSessionPinned)
  const canRename = Boolean(ai?.renameSession)
  const canDelete = Boolean(ai?.deleteSession)
  const currentCheckpoints = snap.ai.currentRunId
    ? snap.ai.checkpoints.filter(item => item.runId === snap.ai.currentRunId)
    : []

  useEffect(() => { void store.refreshAiSessions() }, [store])
  useEffect(() => { void store.refreshAiAgents() }, [store, snap.ai.sessionId])
  useEffect(() => {
    if (snap.ai.currentRunId) void store.refreshAiCheckpoints(snap.ai.currentRunId)
  }, [store, snap.ai.currentRunId])

  const runManagement = async (operation: () => Promise<boolean>): Promise<boolean> => {
    if (managementBusy) return false
    setManagementBusy(true)
    try { return await operation() } finally { setManagementBusy(false) }
  }
  const rename = async (event: FormEvent, id: string): Promise<void> => {
    event.preventDefault()
    const title = renameValue.trim()
    if (!title) return
    if (await runManagement(() => store.renameAiSession(id, title))) {
      setRenamingId(null)
      setManagementSessionId(null)
    }
  }
  const remove = async (id: string): Promise<void> => {
    if (deleteConfirmationId !== id) {
      setDeleteConfirmationId(id)
      return
    }
    if (await runManagement(() => store.deleteAiSession(id))) {
      setDeleteConfirmationId(null)
      setManagementSessionId(null)
    }
  }

  return (
    <main aria-label="Agent 会话工作台" style={{ display: 'flex', flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden', background: COLORS.bg }}>
      <aside aria-label="会话列表" style={{ display: 'flex', flexDirection: 'column', flex: '0 1 280px', width: 280, minWidth: 220, minHeight: 0, background: COLORS.panel, borderRight: `1px solid ${COLORS.border}` }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: SPACE.lg, borderBottom: `1px solid ${COLORS.border}` }}>
          <strong style={{ font: FONT.panelTitle }}>会话</strong>
          <Btn label="＋ 新建" tone="accent" onClick={() => {
            store.clearAiConversation()
            setManagementSessionId(null)
            setRenamingId(null)
            setDeleteConfirmationId(null)
          }} />
        </header>
        <div style={{ padding: SPACE.md, borderBottom: `1px solid ${COLORS.border}` }}>
          <input aria-label="搜索会话" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索会话" style={{ boxSizing: 'border-box', width: '100%', height: 30, padding: `0 ${SPACE.md}px`, border: `1px solid ${COLORS.border}`, borderRadius: 6, outline: 'none', background: COLORS.panelAlt, color: COLORS.text, font: FONT.body }} />
        </div>
        <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: SPACE.sm }}>
          {sessions.map(session => {
            const current = session.id === snap.ai.sessionId
            const managed = managementSessionId === session.id
            return (
              <article key={session.id} aria-current={current ? 'page' : undefined} style={{ marginBottom: SPACE.xs, border: `1px solid ${current ? COLORS.accent : 'transparent'}`, borderLeft: `3px solid ${current ? COLORS.accent : 'transparent'}`, borderRadius: 6, background: current ? COLORS.accentDim : 'transparent' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.xs }}>
                  <button type="button" title={`打开 ${session.title}`} onClick={() => void store.loadAiSession(session.id)} style={{ flex: 1, minWidth: 0, padding: SPACE.md, border: 0, background: 'transparent', textAlign: 'left', cursor: 'pointer', color: COLORS.text }}>
                    <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', font: FONT.body, fontWeight: current || session.pinned ? 600 : 400 }}>{session.pinned ? '◆ ' : ''}{session.title}</span>
                    <span style={{ display: 'block', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: COLORS.textDim, font: FONT.aux }}>{[session.project, session.task, `${session.messageCount} 条消息`].filter(Boolean).join(' · ')}</span>
                  </button>
                  {canPin || canRename || canDelete ? <Btn label="⋯" subtle title="管理会话" active={managed} onClick={() => {
                    setManagementSessionId(managed ? null : session.id)
                    setRenamingId(null)
                    setDeleteConfirmationId(null)
                  }} /> : null}
                </div>
                {managed ? (
                  <div style={{ padding: `0 ${SPACE.md}px ${SPACE.md}px`, borderTop: `1px solid ${COLORS.border}` }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: SPACE.xs, paddingTop: SPACE.xs }}>
                      {canPin ? <Btn label={session.pinned ? '取消置顶' : '置顶'} subtle disabled={managementBusy} onClick={() => void runManagement(() => store.setAiSessionPinned(session.id, !session.pinned))} /> : null}
                      {canRename ? <Btn label="重命名" subtle disabled={managementBusy} onClick={() => { setRenamingId(session.id); setRenameValue(session.title); setDeleteConfirmationId(null) }} /> : null}
                      {canDelete ? <Btn label={deleteConfirmationId === session.id ? '确认删除' : '删除'} subtle tone="danger" disabled={managementBusy} onClick={() => void remove(session.id)} /> : null}
                      {deleteConfirmationId === session.id ? <Btn label="取消" subtle onClick={() => setDeleteConfirmationId(null)} /> : null}
                    </div>
                    {renamingId === session.id ? (
                      <form onSubmit={event => void rename(event, session.id)} style={{ display: 'flex', gap: SPACE.xs, marginTop: SPACE.sm }}>
                        <input aria-label={`重命名 ${session.title}`} autoFocus value={renameValue} onChange={event => setRenameValue(event.target.value)} style={{ flex: 1, minWidth: 0, border: `1px solid ${COLORS.borderStrong}`, borderRadius: 4, padding: SPACE.sm, color: COLORS.text, font: FONT.body }} />
                        <button type="submit" disabled={managementBusy || !renameValue.trim()} style={{ border: 0, borderRadius: 4, padding: `0 ${SPACE.md}px`, background: 'transparent', color: COLORS.accent, font: FONT.body, cursor: managementBusy || !renameValue.trim() ? 'default' : 'pointer', opacity: managementBusy || !renameValue.trim() ? 0.55 : 1 }}>保存</button>
                      </form>
                    ) : null}
                  </div>
                ) : null}
              </article>
            )
          })}
          {!sessions.length ? <Empty text={!ai?.listSessions ? '会话列表不可用' : query.trim() ? '没有匹配的会话' : '暂无已保存会话'} /> : null}
        </div>
      </aside>

      <section aria-label="当前 Agent 会话" style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 320, minHeight: 0, background: COLORS.panel }}>
        <AiPanel presentation="workspace" />
      </section>

      <aside aria-label="当前工作与产物" style={{ display: 'flex', flexDirection: 'column', flex: '0 1 300px', width: 300, minWidth: 220, minHeight: 0, background: COLORS.panel, borderLeft: `1px solid ${COLORS.border}` }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: SPACE.lg, borderBottom: `1px solid ${COLORS.border}` }}>
          <strong style={{ font: FONT.panelTitle }}>工作与产物</strong>
          <Btn label="帮助" subtle onClick={() => store.toggleHelp(null)} />
        </header>
        <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: SPACE.md }}>
          {snap.ai.currentPlan ? <SummarySection title="当前计划"><strong>{snap.ai.currentPlan.title}</strong><ol style={{ margin: `${SPACE.sm}px 0 0`, paddingLeft: 18, lineHeight: 1.6 }}>{snap.ai.currentPlan.steps.map(step => <li key={step}>{step}</li>)}</ol></SummarySection> : null}
          {snap.ai.activities.length ? <SummarySection title="活动">{snap.ai.activities.slice(-6).reverse().map(activity => <SummaryRow key={activity.id} title={activity.summary} meta={activity.toolName} tone={activity.status === 'error' ? 'error' : activity.status === 'running' ? 'accent' : 'default'} />)}</SummarySection> : null}
          {snap.ai.attachments.length ? <SummarySection title="附件">{snap.ai.attachments.map(attachment => <SummaryRow key={attachment.id} title={attachment.title} meta={attachment.summary} />)}</SummarySection> : null}
          {currentCheckpoints.length ? <SummarySection title="检查点">{currentCheckpoints.slice(-6).reverse().map(item => <SummaryRow key={item.id} title={item.path} meta={`${item.operation} · +${item.additions} / −${item.deletions}`} />)}</SummarySection> : null}
          {snap.ai.agents.length ? <SummarySection title="子任务">{snap.ai.agents.map(agent => <AgentSummary key={agent.id} agent={agent} />)}</SummarySection> : null}
          {!snap.ai.currentPlan && !snap.ai.activities.length && !snap.ai.attachments.length && !currentCheckpoints.length && !snap.ai.agents.length ? <Empty text="暂无计划、活动或产物" /> : null}
        </div>
      </aside>
    </main>
  )
}

function SummarySection({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return <section aria-label={title} style={{ marginBottom: SPACE.md, padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 7, background: COLORS.panel, color: COLORS.text, font: FONT.body, overflowWrap: 'anywhere' }}><h2 style={{ margin: `0 0 ${SPACE.sm}px`, color: COLORS.textDim, font: FONT.panelTitle }}>{title}</h2>{children}</section>
}

function SummaryRow({ title, meta, tone = 'default' }: { title: string; meta?: string; tone?: 'default' | 'accent' | 'error' }): ReactNode {
  return <div style={{ padding: `${SPACE.sm}px 0`, borderTop: `1px solid ${COLORS.border}` }}><div style={{ color: tone === 'error' ? COLORS.error : tone === 'accent' ? COLORS.accent : COLORS.text }}>{title}</div>{meta ? <div style={{ marginTop: 2, color: COLORS.textDim, font: FONT.aux, whiteSpace: 'pre-wrap' }}>{meta}</div> : null}</div>
}

const agentRoleLabels = { modeling: '建模', solver: '求解', analysis: '分析' }
const agentStatusLabels = { queued: '等待', running: '运行中', completed: '完成', failed: '失败', cancelled: '已取消' }
function AgentSummary({ agent }: { agent: AiAgentState }): ReactNode {
  return <SummaryRow title={`${agentRoleLabels[agent.role]} · ${agentStatusLabels[agent.status]} · ${agent.task}`} meta={(agent.error ?? agent.result) || undefined} tone={agent.status === 'failed' ? 'error' : agent.status === 'running' ? 'accent' : 'default'} />
}
