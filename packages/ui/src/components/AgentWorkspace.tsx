import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import type { AiAgentState, AiEvidenceSnapshot, AiSessionSummary } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { executionsFromActivities, executionsFromConsultations, executionsFromEvidence, formatCny, summarizeModelUsage } from '../session/usageSummary'
import { AiPanel } from './AiPanel'
import { ModelingTimeline } from './AgentActivity'
import { UsageDialog } from './UsageDialog'
import { Btn, Empty } from './common'

const numericStyle = { fontVariantNumeric: 'tabular-nums' } as const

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
  const [usageOpen, setUsageOpen] = useState(false)
  const closeUsage = useCallback(() => setUsageOpen(false), [])
  const helpUsage = useCallback(() => { setUsageOpen(false); store.toggleHelp('help/ai/usage-cost') }, [store])
  const sessions = useMemo(() => filterAgentSessions(snap.ai.sessions, query), [snap.ai.sessions, query])
  const usage = useMemo(() => summarizeModelUsage([
    ...executionsFromActivities(snap.ai.activities),
    ...executionsFromEvidence(snap.ai.evidence),
    ...executionsFromConsultations(snap.ai.consultations),
  ]), [snap.ai.activities, snap.ai.evidence, snap.ai.consultations])
  const ai = store.ports.ai
  const canPin = Boolean(ai?.setSessionPinned)
  const canRename = Boolean(ai?.renameSession)
  const canDelete = Boolean(ai?.deleteSession)
  const currentCheckpoints = snap.ai.currentRunId
    ? snap.ai.checkpoints.filter(item => item.runId === snap.ai.currentRunId)
    : []

  useEffect(() => { void store.refreshAiSessions() }, [store])
  useEffect(() => { void store.refreshAiAgents() }, [store, snap.ai.sessionId])
  useEffect(() => { void store.refreshAiEvidence() }, [store, snap.ai.sessionId, snap.ai.agents])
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
        <header style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md, padding: SPACE.lg, borderBottom: `1px solid ${COLORS.border}` }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong style={{ font: FONT.panelTitle }}>工作与产物</strong>
            <Btn label="帮助" subtle onClick={() => store.toggleHelp(null)} />
          </div>
          <button type="button" aria-label="当前会话用量卡片" title="查看当前会话的真实模型调用与估算费用" onClick={() => setUsageOpen(true)} style={{ width: '100%', boxSizing: 'border-box', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: SPACE.sm, padding: SPACE.lg, border: `1px solid ${COLORS.accentDim}`, borderRadius: 10, background: `linear-gradient(135deg, ${COLORS.panel} 0%, ${COLORS.accentDim} 100%)`, boxShadow: '0 4px 14px rgba(37,99,235,.08)', color: COLORS.text, textAlign: 'left', cursor: 'pointer' }}>
            <span style={{ color: COLORS.textDim, font: FONT.aux }}>当前会话用量</span>
            <span aria-hidden="true" style={{ color: COLORS.accent, font: FONT.aux }}>查看明细 ↗</span>
            <strong style={{ font: FONT.panelTitle, ...numericStyle }}>{usage.modelCalls} 次调用</strong>
            <strong style={{ font: FONT.panelTitle, ...numericStyle, color: usage.totalCny !== null ? COLORS.accent : COLORS.textDim }}>{usage.totalCny !== null ? `¥${formatCny(usage.totalCny)}` : usage.knownCny > 0 ? `部分 ¥${formatCny(usage.knownCny)}` : '费用未报告'}</strong>
          </button>
        </header>
        <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: SPACE.md }}>
          <ModelingTimeline activities={snap.ai.activities} />
          {snap.ai.currentPlan ? <SummarySection title="当前计划"><strong>{snap.ai.currentPlan.title}</strong><ol style={{ margin: `${SPACE.sm}px 0 0`, paddingLeft: 18, lineHeight: 1.6 }}>{snap.ai.currentPlan.steps.map(step => <li key={step}>{step}</li>)}</ol></SummarySection> : null}
          {snap.ai.activities.length ? <SummarySection title="活动">{snap.ai.activities.slice(-6).reverse().map(activity => <SummaryRow key={activity.id} title={activity.summary} meta={activity.toolName} tone={activity.status === 'error' ? 'error' : activity.status === 'running' ? 'accent' : 'default'} />)}</SummarySection> : null}
          {snap.ai.attachments.length ? <SummarySection title="附件">{snap.ai.attachments.map(attachment => <SummaryRow key={attachment.id} title={attachment.title} meta={attachment.summary} />)}</SummarySection> : null}
          {currentCheckpoints.length ? <SummarySection title="检查点">{currentCheckpoints.slice(-6).reverse().map(item => <SummaryRow key={item.id} title={item.path} meta={`${item.operation} · +${item.additions} / −${item.deletions}`} />)}</SummarySection> : null}
          {snap.ai.agents.length ? <SummarySection title="子任务">{snap.ai.agents.map(agent => <AgentSummary key={agent.id} agent={agent} />)}</SummarySection> : null}
          {snap.ai.evidence.graphs.length ? <SummarySection title="证据">{snap.ai.evidence.graphs.map(graph => <EvidenceGraph key={graph.id} graph={graph} artifacts={snap.ai.evidence.artifacts} />)}</SummarySection> : null}
          {!snap.ai.currentPlan && !snap.ai.activities.length && !snap.ai.attachments.length && !currentCheckpoints.length && !snap.ai.agents.length && !snap.ai.evidence.graphs.length && !usage.entries.length ? <Empty text="暂无计划、活动或产物" /> : null}
        </div>
      </aside>
      {usageOpen ? <UsageDialog summary={usage} onClose={closeUsage} onHelp={helpUsage} /> : null}
    </main>
  )
}

