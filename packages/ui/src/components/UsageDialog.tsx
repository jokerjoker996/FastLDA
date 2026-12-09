import { useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import type { ModelUsageEntry, SessionUsageSummary } from '../session/usageSummary'
import { buildCostTimeline, entryCostCny, formatCny, formatTokens } from '../session/usageSummary'
import { COLORS, FONT } from '../styles/tokens'
import { Btn } from './common'

export interface UsageDialogProps {
  summary: SessionUsageSummary
  onClose: () => void
  onHelp: () => void
  title?: string
  subtitle?: string
}

const sourceLabels: Record<ModelUsageEntry['source'], string> = { conversation: '对话', subagent: '子任务', consult: '会话咨询' }
const sectionTitle: CSSProperties = { margin: '22px 0 10px', font: FONT.panelTitle, color: COLORS.text }
const numeric: CSSProperties = { font: FONT.numeric, fontVariantNumeric: 'tabular-nums' }

export function UsageDialog({ summary, onClose, onHelp, title = '模型用量', subtitle = '当前会话 · 公开按量估算' }: UsageDialogProps): ReactNode {
  const closeRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey); previous?.focus() }
  }, [onClose])

  return (
    <div onMouseDown={event => { if (event.target === event.currentTarget) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 80, display: 'grid', placeItems: 'center', padding: 16, background: 'rgba(32,41,50,0.24)' }}>
      <section role="dialog" aria-modal="true" aria-label="模型用量与费用" style={{ width: 'min(720px, 100%)', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', borderRadius: 14, border: `1px solid ${COLORS.border}`, background: COLORS.panel, boxShadow: '0 20px 56px rgba(32,41,50,0.18)', color: COLORS.text, font: FONT.body }}>
        <header style={{ position: 'sticky', top: 0, zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: `1px solid ${COLORS.border}`, background: COLORS.panel }}>
          <div><div style={{ font: FONT.title }}>{title}</div><div style={{ marginTop: 2, color: COLORS.textDim }}>{subtitle}</div></div>
          <button ref={closeRef} type="button" aria-label="关闭用量视图" onClick={onClose} style={{ width: 30, height: 30, border: 0, borderRadius: 6, background: 'transparent', color: COLORS.textDim, fontSize: 20, cursor: 'pointer' }}>×</button>
        </header>
        <div style={{ padding: '18px 20px' }}><UsageReport summary={summary} /></div>
        <footer style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 20px', borderTop: `1px solid ${COLORS.border}`, color: COLORS.textDim }}>
          <span>估算不等于实际扣款，账单以服务商为准。</span>
          <Btn label="计费说明" subtle onClick={onHelp} />
        </footer>
      </section>
    </div>
  )
}

/** 当前会话弹窗与能力中心历史页共用的真实汇总、Token、费用曲线和逐条明细。 */
export function UsageReport({ summary }: { summary: SessionUsageSummary }): ReactNode {
  const entries = useMemo(() => [...summary.entries].sort((a, b) => b.timestampMs - a.timestampMs || a.id.localeCompare(b.id)), [summary.entries])
  const timeline = useMemo(() => buildCostTimeline(summary.entries), [summary.entries])
  const costParts = useMemo(() => summary.entries.reduce((parts, entry) => ({
    uncached: parts.uncached + (entry.execution.cost?.uncachedInputCny ?? 0),
    cached: parts.cached + (entry.execution.cost?.cachedInputCny ?? 0),
    output: parts.output + (entry.execution.cost?.outputCny ?? 0),
  }), { uncached: 0, cached: 0, output: 0 }), [summary.entries])

  return (
    <div>
      <section aria-label="用量汇总卡片" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(120px, .38fr)', gap: 16, padding: 18, border: `1px solid ${COLORS.accentDim}`, borderRadius: 12, background: `linear-gradient(135deg, ${COLORS.panel} 0%, ${COLORS.accentDim} 100%)`, boxShadow: '0 5px 18px rgba(37,99,235,.07)' }}>
        <div>
          <div style={{ color: COLORS.textDim }}>{summary.totalCny !== null ? '估算费用' : '费用 · 部分'}</div>
          <div style={{ ...numeric, marginTop: 5, font: summary.totalCny !== null ? '600 32px "Segoe UI", system-ui, sans-serif' : '600 23px "Segoe UI", system-ui, sans-serif', letterSpacing: '-0.02em' }}>
            {summary.totalCny !== null ? `¥${formatCny(summary.totalCny)}` : summary.knownCny > 0 ? `已报告 ¥${formatCny(summary.knownCny)}` : '未报告'}
          </div>
          <div style={{ marginTop: 6, color: COLORS.textDim }}>{summary.incomplete ? '完整价格未知；此处不计缺失费用' : '按当前公开价格规则计算'}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', paddingLeft: 18, borderLeft: `1px solid ${COLORS.borderStrong}` }}>
          <div style={{ ...numeric, font: '600 28px "Segoe UI", system-ui, sans-serif' }}>{summary.modelCalls}</div>
          <div style={{ marginTop: 3, color: COLORS.textDim }}>次模型调用</div>
          <div style={{ marginTop: 7, color: COLORS.accent, font: FONT.aux }}>{summary.entries.length} 条唯一记录</div>
        </div>
      </section>

      <h2 style={sectionTitle}>Token 构成</h2>
      <TokenBar summary={summary} />
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px 100px', gap: 8, marginTop: 12, color: COLORS.textDim }}>
        <span>费用分项</span><span style={{ textAlign: 'right' }}>Token</span><span style={{ textAlign: 'right' }}>已报告估算</span>
        <CostRow color={COLORS.accent} label="输入 · 未命中缓存" tokens={summary.uncachedPromptTokens} cost={costParts.uncached} />
        <CostRow color="#8aa7d8" label="输入 · 缓存命中" tokens={summary.cachedTokens} cost={costParts.cached} />
        <CostRow color={COLORS.textDim} label="输出" tokens={summary.completionTokens} cost={costParts.output} />
      </div>
      {summary.usageIncomplete ? <div style={{ marginTop: 9, padding: 9, borderRadius: 7, background: COLORS.panelAlt, color: COLORS.textDim }}>部分 Token 未报告；汇总字段显示“未报告”，不把缺失值当作 0。逐条记录仍保留原始报告值。</div> : null}

      {timeline.length ? <CostTimeline points={timeline} /> : <div style={{ ...sectionTitle, color: COLORS.textDim }}>暂无可绘制的费用记录</div>}

      <h2 style={sectionTitle}>调用明细</h2>
      <div role="table" aria-label="模型调用明细" style={{ borderTop: `1px solid ${COLORS.border}` }}>
        {entries.map(entry => <UsageRow key={entry.id} entry={entry} />)}
        {!entries.length ? <div style={{ padding: '18px 0', color: COLORS.textDim }}>当前范围没有已记录的模型调用。</div> : null}
      </div>
    </div>
  )
}

function TokenBar({ summary }: { summary: SessionUsageSummary }): ReactNode {
  const segments = [
    { id: 'uncached', value: summary.uncachedPromptTokens, color: COLORS.accent, label: '未命中输入' },
    { id: 'cached', value: summary.cachedTokens, color: '#8aa7d8', label: '缓存输入' },
    { id: 'output', value: summary.completionTokens, color: COLORS.textDim, label: '输出' },
  ]
  const total = segments.reduce((sum, item) => sum + (item.value ?? 0), 0)
  return (
    <>
      <div role="img" aria-label={`Token 构成：${segments.map(item => `${item.label} ${formatTokens(item.value)}`).join('，')}`} style={{ display: 'flex', width: '100%', height: 8, overflow: 'hidden', borderRadius: 6, background: COLORS.panelAlt }}>
        {total > 0 ? segments.filter(item => (item.value ?? 0) > 0).map(item => <span key={item.id} style={{ width: `${(item.value ?? 0) / total * 100}%`, background: item.color }} />) : null}
      </div>
      <div style={{ marginTop: 7, color: COLORS.textDim }}>{summary.usageIncomplete ? 'Token 汇总不完整，请查看逐条已报告数据' : total > 0 ? `共 ${formatTokens(total)} 个已报告 Token` : 'Token 用量未报告'}</div>
    </>
  )
}

function CostRow({ color, label, tokens, cost }: { color: string; label: string; tokens: number | null; cost: number }): ReactNode {
  return (
    <>
      <span><span aria-hidden="true" style={{ display: 'inline-block', width: 7, height: 7, marginRight: 6, borderRadius: 6, background: color }} />{label}</span>
      <span style={{ ...numeric, textAlign: 'right' }}>{formatTokens(tokens)}</span>
      <span style={{ ...numeric, textAlign: 'right' }}>¥{formatCny(cost)}</span>
    </>
  )
}

function CostTimeline({ points }: { points: ReturnType<typeof buildCostTimeline> }): ReactNode {
  const width = 640
  const height = 140
  const left = 34
  const right = 18
  const top = 18
  const bottom = 28
  const max = Math.max(...points.map(point => point.cumulativeCny), 0)
  const x = (index: number): number => points.length === 1 ? (left + width - right) / 2 : left + index / (points.length - 1) * (width - left - right)
  const y = (value: number): number => max === 0 ? (top + height - bottom) / 2 : top + (1 - value / max) * (height - top - bottom)
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${x(index).toFixed(2)} ${y(point.cumulativeCny).toFixed(2)}`).join(' ')
  const date = (value: number): string => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
  return (
    <div style={{ marginTop: 24 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}><h2 style={{ ...sectionTitle, margin: 0 }}>累计费用</h2><span style={{ color: COLORS.textDim }}>仅含已报告费用 · 按调用时间</span></div>
      <svg role="img" aria-label={`累计费用曲线，最终 ${formatCny(points.at(-1)?.cumulativeCny ?? 0)} 元`} viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', width: '100%', height: 140, marginTop: 6 }}>
        <line x1={left} y1={height - bottom} x2={width - right} y2={height - bottom} stroke={COLORS.border} />
        {points.length > 1 ? <path d={path} fill="none" stroke={COLORS.accent} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /> : null}
        {points.map((point, index) => <circle key={point.id} cx={x(index)} cy={y(point.cumulativeCny)} r="3.5" fill={COLORS.panel} stroke={COLORS.accent} strokeWidth="2"><title>{`${date(point.timestampMs)} · 累计 ¥${formatCny(point.cumulativeCny)}`}</title></circle>)}
        <text x={left} y={height - 6} fill={COLORS.textDim} fontSize="10">{date(points[0]!.timestampMs)}</text>
        <text x={width - right} y={height - 6} fill={COLORS.textDim} fontSize="10" textAnchor="end">{date(points.at(-1)!.timestampMs)}</text>
      </svg>
    </div>
  )
}

function UsageRow({ entry }: { entry: ModelUsageEntry }): ReactNode {
  const execution = entry.execution
  const model = execution.actualModel ?? execution.requestedModel ?? '模型未报告'
  const cost = entryCostCny(entry)
  const costLabel = cost !== null ? `¥${formatCny(cost)}` : !execution.cost || execution.cost.status === 'unavailable' ? '未报告' : '部分'
  const date = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(entry.timestampMs))
  return (
    <div role="row" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 12, padding: '11px 0', borderBottom: `1px solid ${COLORS.border}` }}>
      <div>
        <div style={{ font: FONT.body }}>{model}<span style={{ color: COLORS.textDim }}> · {sourceLabels[entry.source]} · {execution.modelCalls} 次</span></div>
        <div style={{ marginTop: 3, color: COLORS.textDim }}>{date} · 输入 {formatTokens(execution.usage?.promptTokens ?? null)} · 输出 {formatTokens(execution.usage?.completionTokens ?? null)}</div>
      </div>
      <div style={{ ...numeric, alignSelf: 'center', textAlign: 'right', color: cost === null ? COLORS.textDim : COLORS.text }}>{costLabel}</div>
    </div>
  )
}
