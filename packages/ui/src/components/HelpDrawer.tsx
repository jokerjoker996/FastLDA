/**
 * 帮助抽屉（P0-10 / S-8）。
 *
 * 锚点解析：命中 → 滚到该节；未命中 → 打开首页并在顶部提示「该条目暂无说明」（绝不空白页，
 * 也不静默死链，03 §5.12 的解析规则）。检查项的锚点由交换校验的 registry 提供，界面只透传。
 */

import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn, scrollArea } from './common'
import { COLORS, FONT, SPACE, SIZE } from '../styles/tokens'
import { HELP_HOME_ANCHOR, findHelpSection, helpIndex, type HelpSection } from '../help/helpContent'
import { KEYMAP_GROUPS, keymapTable } from '../keys/keymap'

export function HelpDrawer(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const anchor = snap.panels.helpAnchor
  const target = anchor ? findHelpSection(anchor) : null
  const fallback = findHelpSection(HELP_HOME_ANCHOR)
  const section: HelpSection | null = target ?? fallback
  const containerRef = useRef<HTMLDivElement | null>(null)
  const index = useMemo(() => helpIndex(), [])
  const missing = Boolean(anchor) && !target

  useEffect(() => {
    if (!snap.panels.helpOpen) return
    const el = containerRef.current
    if (el) el.scrollTop = 0
  }, [snap.panels.helpOpen, anchor])

  if (!snap.panels.helpOpen) return null

  return (
    <div
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: SIZE.statusHeight,
        width: Math.min(420, Math.max(320, snap.panels.rightWidth)),
        display: 'flex',
        flexDirection: 'column',
        background: COLORS.panel,
        borderLeft: `1px solid ${COLORS.borderStrong}`,
        boxShadow: '-8px 0 24px rgba(32,41,50,0.16)',
        zIndex: 30,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 32, padding: `0 ${SPACE.md}px`, borderBottom: `1px solid ${COLORS.border}` }}>
        <span style={{ font: FONT.panelTitle, color: COLORS.text }}>帮助</span>
        <div style={{ display: 'flex', gap: SPACE.xs }}>
          <Btn label="首页" subtle onClick={() => store.toggleHelp(HELP_HOME_ANCHOR)} />
          <Btn label="关闭" subtle onClick={() => store.toggleHelp(null)} />
        </div>
      </div>

      <div ref={containerRef} style={{ ...scrollArea, padding: SPACE.md, display: 'flex', flexDirection: 'column', gap: SPACE.md }}>
        {missing ? (
          <div style={{ font: FONT.aux, color: COLORS.warning }}>该条目暂无说明</div>
        ) : null}

        {section ? (
          <div>
            <div style={{ font: FONT.title, color: COLORS.text, marginBottom: SPACE.sm }}>{section.title}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xs }}>
              {section.lines.map((line, i) => (
                <div key={i} style={{ font: FONT.body, color: COLORS.textDim, lineHeight: '18px' }}>
                  · {line}
                </div>
              ))}
            </div>
            {section.anchor === 'help/keys/overview' ? <KeymapTable /> : null}
          </div>
        ) : null}

        <div style={{ borderTop: `1px solid ${COLORS.border}`, paddingTop: SPACE.md }}>
          <div style={{ font: FONT.panelTitle, color: COLORS.textDim, marginBottom: SPACE.sm }}>目录</div>
          {index.map((group) => (
            <div key={group.group} style={{ marginBottom: SPACE.sm }}>
              <div style={{ font: FONT.aux, color: COLORS.textFaint }}>{group.group}</div>
              {group.sections.map((entry) => (
                <button
                  key={entry.anchor}
                  type="button"
                  onClick={() => store.toggleHelp(entry.anchor)}
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: `2px ${SPACE.sm}px`,
                    background: 'transparent',
                    border: 'none',
                    color: entry.anchor === section?.anchor ? COLORS.accent : COLORS.textDim,
                    font: FONT.body,
                    cursor: 'pointer',
                  }}
                >
                  {entry.title}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 快捷键表：**逐字来自 `KEYMAP`**（A-20：帮助与实现同源，不可能漂移）。 */
function KeymapTable(): ReactNode {
  const rows = keymapTable()
  return (
    <div style={{ marginTop: SPACE.md }}>
      {KEYMAP_GROUPS.map((group) => {
        const items = rows.filter((r) => r.group === group)
        if (items.length === 0) return null
        return (
          <div key={group} style={{ marginBottom: SPACE.sm }}>
            <div style={{ font: FONT.aux, color: COLORS.textFaint, marginBottom: 2 }}>{group}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '84px 1fr', gap: `2px ${SPACE.sm}px` }}>
              {items.map((row) => (
                <FragmentRow key={`${group}:${row.display}:${row.label}`} shortcut={row.display} label={row.label} />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function FragmentRow({ shortcut, label }: { shortcut: string; label: string }): ReactNode {
  return (
    <>
      <span style={{ font: FONT.numeric, color: COLORS.text }}>{shortcut}</span>
      <span style={{ font: FONT.body, color: COLORS.textDim }}>{label}</span>
    </>
  )
}