function SummarySection({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return <section aria-label={title} style={{ marginBottom: SPACE.md, padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 7, background: COLORS.panel, color: COLORS.text, font: FONT.body, overflowWrap: 'anywhere' }}><h2 style={{ margin: `0 0 ${SPACE.sm}px`, color: COLORS.textDim, font: FONT.panelTitle }}>{title}</h2>{children}</section>
}

function SummaryRow({ title, meta, tone = 'default' }: { title: string; meta?: string; tone?: 'default' | 'accent' | 'error' }): ReactNode {
  return <div style={{ padding: `${SPACE.sm}px 0`, borderTop: `1px solid ${COLORS.border}` }}><div style={{ color: tone === 'error' ? COLORS.error : tone === 'accent' ? COLORS.accent : COLORS.text }}>{title}</div>{meta ? <div style={{ marginTop: 2, color: COLORS.textDim, font: FONT.aux, whiteSpace: 'pre-wrap' }}>{meta}</div> : null}</div>
}

const evidenceRoleLabels = { mission: '任务', concept: '概念', modeling: '建模', solver: '求解', verifier: '验证', optimizer: '优化' }
const evidenceStatusLabels = { pending: '待处理', ready: '可执行', running: '运行中', 'waiting-approval': '待审批', completed: '已完成', failed: '失败', stale: '已失效', cancelled: '已取消' }
const evidenceGradeLabels = { measured: '实测', computed: '计算', literature: '文献', assumption: '假设', missing: '缺失' }

function EvidenceGraph({ graph, artifacts }: { graph: AiEvidenceSnapshot['graphs'][number]; artifacts: AiEvidenceSnapshot['artifacts'] }): ReactNode {
  return (
    <details style={{ borderTop: `1px solid ${COLORS.border}`, padding: `${SPACE.sm}px 0` }}>
      <summary style={{ cursor: 'pointer', font: FONT.body }}>{graph.nodes.length} 个节点 · 图版本 {graph.revision}</summary>
      {graph.nodes.map(node => {
        const outputs = node.outputRefs.map(id => artifacts.find(artifact => artifact.id === id)).filter(item => item !== undefined)
        const execution = node.execution ?? outputs.find(artifact => artifact.execution)?.execution
        const model = execution?.actualModel ? `响应 ${execution.actualModel}` : execution?.requestedModel ? `请求 ${execution.requestedModel} · 响应未报告` : '模型未报告'
        const usage = execution?.usage?.promptTokens !== null && execution?.usage?.promptTokens !== undefined ? ` · ${execution.usage.promptTokens} 输入` : ''
        return (
          <div key={node.id} style={{ padding: `${SPACE.sm}px 0`, borderTop: `1px solid ${COLORS.border}`, font: FONT.body, lineHeight: 1.55 }}>
            <strong>{evidenceRoleLabels[node.role]} · {evidenceStatusLabels[node.status]} · 第 {node.attempt} 次</strong>
            {execution ? <div>{model}{usage} · {execution.reasoningEffort ?? '默认档位'}</div> : null}
            {execution?.cost ? <div>{execution.cost.totalCny !== null ? `公开按量估算 ¥${formatCny(execution.cost.totalCny)}` : execution.cost.reason ?? '费用未知'}</div> : null}
            {outputs.length ? <div>{outputs.map(artifact => `${evidenceGradeLabels[artifact.evidence]} · ${artifact.producer.tool}@${artifact.producer.toolVersion} · ${artifact.contentHash.slice(0, 18)}…`).join('；')}</div> : null}
            {node.error ? <div style={{ color: COLORS.error }}>{node.error}</div> : null}
          </div>
        )
      })}
    </details>
  )
}

const agentRoleLabels = { modeling: '建模', solver: '求解', analysis: '分析' }
const agentStatusLabels = { queued: '等待', running: '运行中', completed: '完成', failed: '失败', cancelled: '已取消' }
function AgentSummary({ agent }: { agent: AiAgentState }): ReactNode {
  return <SummaryRow title={`${agentRoleLabels[agent.role]} · ${agentStatusLabels[agent.status]} · ${agent.task}`} meta={(agent.error ?? agent.result) || undefined} tone={agent.status === 'failed' ? 'error' : agent.status === 'running' ? 'accent' : 'default'} />
}
