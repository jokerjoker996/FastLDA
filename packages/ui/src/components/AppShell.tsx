/**
 * 五区界面骨架（03 §4.1 / P0-1）。
 *
 * ```
 * ┌────────────────────────────────────────────┐
 * │ 顶部工具栏                                  │
 * ├──────────┬─────────────────────┬───────────┤
 * │ 左栏      │ 视口                 │ 右栏       │
 * │ 部件树    │                     │ 参数 / AI  │
 * │ TAG 规则  │                     │           │
 * ├──────────┴─────────────────────┴───────────┤
 * │ 底部状态栏                                  │
 * └────────────────────────────────────────────┘
 * ```
 * 只允许三处可拖分隔（左栏、右栏），不做任意停靠布局（与"简洁"原则冲突）。
 */

import { type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn, Splitter } from './common'
import { COLORS, FONT, SIZE, SPACE } from '../styles/tokens'
import { Toolbar } from './Toolbar'
import { PartTree } from './PartTree'
import { TagPanel } from './TagPanel'
import { ParamPanel } from './ParamPanel'
import { AiPanel } from './AiPanel'
import { Viewport } from './Viewport'
import { ChecksPanel, StatusBar } from './StatusBar'
import { HelpDrawer } from './HelpDrawer'
import { AeroLab } from './AeroLab'
import { AgentWorkspace } from './AgentWorkspace'

export interface AppShellProps {
  onFitView: () => void
  onNewFromTemplate: (templateId: string) => void
}

export function AppShell({ onFitView, onNewFromTemplate }: AppShellProps): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()

  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minHeight: 0,
        background: COLORS.bg,
        color: COLORS.text,
        font: FONT.body,
        overflow: 'hidden',
      }}
    >
      <Toolbar onFitView={onFitView} onNewFromTemplate={onNewFromTemplate} />

      {snap.panels.agentWorkspaceOpen ? <AgentWorkspace /> : (
        <div style={{ display: 'flex', flex: '1 1 auto', minHeight: 0 }}>
          <div
            style={{
              width: snap.panels.leftWidth,
              flex: `0 0 ${snap.panels.leftWidth}px`,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              background: COLORS.panel,
              borderRight: `1px solid ${COLORS.border}`,
            }}
          >
            <div style={{ display: 'flex', gap: SPACE.xs, padding: SPACE.xs, borderBottom: `1px solid ${COLORS.border}` }}>
              <Btn label="部件" active={snap.panels.leftTab === 'tree'} onClick={() => store.setPanels({ leftTab: 'tree' })} />
              <Btn label="添加" active={snap.panels.leftTab === 'tag'} onClick={() => store.setPanels({ leftTab: 'tag' })} />
            </div>
            {snap.panels.leftTab === 'tree' ? <PartTree onFocus={(ids) => store.select(ids)} /> : <TagPanel />}
          </div>

          <Splitter
            orientation="vertical"
            onDelta={(delta) =>
              store.setPanels({
                leftWidth: clampPanel(snap.panels.leftWidth + delta, SIZE.minLeftWidth, SIZE.maxLeftWidth),
              })
            }
          />

          <Viewport />

          <Splitter
            orientation="vertical"
            onDelta={(delta) =>
              store.setPanels({
                rightWidth: clampPanel(snap.panels.rightWidth - delta, SIZE.minRightWidth, SIZE.maxRightWidth),
              })
            }
          />

          <div
            style={{
              width: snap.panels.rightWidth,
              flex: `0 0 ${snap.panels.rightWidth}px`,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              background: COLORS.panel,
              borderLeft: `1px solid ${COLORS.border}`,
            }}
          >
            {snap.panels.aiOpen ? (
              <div style={{ display: 'flex', flexDirection: 'column', flex: '1 1 60%', minHeight: 0, overflow: 'hidden' }}>
                <AiPanel />
              </div>
            ) : null}
            <div style={{ display: 'flex', flexDirection: 'column', flex: snap.panels.aiOpen ? '1 1 40%' : '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
              <ParamPanel />
            </div>
          </div>
        </div>
      )}

      <StatusBar />
      <ChecksPanel />
      <HelpDrawer />
      {snap.panels.aeroOpen && !snap.panels.agentWorkspaceOpen ? (
        <div style={{ position: 'absolute', left: 24, top: 48, right: 24, bottom: 36, zIndex: 20 }}>
          <AeroLab />
        </div>
      ) : null}
    </div>
  )
}

function clampPanel(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}
