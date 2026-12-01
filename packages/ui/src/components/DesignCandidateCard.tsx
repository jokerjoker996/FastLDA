import type { ReactNode } from 'react'
import type { AiCandidateReport, ComponentLike, DocumentLike } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'

function CandidateTree({ document }: { document: DocumentLike }): ReactNode {
  const render = (component: ComponentLike, depth: number): ReactNode => {
    const children = Object.values(document.components).filter(item => item.parentId === component.id).sort((a, b) => a.order - b.order)
    return <li key={component.id} title={component.id} style={{ marginLeft: depth ? 12 : 0 }}>{component.name}<span style={{ color: COLORS.textFaint }}> · {component.type}</span>{children.length ? <ul style={{ margin: 0, paddingLeft: 12 }}>{children.map(child => render(child, depth + 1))}</ul> : null}</li>
  }
  const roots = (document.rootOrder ?? []).map(id => document.components[id]).filter((item): item is ComponentLike => Boolean(item))
  const known = new Set(roots.map(item => item.id))
  roots.push(...Object.values(document.components).filter(item => !item.parentId && !known.has(item.id)))
  return <details style={{ borderTop: `1px solid ${COLORS.border}`, padding: SPACE.md }}><summary style={{ cursor: 'pointer', color: COLORS.textDim, font: FONT.body }}>候选部件树（只读）</summary><ul style={{ margin: `${SPACE.md}px 0 0`, paddingLeft: 16, font: FONT.aux, lineHeight: 1.7 }}>{roots.map(root => render(root, 0))}</ul></details>
}

const statusText = { pass: '通过', failed: '失败', skipped: '未检查', cancelled: '已取消' } as const
function statusColor(status: string): string {
  return status === 'pass' ? '#16855b' : status === 'failed' || status === 'cancelled' ? COLORS.error : COLORS.textDim
}
function fingerprint(value: string | null | undefined): string {
  return value ? value.replace(/^sha256:/, '').slice(0, 16) : '—'
}

