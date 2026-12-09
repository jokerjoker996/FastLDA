import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { AiSettings } from './AiSettings'
import { AgentCards } from './AgentCards'
import { ConsultationPanel } from './ConsultationPanel'
import { DesignCandidateCard } from './DesignCandidateCard'
import type { AiActivity, CopilotAttachment, CopilotMode } from '../ports'
import { activityAnimationCss, ThinkingSpinner, ThinkingSummary } from './AgentActivity'

const modes: { id: CopilotMode; label: string; title: string }[] = [
  { id: 'plan', label: '计划', title: '只读调研与方案，不允许修改' },
  { id: 'approval', label: '审批', title: '读取可直接执行，写入和命令逐项审批' },
  { id: 'auto', label: '自动', title: '自动应用可撤销设计预览；shell 仍需审批' },
  { id: 'develop', label: '自开发', title: '在工作区读代码、编辑、运行测试；shell 与 Git 写操作仍需审批' },
]
const kindLabels: Record<string, string> = { airfoil: '翼型', planar: '轮廓', mesh: '网格', cad: 'CAD', project: '项目', document: '资料', code: '代码', unknown: '未知' }

export interface AiPanelProps {
  presentation?: 'sidebar' | 'workspace'
}

export function AiPanel({ presentation = 'sidebar' }: AiPanelProps): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const preview = snap.ai.preview
  const workspace = presentation === 'workspace'
  const conversationRef = useRef<HTMLDivElement | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [agentsOpen, setAgentsOpen] = useState(false)
  const [consultOpen, setConsultOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [dropError, setDropError] = useState('')
  const configured = store.ports.ai?.isConfigured() ?? false

  useEffect(() => { void store.refreshAiCapabilities() }, [store])
  useEffect(() => { void store.restoreLatestAiSession() }, [store])
  useEffect(() => {
    const element = conversationRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [snap.ai.messages.length, snap.ai.busy, snap.ai.activities.length, snap.ai.attachments.length, snap.ai.streamingText, preview, snap.ai.currentPlan, snap.ai.pendingApproval])

  const send = (): void => { void store.requestAi() }
  const drop = async (event: DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault(); setDragging(false); setDropError('')
    try {
      const files = await Promise.all(Array.from(event.dataTransfer.files).slice(0, 12).map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })))
      if (files.length) await store.importAiAttachments(files)
    } catch (error) { setDropError(error instanceof Error ? error.message : String(error)) }
  }

  return (
    <div
      onDragOver={event => { event.preventDefault(); setDragging(true) }}
      onDragLeave={event => { if (event.currentTarget === event.target) setDragging(false) }}
      onDrop={event => void drop(event)}
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto', overflow: 'hidden', borderTop: workspace ? 'none' : `1px solid ${COLORS.border}`, background: COLORS.panel }}
    >
      {settingsOpen ? <AiSettings onClose={() => setSettingsOpen(false)} /> : (
        <>
          <header style={{ flex: '0 0 auto', padding: `${SPACE.lg}px ${SPACE.lg}px ${SPACE.md}px`, borderBottom: `1px solid ${COLORS.border}`, background: 'linear-gradient(135deg, #ffffff 0%, #f5f1ff 100%)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: SPACE.sm }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.md, minWidth: 0 }}>
                <span aria-hidden="true" style={{ display: 'grid', placeItems: 'center', width: 25, height: 25, borderRadius: 8, background: COLORS.ai, color: '#fff', fontSize: 14 }}>✦</span>
                <span aria-label={configured ? '模型已配置' : '模型未配置'} title={configured ? '模型已配置' : '模型未配置'} style={{ width: 7, height: 7, borderRadius: 7, background: configured ? '#16855b' : COLORS.warning }} />
                <div title={workspace ? snap.ai.sessionTitle : 'FastLDA Copilot'} style={{ font: FONT.panelTitle, color: COLORS.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{workspace ? snap.ai.sessionTitle : 'FastLDA Copilot'}</div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: SPACE.xs }}>
                {!workspace ? <Btn label="新建" subtle title="新建会话；运行或审批时需先停止" disabled={snap.ai.busy || snap.ai.consultBusy || Boolean(snap.ai.pendingApproval)} onClick={() => store.clearAiConversation()} /> : null}
                <Btn label={snap.ai.agents.length ? `协作 ${snap.ai.agents.length}` : '协作'} subtle active={agentsOpen} onClick={() => { setAgentsOpen(!agentsOpen); setConsultOpen(false) }} />
                <Btn label={snap.ai.consultations.length ? `咨询 ${snap.ai.consultations.length}` : '咨询'} subtle active={consultOpen} onClick={() => { setConsultOpen(!consultOpen); setAgentsOpen(false) }} />
                <Btn label="设置" subtle onClick={() => setSettingsOpen(true)} />
                <Btn label={workspace ? '返回设计' : '收起'} subtle title={workspace ? '返回设计，保留当前会话、审批与设计预览' : '收起 Copilot'} onClick={() => workspace ? store.closeAgentWorkspace() : store.setPanels({ aiOpen: false })} />
              </div>
            </div>
          </header>

          <div style={{ flex: '0 0 auto', padding: SPACE.md, borderBottom: `1px solid ${COLORS.border}`, background: COLORS.panel }}>
            <div role="group" aria-label="运行模式" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 3, padding: 3, borderRadius: 7, background: COLORS.panelAlt }}>
              {modes.map(mode => <button key={mode.id} type="button" title={mode.title} aria-pressed={snap.ai.mode === mode.id} onClick={() => store.setAiOptions({ mode: mode.id })} style={{ minWidth: 0, border: 0, borderRadius: 5, padding: '5px 2px', cursor: 'pointer', background: snap.ai.mode === mode.id ? COLORS.panel : 'transparent', color: snap.ai.mode === mode.id ? COLORS.accent : COLORS.textDim, font: FONT.aux, fontWeight: snap.ai.mode === mode.id ? 600 : 400, boxShadow: snap.ai.mode === mode.id ? '0 1px 3px rgba(0,0,0,.08)' : 'none' }}>{mode.label}</button>)}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: SPACE.sm, marginTop: SPACE.sm }}>
              <select aria-label="思考档位" title="按回合覆盖模型思考档位" value={snap.ai.reasoningEffort ?? ''} onChange={event => store.setAiOptions({ reasoningEffort: (event.target.value || null) as never })} style={{ flex: '0 0 auto', border: `1px solid ${COLORS.border}`, borderRadius: 5, background: COLORS.panel, color: COLORS.textDim, font: FONT.aux, padding: '3px 5px' }}>
                <option value="">默认思考</option><option value="none">关闭思考</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option><option value="xhigh">超高</option><option value="max">最高</option>
              </select>
            </div>
          </div>

          {agentsOpen ? <AgentCards agents={snap.ai.agents} onLaunch={role => void store.launchAiAgent(role)} onPost={(to, body) => void store.postAiAgent(to, body)} onCancel={id => void store.cancelAiAgent(id)} /> : null}
          {consultOpen ? <ConsultationPanel onClose={() => setConsultOpen(false)} /> : null}
          <div className="copilot-scroll" ref={conversationRef} aria-label="对话与运行记录" style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md, minHeight: 0, flex: '1 1 auto', overflowY: 'auto', padding: SPACE.lg }}>
            <style>{`.copilot-scroll > * { flex-shrink: 0; } ${activityAnimationCss}`}</style>
            {snap.ai.messages.length === 0 && snap.ai.attachments.length === 0 && snap.ai.consultations.length === 0 ? <Welcome /> : null}
            {snap.ai.attachments.map(attachment => <AttachmentCard key={attachment.id} attachment={attachment} onPreview={() => store.previewAiAttachment(attachment.id)} onRemove={() => store.removeAiAttachment(attachment.id)} />)}
            {snap.ai.messages.map(message => (
              <article key={message.id} style={{ alignSelf: message.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '94%', padding: `${SPACE.md}px ${SPACE.lg}px`, borderRadius: message.role === 'user' ? '10px 10px 2px 10px' : '2px 10px 10px 10px', background: message.role === 'user' ? COLORS.accentDim : COLORS.panelAlt, border: `1px solid ${message.role === 'user' ? '#c7dbff' : COLORS.border}`, color: COLORS.text, font: FONT.body, lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                <div style={{ marginBottom: 3, color: COLORS.textFaint, font: FONT.aux }}>{message.role === 'user' ? '你' : 'Copilot'}</div>{message.text}
              </article>
            ))}
            {snap.ai.busy || snap.ai.activities.some(activity => activity.type === 'thought.summary' || activity.type === 'model.reasoning') ? <ThinkingSummary activities={snap.ai.activities} busy={snap.ai.busy} /> : null}
            {snap.ai.streamingText !== null ? <article aria-label="流式回答" style={{ padding: SPACE.lg, borderRadius: '2px 10px 10px 10px', background: COLORS.panelAlt, border: `1px solid ${COLORS.border}`, font: FONT.body, lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{snap.ai.streamingText}<span aria-hidden="true">▋</span></article> : null}
            {snap.ai.activities.filter(activity => activity.type !== 'thought.summary' && activity.type !== 'model.reasoning').map(activity => <ActivityCard key={activity.id} activity={activity} />)}
            {snap.ai.busy && !snap.ai.activities.some(item => item.status === 'running') ? <div style={{ color: COLORS.textDim, font: FONT.body }}>正在建立运行上下文…</div> : null}
            {snap.ai.currentPlan ? <section aria-label="计划审批" style={{ border: `1px solid ${COLORS.borderStrong}`, borderRadius: 9, padding: SPACE.lg, background: COLORS.panel }}><strong style={{ font: FONT.panelTitle }}>{snap.ai.currentPlan.title}</strong><ol style={{ margin: `${SPACE.md}px 0`, paddingLeft: 20, font: FONT.body, lineHeight: 1.7 }}>{snap.ai.currentPlan.steps.map(step => <li key={step}>{step}</li>)}</ol>{snap.ai.currentPlan.status === 'pending' ? <div style={{ display: 'flex', gap: SPACE.sm }}><Btn label="批准并执行" tone="accent" onClick={() => void store.approveAiPlan()} /><Btn label="拒绝" onClick={() => void store.rejectAiPlan()} /></div> : <span style={{ color: COLORS.textDim, font: FONT.aux }}>{snap.ai.currentPlan.status === 'approved' ? '已批准' : '已拒绝'}</span>}</section> : null}
            {snap.ai.pendingApproval ? (
              <section aria-label="待审批操作" style={{ border: `1px solid #e4bd70`, borderRadius: 9, overflow: 'hidden', background: '#fffaf0' }}>
                <div style={{ padding: SPACE.lg }}><div style={{ color: COLORS.warning, font: FONT.panelTitle }}>需要你的批准</div><div style={{ marginTop: SPACE.sm, font: FONT.body, color: COLORS.text }}>{snap.ai.pendingApproval.summary}</div><div style={{ marginTop: 2, font: FONT.aux, color: COLORS.textDim }}>{snap.ai.pendingApproval.toolName} · 仅此一次</div><pre style={codeStyle}>{JSON.stringify(snap.ai.pendingApproval.args, null, 2)}</pre></div>
                <div style={{ display: 'flex', gap: SPACE.sm, padding: SPACE.md, borderTop: '1px solid #ead8b5' }}><Btn label="允许一次" tone="accent" onClick={() => void store.resolveAiApproval(true)} /><Btn label="拒绝" tone="danger" onClick={() => void store.resolveAiApproval(false)} /></div>
              </section>
            ) : null}
            {preview?.candidate && preview.candidateReport ? <DesignCandidateCard report={preview.candidateReport} document={preview.candidateDocument} planMode={snap.ai.mode === 'plan'} onAccept={() => store.applyAiPreview()} onReject={() => store.rejectAiPreview()} /> : preview ? (
              <section aria-label="设计修改预览" style={{ border: `1px solid ${COLORS.ai}`, borderRadius: 9, overflow: 'hidden', background: '#fbf9ff' }}>
                <div style={{ padding: SPACE.lg }}><div style={{ color: COLORS.ai, font: FONT.panelTitle }}>设计修改预览</div><div style={{ marginTop: SPACE.sm, font: FONT.body, lineHeight: 1.6 }}>{preview.summary || '修改方案已生成'}</div><div style={{ marginTop: SPACE.sm, color: COLORS.textDim, font: FONT.aux }}>{preview.commands.length} 条命令 · 基于 revision {preview.baseRevision} · {preview.diff?.length ?? 0} 处差异</div>{preview.commands.length ? <pre style={codeStyle}>{preview.commands.map((command, index) => `${index + 1}. ${command.type}`).join('\n')}</pre> : null}</div>
                <div style={{ display: 'flex', gap: SPACE.sm, padding: SPACE.md, borderTop: `1px solid ${COLORS.border}` }}><Btn label="接受并应用" tone="accent" disabled={snap.ai.mode === 'plan'} onClick={() => store.applyAiPreview()} /><Btn label="拒绝" onClick={() => store.rejectAiPreview()} /></div>
              </section>
            ) : null}
            {!preview?.candidate && snap.ai.candidateReport ? <DesignCandidateCard report={snap.ai.candidateReport} planMode={snap.ai.mode === 'plan'} onReject={() => store.dismissAiCandidateReport()} /> : null}
            {snap.ai.message || dropError ? <div role="status" style={{ padding: SPACE.md, borderRadius: 7, background: '#fff1f1', color: COLORS.error, font: FONT.body, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{dropError || snap.ai.message}</div> : null}
          </div>

          <footer style={{ flex: '0 0 auto', padding: SPACE.md, borderTop: `1px solid ${COLORS.border}`, background: COLORS.panel }}>
            <textarea aria-label="Copilot 输入" value={snap.ai.prompt} placeholder={snap.ai.mode === 'develop' ? '描述要开发的功能；agent 会读代码、编辑并运行测试…' : '询问、描述修改，或拖入翼型 / DXF / 三维模型…'} onChange={event => store.setAiPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() } }} rows={3} style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', background: COLORS.panelAlt, border: `1px solid ${COLORS.border}`, borderRadius: 8, color: COLORS.text, font: FONT.body, lineHeight: 1.6, padding: SPACE.lg, outline: 'none' }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: SPACE.xs, marginTop: SPACE.sm }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                <Btn label="＋ 附件" subtle title="选择文件；也可以直接拖入面板" disabled={snap.ai.busy || !store.ports.ai?.importAttachments} onClick={() => void store.importAiAttachments()} />
                <Btn label="解析并预览" subtle title="解析当前文本中的设计树，校验并预览真实几何；不会自动接受" disabled={snap.ai.busy || !snap.ai.prompt.trim()} onClick={() => store.previewGeneratedDesign()} />
                <Btn label={snap.ai.includeDesign ? '设计 ✓' : '设计 ×'} subtle active={snap.ai.includeDesign} title="是否携带当前设计" onClick={() => store.setAiOptions({ includeDesign: !snap.ai.includeDesign })} />
              </div>
              {snap.ai.busy ? <Btn label="停止" tone="danger" onClick={() => void store.cancelAi()} /> : <Btn label="发送 ↵" tone="accent" disabled={!snap.ai.prompt.trim() && !snap.ai.attachments.length} onClick={send} />}
            </div>

          </footer>
        </>
      )}
      {dragging ? <div style={{ position: 'absolute', inset: 6, zIndex: 10, display: 'grid', placeItems: 'center', border: `2px dashed ${COLORS.accent}`, borderRadius: 10, background: 'rgba(239,245,255,.96)', color: COLORS.accent, font: FONT.title, pointerEvents: 'none' }}>释放以解析附件</div> : null}
    </div>
  )
}

