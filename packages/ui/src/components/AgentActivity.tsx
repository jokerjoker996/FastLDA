import { useEffect, useState, type ReactNode } from 'react'
import type { AiActivity } from '../ports'
import { isModelingActivity } from '../session/modeling-activity'
import { COLORS, FONT, SPACE } from '../styles/tokens'

export function ThinkingSpinner({ active = true }: { active?: boolean }): ReactNode {
  return <span aria-label={active ? '正在思考' : '已完成'} className={active ? 'fastlda-spinner' : undefined} style={{ display: 'inline-block', width: 16, height: 16, flex: '0 0 auto', border: `2px solid ${COLORS.borderStrong}`, borderTopColor: active ? COLORS.accent : '#16855b', borderRadius: '50%', animation: active ? undefined : 'none' }} />
}

export function ThinkingSummary({ activities, busy }: { activities: readonly AiActivity[]; busy: boolean }): ReactNode {
  const thoughts = activities.filter(activity => activity.type === 'thought.summary').slice(-8)
  const reasoning = activities.filter(activity => activity.type === 'model.reasoning' && activity.detail).slice(-4)
  const latest = thoughts.at(-1)
  const hasReasoning = reasoning.length > 0
  const [expanded, setExpanded] = useState(hasReasoning)
  useEffect(() => { if (hasReasoning) setExpanded(true) }, [hasReasoning])
  return (
    <details aria-label="思考摘要" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} style={{ border: `1px solid ${COLORS.border}`, borderRadius: 8, background: COLORS.panelAlt }}>
      <summary style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, padding: SPACE.md, cursor: 'pointer', color: COLORS.text, font: FONT.body, listStyle: 'none' }}>
        <ThinkingSpinner active={busy} />
        <span>{busy ? latest?.summary ?? (reasoning.length ? '模型正在思考' : '正在整理需求与建模上下文') : thoughts.length || reasoning.length ? '本轮思考与操作已结束' : '思考摘要'}</span>
        <span style={{ marginLeft: 'auto', color: COLORS.textFaint, font: FONT.aux }}>可折叠</span>
      </summary>
      <div style={{ padding: `0 ${SPACE.lg}px ${SPACE.md}px`, color: COLORS.textDim, font: FONT.aux, lineHeight: 1.65 }}>
        {reasoning.map(thought => <section aria-label="模型思考内容" key={thought.id} style={{ marginBottom: SPACE.md }}>
          <div style={{ marginBottom: SPACE.xs, color: COLORS.text }}>模型思考（接口返回）</div>
          <pre style={{ maxHeight: 320, overflow: 'auto', margin: 0, padding: SPACE.sm, borderRadius: 5, background: COLORS.panel, color: COLORS.textDim, font: FONT.aux, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{thought.detail}</pre>
        </section>)}
        <details>
          <summary style={{ cursor: 'pointer', color: COLORS.textDim }}>阶段摘要与宿主操作</summary>
          <div style={{ margin: `${SPACE.sm}px 0` }}>需求理解、校验和修复由宿主记录；实际操作以建模轨迹为准。</div>
          {thoughts.map((thought, index) => <div key={thought.id} style={{ padding: '3px 0', borderTop: index ? `1px solid ${COLORS.border}` : undefined }}>{index + 1}. {thought.summary}</div>)}
        </details>
      </div>
    </details>
  )
}

export function ModelingTimeline({ activities }: { activities: readonly AiActivity[] }): ReactNode {
  const operations = activities.filter(isModelingActivity).slice(-16)
  if (!operations.length) return null
  return (
    <section aria-label="建模操作轨迹" style={{ marginBottom: SPACE.md, padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 7, background: COLORS.panel }}>
      <h2 style={{ margin: `0 0 ${SPACE.sm}px`, color: COLORS.textDim, font: FONT.panelTitle }}>建模操作轨迹</h2>
      <ol style={{ listStyle: 'none', margin: `${SPACE.sm}px 0 0`, padding: 0 }}>
        {operations.map((activity, index) => (
          <li key={activity.id} style={{ display: 'flex', gap: SPACE.sm, padding: `${SPACE.sm}px 0`, borderTop: `1px solid ${COLORS.border}` }}>
            <span style={{ flex: '0 0 auto', color: COLORS.textFaint, font: FONT.aux }}>{index + 1}</span>
            <ThinkingSpinner active={activity.status === 'running'} />
            <details style={{ minWidth: 0, flex: 1 }}>
              <summary style={{ cursor: 'pointer', color: activity.status === 'error' ? COLORS.error : COLORS.text, font: FONT.body, lineHeight: 1.5, overflowWrap: 'anywhere' }}>{activity.summary}</summary>
              {activity.detail ? <pre style={{ maxHeight: 220, overflow: 'auto', padding: SPACE.sm, background: COLORS.panelAlt, color: COLORS.textDim, font: FONT.aux, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{activity.detail}</pre> : null}
            </details>
          </li>
        ))}
      </ol>
    </section>
  )
}

export const activityAnimationCss = '@keyframes fastlda-spin { to { transform: rotate(360deg); } } .fastlda-spinner { animation: fastlda-spin .85s linear infinite; } @media (prefers-reduced-motion: reduce) { .fastlda-spinner { animation: none; } }'
