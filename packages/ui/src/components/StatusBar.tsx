/**
 * 底部状态栏 + 检查结果详情（P0-8 / 03 §5.12）。
 *
 * 硬约束：
 * - 单行、≤ 40 汉字、只显示 1 条（S-2）；
 * - 检查摘要必须带证据分级：只要本次有 `degraded` / `skipped`，底栏必须出现「降级 / 未检查」（A-24）；
 * - `measured: null` 显示「未计算」，绝不显示 0（A-31）；
 * - 点击检查项 → 定位部件 + 展开右栏参数 + 视口高亮（A-18）。
 */

import { useMemo, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Badge, Btn, PanelTitle, scrollArea } from './common'
import { COLORS, FONT, SPACE, SIZE } from '../styles/tokens'
import { EVIDENCE_LABEL, SEVERITY_LABEL, formatMeasured, summarizeChecks } from '../commands/messages'

export function StatusBar(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const summary = useMemo(() => summarizeChecks(snap.checks), [snap.checks])
  const notice = snap.notice
  const tone = notice?.tone ?? 'info'
  const color = tone === 'error' ? COLORS.error : tone === 'warning' ? COLORS.warning : tone === 'success' ? COLORS.text : COLORS.textDim

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: SPACE.md,
        height: SIZE.statusHeight,
        flex: '0 0 auto',
        padding: `0 ${SPACE.md}px`,
        borderTop: `1px solid ${COLORS.border}`,
        background: COLORS.panel,
        font: FONT.body,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
      }}
    >
      <div style={{ color, overflow: 'hidden', textOverflow: 'ellipsis', flex: '1 1 auto', minWidth: 0 }}>
        {notice ? (
          <span
            onClick={() => {
              if (notice.componentId) store.select([notice.componentId])
              if (notice.helpAnchor) store.toggleHelp(notice.helpAnchor)
            }}
            style={{ cursor: notice.helpAnchor || notice.componentId ? 'pointer' : 'default' }}
            title={notice.helpAnchor ?? ''}
          >
            {notice.text}
          </span>
        ) : (
          <span style={{ color: COLORS.textFaint }}>就绪</span>
        )}
      </div>

      <button
        type="button"
        onClick={() => store.setPanels({ checksOpen: !snap.panels.checksOpen })}
        title="打开检查详情"
        style={{
          background: 'transparent',
          border: 'none',
          padding: 0,
          font: FONT.body,
          color: summary.tone === 'error' ? COLORS.error : summary.tone === 'warning' ? COLORS.warning : COLORS.textDim,
          cursor: 'pointer',
        }}
      >
        检查：{summary.text}
      </button>

      <div style={{ color: COLORS.textFaint, fontVariantNumeric: 'tabular-nums' }}>
        {snap.fileName ?? '未保存'} · mm / deg · v{snap.revision}
      </div>
    </div>
  )
}

/** 检查结果详情（底栏上方的抽屉；不常驻主界面）。 */
export function ChecksPanel(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  if (!snap.panels.checksOpen) return null
  const report = snap.checks
  const issues = report?.issues ?? []

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: SIZE.statusHeight,
        maxHeight: 220,
        display: 'flex',
        flexDirection: 'column',
        background: COLORS.panelAlt,
        borderTop: `1px solid ${COLORS.border}`,
        zIndex: 15,
      }}
    >
      <PanelTitle right={<Btn label="关闭" subtle onClick={() => store.setPanels({ checksOpen: false })} />}>
        几何检查 {report ? `· 版本 ${report.revision}` : ''}
      </PanelTitle>
      <div style={scrollArea}>
        {!store.ports.checks ? (
          // 检查器由交换校验（05）提供；未接入时**不得**显示"通过"字样（S-9）。
          <div style={{ padding: SPACE.md, font: FONT.aux, color: COLORS.textDim }}>检查器未接入（等待几何检查服务）</div>
        ) : !report ? (
          <div style={{ padding: SPACE.md, font: FONT.aux, color: COLORS.textDim }}>
            尚未运行检查
            <Btn label="运行" subtle onClick={() => store.refreshChecks()} />
          </div>
        ) : issues.length === 0 ? (
          <div style={{ padding: SPACE.md, font: FONT.aux, color: COLORS.textDim }}>本次没有发现问题</div>
        ) : (
          issues.map((issue) => (
            <div
              key={`${issue.ruleId}:${issue.targetIds.join(',')}:${issue.paramKey ?? ''}`}
              style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, padding: `${SPACE.xs}px ${SPACE.md}px`, borderBottom: `1px solid ${COLORS.border}` }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  background: issue.severity === 'error' ? COLORS.error : issue.severity === 'warning' ? COLORS.warning : COLORS.textDim,
                  flex: '0 0 auto',
                }}
              />
              <span style={{ font: FONT.aux, color: COLORS.textFaint, width: 32 }}>{SEVERITY_LABEL[issue.severity]}</span>
              <span style={{ font: FONT.body, color: COLORS.text, flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {issue.message}
              </span>
              <span style={{ font: FONT.numeric, color: COLORS.textDim, whiteSpace: 'nowrap' }}>{formatMeasured(issue.measured)}</span>
              <Badge text={EVIDENCE_LABEL[issue.evidenceLevel].badge} title={`证据等级：${issue.evidenceLevel}`} />
              <Btn
                label="定位"
                subtle
                onClick={() => {
                  store.focusIssue(issue.targetIds, issue.paramKey)
                  store.setPanels({ checksOpen: false })
                }}
              />
              <Btn label="帮助" subtle onClick={() => store.toggleHelp(issue.helpAnchor)} />
            </div>
          ))
        )}
      </div>
    </div>
  )
}