function Welcome(): ReactNode {
  const store = useEditorStore()
  return <div style={{ padding: `${SPACE.xl}px ${SPACE.sm}px`, textAlign: 'center' }}><div style={{ font: FONT.title, color: COLORS.text }}>开始一个设计任务</div><div style={{ marginTop: SPACE.sm }}><Btn label="使用说明" subtle onClick={() => store.toggleHelp('help/ai/workspace')} /></div></div>
}

function ActivityCard({ activity }: { activity: AiActivity }): ReactNode {
  const color = activity.status === 'error' ? COLORS.error : activity.status === 'running' ? COLORS.accent : activity.status === 'rejected' ? COLORS.warning : COLORS.textFaint
  return <details style={{ border: `1px solid ${COLORS.border}`, borderRadius: 7, background: COLORS.panel }}><summary style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, padding: SPACE.md, cursor: 'pointer', color: COLORS.textDim, font: FONT.aux, listStyle: 'none' }}>{activity.status === 'running' ? <ThinkingSpinner /> : <span style={{ color }}>{activity.status === 'error' ? '✕' : activity.status === 'rejected' ? '⊘' : '✓'}</span>}<span style={{ overflowWrap: 'anywhere' }}>{activity.summary}</span>{activity.toolName ? <code style={{ marginLeft: 'auto', color: COLORS.textFaint }}>{activity.toolName}</code> : null}</summary>{activity.detail ? <pre style={{ ...codeStyle, margin: `0 ${SPACE.md}px ${SPACE.md}px` }}>{activity.detail}</pre> : null}</details>
}

