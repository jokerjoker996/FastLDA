import { useState, type ReactNode } from 'react'
import type { AiAgentState } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'

const roles: { id: AiAgentState['role']; label: string; title: string }[] = [
  { id: 'modeling', label: '＋ 建模', title: '读取设计并生成可审查的参数化命令' },
  { id: 'solver', label: '＋ 求解', title: '配置并执行当前实际支持的求解器' },
  { id: 'analysis', label: '＋ 分析', title: '独立读取检查与计算结果' },
]
const roleLabels = { modeling: '建模', solver: '求解', analysis: '分析' }
const statusLabels = { queued: '等待', running: '运行中', completed: '完成', failed: '失败', cancelled: '已取消' }

export function AgentCards({ agents, onLaunch, onPost, onCancel }: {
  agents: AiAgentState[]
  onLaunch(role: AiAgentState['role']): void
  onPost(to: string, body: string): void
  onCancel(id: string): void
}): ReactNode {
  const [to, setTo] = useState('*')
  const [message, setMessage] = useState('')
  return <section aria-label="子智能体协作" style={{ padding: SPACE.md, borderBottom: `1px solid ${COLORS.border}`, background: COLORS.panelAlt }}>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: SPACE.xs }}>{roles.map(role => <Btn key={role.id} label={role.label} title={role.title} onClick={() => onLaunch(role.id)} />)}</div>
    {agents.map(agent => <article aria-label={`${roleLabels[agent.role]}子智能体`} key={agent.id} style={{ marginTop: SPACE.sm, border: `1px solid ${COLORS.border}`, borderRadius: 7, background: COLORS.panel, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, padding: SPACE.md }}>
        <span style={{ color: agent.status === 'failed' ? COLORS.error : agent.status === 'completed' ? '#16855b' : COLORS.accent, font: FONT.body }}>{roleLabels[agent.role]}</span>
        <span style={{ color: COLORS.textFaint, font: FONT.aux }}>{statusLabels[agent.status]}</span>
        <span style={{ flex: 1 }} />
        {agent.status === 'queued' || agent.status === 'running' ? <Btn label="取消" subtle onClick={() => onCancel(agent.id)} /> : null}
      </div>
      <div style={{ padding: `0 ${SPACE.md}px ${SPACE.sm}px`, color: COLORS.textDim, font: FONT.body, overflowWrap: 'anywhere' }}>{agent.task}</div>
      {agent.result || agent.error || agent.messages?.length ? <details style={{ margin: `0 ${SPACE.md}px ${SPACE.md}px` }}><summary style={{ cursor: 'pointer', color: COLORS.accent, font: FONT.aux }}>结果与留言</summary><div style={{ marginTop: SPACE.sm, whiteSpace: 'pre-wrap', color: agent.error ? COLORS.error : COLORS.textDim, font: FONT.body, lineHeight: 1.6 }}>{[agent.error, agent.result, ...(agent.messages ?? [])].filter(Boolean).join('\n')}</div></details> : null}
    </article>)}
    {agents.length ? <div style={{ display: 'flex', gap: SPACE.xs, marginTop: SPACE.sm }}>
      <select aria-label="协作收件人" value={to} onChange={event => setTo(event.target.value)} style={{ width: 92, background: COLORS.panel, border: `1px solid ${COLORS.border}`, color: COLORS.textDim, font: FONT.aux }}><option value="*">全体</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{roleLabels[agent.role]} · {agent.id.slice(-4)}</option>)}</select>
      <input aria-label="协作消息" value={message} placeholder="发送证据或约束…" onChange={event => setMessage(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && message.trim()) { onPost(to, message.trim()); setMessage('') } }} style={{ flex: 1, minWidth: 0, background: COLORS.panel, border: `1px solid ${COLORS.border}`, borderRadius: 5, padding: '5px 7px', color: COLORS.text, font: FONT.body }} />
      <Btn label="发送" disabled={!message.trim()} onClick={() => { onPost(to, message.trim()); setMessage('') }} />
    </div> : null}
  </section>
}