export function DesignCandidateCard({ report, document, planMode, onAccept, onReject }: {
  report: AiCandidateReport
  document?: DocumentLike
  planMode: boolean
  onAccept?: () => void
  onReject: () => void
}): ReactNode {
  const errors = report.issues.filter(issue => issue.severity === 'error')
  const warnings = report.issues.filter(issue => issue.severity === 'warning')
  const statuses = report.validation ? [
    ['结构', report.validation.structureStatus],
    ['几何', report.validation.geometryStatus],
    ['需求', report.validation.requirementsStatus],
  ] as const : []
  return (
    <section aria-label="生成式设计候选" style={{ border: `1px solid ${errors.length ? '#e4b3b3' : COLORS.ai}`, borderRadius: 10, overflow: 'hidden', background: COLORS.panel }}>
      <div style={{ padding: SPACE.lg, background: errors.length ? '#fff8f8' : '#fbf9ff' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: SPACE.sm }}>
          <strong style={{ font: FONT.panelTitle, color: errors.length ? COLORS.error : COLORS.ai }}>设计候选</strong>
          <span style={{ font: FONT.aux, color: errors.length ? COLORS.error : COLORS.textDim }}>{errors.length ? '需要修复' : onAccept ? '等待你的确认' : '检查完成'}</span>
        </div>
        <div style={{ marginTop: SPACE.sm, font: FONT.body, lineHeight: 1.6 }}>
          {report.componentCount} 个部件 · {report.sourceFormat === 'design-tree-gen' ? '短引用生成树' : '严格设计树'}
        </div>
        {statuses.length ? <div style={{ display: 'flex', gap: SPACE.sm, marginTop: SPACE.md }}>{statuses.map(([label, status]) => <span key={label} style={{ padding: '3px 7px', borderRadius: 5, background: COLORS.panelAlt, color: statusColor(status), font: FONT.aux }}>{label} · {statusText[status]}</span>)}</div> : null}
        {report.validation?.requirementsStatus === 'skipped' && !errors.length ? <div style={{ marginTop: SPACE.sm, color: COLORS.textDim, font: FONT.aux }}>未提供验收条件；这不等于需求已验证。</div> : null}
      </div>
      {document ? <CandidateTree document={document} /> : null}
      {errors.length || warnings.length ? <details open={errors.length > 0} style={{ borderTop: `1px solid ${COLORS.border}`, padding: SPACE.md }}>
        <summary style={{ cursor: 'pointer', color: errors.length ? COLORS.error : COLORS.warning, font: FONT.body }}>诊断：{errors.length} 错误 · {warnings.length} 警告</summary>
        <div style={{ display: 'grid', gap: SPACE.sm, marginTop: SPACE.md }}>{report.issues.map((issue, index) => <div key={`${issue.code}:${issue.path}:${index}`} style={{ padding: SPACE.md, borderRadius: 6, background: issue.severity === 'error' ? '#fff1f1' : '#fffaf0', font: FONT.aux, lineHeight: 1.6 }}>
          <div style={{ color: issue.severity === 'error' ? COLORS.error : COLORS.warning }}>{issue.code}</div>
          <code style={{ display: 'block', marginTop: 2, overflowWrap: 'anywhere', color: COLORS.text }}>{issue.path || '$'}</code>
          <div style={{ marginTop: 3, color: COLORS.text }}>{issue.message}</div>
          {issue.refs?.ref || issue.refs?.componentId ? <code style={{ display: 'block', marginTop: 2, color: COLORS.textFaint, overflowWrap: 'anywhere' }}>{[issue.refs.ref, issue.refs.componentId].filter(Boolean).join(' → ')}</code> : null}
          {issue.repairHint ? <div style={{ marginTop: 3, color: COLORS.textDim }}>{issue.repairHint}</div> : null}
        </div>)}</div>
      </details> : null}
      {report.checks.length ? <details style={{ borderTop: `1px solid ${COLORS.border}`, padding: SPACE.md }}>
        <summary style={{ cursor: 'pointer', color: COLORS.textDim, font: FONT.body }}>验收检查（{report.checks.filter(check => check.status === 'pass').length}/{report.checks.length} 通过）</summary>
        <ul style={{ margin: `${SPACE.md}px 0 0`, paddingLeft: 20, font: FONT.aux, lineHeight: 1.7 }}>{report.checks.map((check, index) => <li key={`${check.path}:${index}`} style={{ color: statusColor(check.status) }}>{check.message}<code style={{ display: 'block', color: COLORS.textFaint, overflowWrap: 'anywhere' }}>{check.path}</code></li>)}</ul>
      </details> : null}
      <details style={{ borderTop: `1px solid ${COLORS.border}`, padding: SPACE.md }}>
        <summary style={{ cursor: 'pointer', color: COLORS.textDim, font: FONT.body }}>编译证据与默认补齐（{report.defaultsApplied.length}）</summary>
        <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: `${SPACE.xs}px ${SPACE.md}px`, font: FONT.aux, lineHeight: 1.6 }}>
          <dt style={{ color: COLORS.textFaint }}>内容</dt><dd style={{ margin: 0 }}>{fingerprint(report.contentHash)}</dd>
          <dt style={{ color: COLORS.textFaint }}>原文</dt><dd style={{ margin: 0 }}>{fingerprint(report.sourceHash)}</dd>
          <dt style={{ color: COLORS.textFaint }}>Schema</dt><dd style={{ margin: 0 }}>{fingerprint(report.schemaHash)}</dd>
        </dl>
        {report.defaultsApplied.length ? <pre style={{ maxHeight: 180, overflow: 'auto', margin: `${SPACE.md}px 0 0`, padding: SPACE.md, borderRadius: 6, background: COLORS.panelAlt, color: COLORS.textDim, font: FONT.aux, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{report.defaultsApplied.map(item => `${item.path} = ${JSON.stringify(item.value)}`).join('\n')}</pre> : null}
      </details>
      <div style={{ display: 'flex', gap: SPACE.sm, padding: SPACE.md, borderTop: `1px solid ${COLORS.border}` }}>
        {onAccept ? <Btn label="确认创建设计" tone="accent" disabled={planMode} title={planMode ? '计划模式不提交；切换审批或自动模式后仍需手动确认' : '一次事务创建设计，可撤销'} onClick={onAccept} /> : null}
        <Btn label={onAccept ? '拒绝候选' : '关闭报告'} onClick={onReject} />
      </div>
    </section>
  )
}