function AttachmentCard({ attachment, onPreview, onRemove }: { attachment: CopilotAttachment; onPreview: () => void; onRemove: () => void }): ReactNode {
  const color = attachment.status === 'error' ? COLORS.error : attachment.status === 'warning' ? COLORS.warning : '#16855b'
  return <section aria-label={`附件 ${attachment.name}`} style={{ flex: '0 0 auto', border: `1px solid ${COLORS.border}`, borderRadius: 9, overflow: 'hidden', background: COLORS.panel }}><div style={{ display: 'flex', alignItems: 'flex-start', gap: SPACE.md, padding: SPACE.md, background: COLORS.panelAlt }}><span style={{ flex: '0 0 auto', padding: '2px 6px', borderRadius: 4, background: COLORS.panel, color, font: FONT.aux }}>{kindLabels[attachment.kind] ?? attachment.kind}</span><div style={{ minWidth: 0, flex: 1 }}><div style={{ font: FONT.body, color: COLORS.text, overflowWrap: 'anywhere' }}>{attachment.title}</div><div style={{ marginTop: 2, font: FONT.aux, color: COLORS.textDim }}>{attachment.summary}</div></div><Btn label="移除" subtle onClick={onRemove} /></div>{attachment.previewPoints ? <AttachmentPlot points={attachment.previewPoints} /> : null}<div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: SPACE.sm, padding: SPACE.md }}>{attachment.metrics.map(metric => <div key={metric.label}><div style={{ font: FONT.aux, color: COLORS.textFaint }}>{metric.label}</div><div style={{ font: FONT.body, color: COLORS.text, overflowWrap: 'anywhere' }}>{metric.value}</div></div>)}</div>{attachment.warnings.length ? <details style={{ margin: `0 ${SPACE.md}px`, color: COLORS.warning, font: FONT.aux }}><summary style={{ cursor: 'pointer' }}>{attachment.warnings.length} 条边界与告警</summary><ul style={{ paddingLeft: 18, lineHeight: 1.6 }}>{attachment.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details> : null}<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: SPACE.sm, padding: SPACE.md }}><span style={{ font: FONT.aux, color: COLORS.textFaint }}>{(attachment.bytes / 1024).toFixed(1)} KB · 随下一条发送诊断</span>{attachment.commands?.length ? <Btn label={attachment.actionLabel ?? '预览导入'} tone="accent" onClick={onPreview} /> : null}</div></section>
}

