/**
 * AI 面板（03 §5.3 第二条预览通道 / P0-9）。
 *
 * - 默认收起；展开时挤占右栏（不做悬浮窗，避免遮挡模型）。
 * - 预览与拖动 shadow 是**两条通道**：AI 预览可存活多秒，带「接受 / 拒绝」。
 * - 拒绝不产生历史；接受是一次事务、一次撤销；版本过期必须拒绝（A-14/A-15/A-16）。
 */

import { type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Badge, Btn, PanelTitle, scrollArea } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { AiSettings } from './AiSettings'

export function AiPanel(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const preview = snap.ai.preview

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto', borderTop: `1px solid ${COLORS.border}` }}>
      <PanelTitle
        right={
          <Btn label="收起" subtle onClick={() => store.setPanels({ aiOpen: false })} />
        }
      >
        AI 设计
      </PanelTitle>
      <div style={{ ...scrollArea, padding: SPACE.md, display: 'flex', flexDirection: 'column', gap: SPACE.md }}>
        <AiSettings />

        <textarea
          value={snap.ai.prompt}
          placeholder="描述要做的改动"
          onChange={(event) => store.setAiPrompt(event.target.value)}
          rows={4}
          style={{
            width: '100%',
            resize: 'vertical',
            background: COLORS.panelAlt,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 4,
            color: COLORS.text,
            font: FONT.body,
            padding: SPACE.sm,
          }}
        />

        <div style={{ display: 'flex', gap: SPACE.xs }}>
          <Btn
            label={snap.ai.busy ? '请求中…' : '生成预览'}
            tone="accent"
            disabled={snap.ai.busy || snap.ai.prompt.trim().length === 0}
            onClick={() => {
              void store.requestAi()
            }}
          />
          <Btn label="帮助" subtle onClick={() => store.toggleHelp('help/ai/overview')} />
        </div>

        {snap.ai.message ? <div style={{ font: FONT.aux, color: COLORS.warning }}>{snap.ai.message}</div> : null}

        {preview ? (
          <div style={{ border: `1px solid ${COLORS.ai}`, borderRadius: 4, padding: SPACE.sm, display: 'flex', flexDirection: 'column', gap: SPACE.xs }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.xs }}>
              <Badge text="预览" tone="ai" />
              <span style={{ font: FONT.aux, color: COLORS.textDim }}>版本 {preview.baseRevision}</span>
            </div>
            <div style={{ font: FONT.body, color: COLORS.text }}>{preview.summary || '预览已生成'}</div>
            <div style={{ font: FONT.aux, color: COLORS.textFaint }}>
              {preview.commands.length} 条命令 · 影响 {preview.affectedIds.length} 个部件
            </div>
            <div style={{ display: 'flex', gap: SPACE.xs, marginTop: SPACE.xs }}>
              <Btn label="接受" tone="accent" onClick={() => store.applyAiPreview()} />
              <Btn label="拒绝" onClick={() => store.rejectAiPreview()} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
