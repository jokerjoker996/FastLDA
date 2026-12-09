import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import type { AiUsageHistoryEntry, AiUsageHistoryQuery } from '../ports'
import { formatCny, formatTokens, summarizeModelUsage, type ModelUsageEntry } from '../session/usageSummary'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'
import { UsageReport } from './UsageDialog'

function dayBoundary(value: string, end: boolean): number | undefined {
  if (!value) return undefined
  const timestamp = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}`).getTime()
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function SessionUsageRows({ entries }: { entries: readonly AiUsageHistoryEntry[] }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const rows = useMemo(() => {
    const grouped = new Map<string, ModelUsageEntry[]>()
    for (const entry of entries) {
      const items = grouped.get(entry.sessionId) ?? []
      items.push(entry)
      grouped.set(entry.sessionId, items)
    }
    return [...grouped.entries()].map(([sessionId, items]) => ({ sessionId, summary: summarizeModelUsage(items) }))
      .sort((a, b) => b.summary.modelCalls - a.summary.modelCalls || a.sessionId.localeCompare(b.sessionId))
  }, [entries])
  if (!rows.length) return null
  return (
    <section aria-label="按会话汇总" style={{ marginBottom: 18 }}>
      <h2 style={{ margin: '0 0 10px', font: FONT.panelTitle }}>按会话汇总</h2>
      <div role="table" aria-label="历史用量按会话分项" style={{ overflow: 'hidden', border: `1px solid ${COLORS.border}`, borderRadius: 9 }}>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 70px 110px 110px', gap: 8, padding: '9px 12px', background: COLORS.panelAlt, color: COLORS.textDim, font: FONT.aux }}><span>会话</span><span>调用</span><span style={{ textAlign: 'right' }}>输入 Token</span><span style={{ textAlign: 'right' }}>费用</span></div>
        {rows.map(({ sessionId, summary }) => {
          const title = sessionId === snap.ai.sessionId ? snap.ai.sessionTitle : snap.ai.sessions.find(item => item.id === sessionId)?.title
          return <div role="row" key={sessionId} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 70px 110px 110px', gap: 8, alignItems: 'center', padding: '10px 12px', borderTop: `1px solid ${COLORS.border}` }}>
            <span style={{ minWidth: 0 }}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: COLORS.text }}>{title ?? sessionId}</span><code style={{ color: COLORS.textFaint, font: FONT.aux }}>{sessionId}</code></span>
            <span style={{ font: FONT.numeric }}>{summary.modelCalls}</span>
            <span style={{ font: FONT.numeric, textAlign: 'right' }}>{formatTokens(summary.promptTokens)}</span>
            <span style={{ font: FONT.numeric, textAlign: 'right', color: summary.totalCny !== null ? COLORS.text : COLORS.textDim }}>{summary.totalCny !== null ? `¥${formatCny(summary.totalCny)}` : summary.knownCny > 0 ? `部分 ¥${formatCny(summary.knownCny)}` : '未报告'}</span>
          </div>
        })}
      </div>
      <div style={{ marginTop: 6, color: COLORS.textFaint, font: FONT.aux }}>没有本地会话标题的记录只显示会话 ID；标题不参与历史接口传输。</div>
    </section>
  )
}

export function UsageHistorySettings(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const history = snap.ai.usageHistory
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [busy, setBusy] = useState(false)
  const summary = useMemo(() => summarizeModelUsage(history?.entries ?? []), [history])
  const sessionOptions = useMemo(() => [...new Set([
    ...snap.ai.sessions.map(item => item.id),
    ...(history?.entries.map(item => item.sessionId) ?? []),
  ])].sort(), [snap.ai.sessions, history])

  const refresh = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const query: AiUsageHistoryQuery = {
      ...(dayBoundary(from, false) !== undefined ? { fromMs: dayBoundary(from, false) } : {}),
      ...(dayBoundary(to, true) !== undefined ? { toMs: dayBoundary(to, true) } : {}),
      ...(sessionId ? { sessionId } : {}),
    }
    try { await store.refreshAiUsageHistory(query) } finally { setBusy(false) }
  }
  useEffect(() => { void store.refreshAiUsageHistory() }, [store])

  const coverage = history?.coverage
  return (
    <section aria-label="历史总用量" style={{ display: 'flex', flexDirection: 'column', gap: SPACE.lg }}>
      <header>
        <h1 style={{ margin: 0, color: COLORS.text, font: FONT.title }}>历史总用量</h1>
        <p style={{ margin: '6px 0 0', color: COLORS.textDim, lineHeight: 1.6 }}>合并主进程实时账本与全部已保存会话，按唯一模型调用 ID 去重；不是只统计当前会话最近 60 条活动。</p>
      </header>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(130px, 1fr))', gap: SPACE.md, padding: SPACE.lg, border: `1px solid ${COLORS.border}`, borderRadius: 9, background: COLORS.panelAlt }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, color: COLORS.textDim, font: FONT.aux }}>开始日期<input aria-label="历史用量开始日期" type="date" value={from} onChange={event => setFrom(event.target.value)} style={{ minHeight: 30, border: `1px solid ${COLORS.border}`, borderRadius: 5, background: COLORS.panel, color: COLORS.text, padding: 5 }} /></label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, color: COLORS.textDim, font: FONT.aux }}>结束日期<input aria-label="历史用量结束日期" type="date" value={to} onChange={event => setTo(event.target.value)} style={{ minHeight: 30, border: `1px solid ${COLORS.border}`, borderRadius: 5, background: COLORS.panel, color: COLORS.text, padding: 5 }} /></label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, color: COLORS.textDim, font: FONT.aux }}>会话筛选<select aria-label="历史用量会话筛选" value={sessionId} onChange={event => setSessionId(event.target.value)} style={{ minHeight: 32, border: `1px solid ${COLORS.border}`, borderRadius: 5, background: COLORS.panel, color: COLORS.text, padding: 5 }}><option value="">全部会话</option>{sessionOptions.map(id => <option key={id} value={id}>{snap.ai.sessions.find(item => item.id === id)?.title ?? id}</option>)}</select></label>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: SPACE.sm }}><Btn label={busy ? '读取中…' : '应用筛选'} tone="accent" disabled={busy || !store.ports.ai?.getUsageHistory} onClick={() => void refresh()} /><Btn label="清除" subtle disabled={busy || !from && !to && !sessionId} onClick={() => { setFrom(''); setTo(''); setSessionId(''); if (!busy) { setBusy(true); void store.refreshAiUsageHistory().finally(() => setBusy(false)) } }} /></div>
      </div>

      {coverage ? <section aria-label="历史覆盖范围" style={{ padding: SPACE.lg, borderLeft: `3px solid ${COLORS.accent}`, borderRadius: 6, background: COLORS.accentDim, color: COLORS.textDim, lineHeight: 1.65 }}>
        <strong style={{ color: COLORS.text }}>覆盖范围</strong>：账本 {coverage.ledgerRecordCount} 条，合并后 {coverage.recordCount} 条唯一记录，涉及 {coverage.sessionCount} 个会话；已扫描 {coverage.savedSessionsScanned} 个本地会话文件。
        <div>记录时间：{coverage.firstRecordedAtMs === null ? '暂无' : new Date(coverage.firstRecordedAtMs).toLocaleString()} 至 {coverage.lastRecordedAtMs === null ? '暂无' : new Date(coverage.lastRecordedAtMs).toLocaleString()}。</div>
        <div>旧版本未落账、未保存或已经截断的调用无法补回；本页不冒充服务商完整账单。{coverage.legacyActivityLimitSessions ? ` 有 ${coverage.legacyActivityLimitSessions} 个会话达到 60 条活动上限，更早记录可能缺失。` : ''}</div>
        {coverage.corruptedRecords || coverage.corruptedSessions ? <div style={{ color: COLORS.warning }}>已排除 {coverage.corruptedRecords} 条损坏用量记录和 {coverage.corruptedSessions} 个损坏会话文件，未计入汇总。</div> : null}
      </section> : <div style={{ padding: SPACE.lg, color: COLORS.textDim }}>{store.ports.ai?.getUsageHistory ? '正在读取独立历史账本…' : '当前环境未提供历史用量接口。'}</div>}

      {history ? <><SessionUsageRows entries={history.entries} /><UsageReport summary={summary} /></> : null}
      <div style={{ color: COLORS.textFaint, font: FONT.aux, lineHeight: 1.6 }}>Token 或价格未由服务商返回时显示“未报告”或“部分”；缺失值不按 0 计入完整总量。估算费用不等于实际扣款。</div>
    </section>
  )
}