function AttachmentPlot({ points }: { points: [number, number][] }): ReactNode {
  if (points.length < 2) return null
  const xs = points.map(point => point[0]); const ys = points.map(point => point[1])
  const minX = Math.min(...xs); const maxX = Math.max(...xs); const minY = Math.min(...ys); const maxY = Math.max(...ys)
  const width = Math.max(maxX - minX, 1e-9); const height = Math.max(maxY - minY, 1e-9)
  const path = points.map(point => `${20 + (point[0] - minX) / width * 260},${70 - (point[1] - minY) / height * 50}`).join(' ')
  return <svg aria-label="附件轮廓预览" viewBox="0 0 300 90" style={{ display: 'block', width: '100%', height: 90, background: '#f8faff' }}><path d="M 10 75 H 290 M 20 10 V 80" stroke={COLORS.border} fill="none" /><polyline points={path} fill="rgba(37,99,235,.08)" stroke={COLORS.accent} strokeWidth="1.6" vectorEffect="non-scaling-stroke" /></svg>
}

const codeStyle: CSSProperties = { maxHeight: 180, overflow: 'auto', margin: `${SPACE.sm}px 0 0`, padding: SPACE.md, borderRadius: 6, background: '#eef1f5', color: COLORS.textDim, font: FONT.aux, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
