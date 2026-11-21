/**
 * 部件树（03 §5.5 / P0-2）。
 *
 * 只做派生显示与意图上报：展开/折叠、多选、双击聚焦、隐藏、重命名、删除。
 * 树与视口共用 `selection`（同一时刻两处高亮同一集合），选择不落盘、不进历史。
 */

import { useMemo, useState, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn, Badge, Empty, PanelTitle, scrollArea } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { deriveTree, selfAndDescendants, visibleRows } from '../tree/deriveTree'
import { deleteCommands, renameCommand } from '../commands/builders'

export interface PartTreeProps {
  onFocus: (ids: string[]) => void
}

const ROW_HEIGHT = 22

const TYPE_LABEL: Record<string, string> = {
  asm: '整机',
  body: '机身',
  arm: '机臂',
  wing: '翼面',
  rot: '旋翼',
  prop: '螺旋桨',
  duct: '涵道',
  motor: '电机',
  power: '动力',
  gear: '起落架',
  load: '载荷',
  tilt: '倾转组',
  misc: '其它',
}

const BADGE_TEXT: Record<string, string> = {
  linked: '链',
  instance: '实例',
  rule: '规则',
  unbound: '未绑定',
  'ai-preview': '预览',
}

export function PartTree({ onFocus }: PartTreeProps): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null)

  // 树从**正式文档**派生：拖动过程中树不抖动（拖动只改候选文档）。
  const doc = snap.document
  const roots = useMemo(
    () => deriveTree(doc, { hiddenIds: snap.hiddenIds, previewIds: snap.ai.preview?.affectedIds ?? [] }),
    [doc, snap.hiddenIds, snap.ai.preview],
  )
  const rows = useMemo(() => visibleRows(roots, snap.expandedIds), [roots, snap.expandedIds])

  const commitRename = (): void => {
    if (!renaming) return
    const text = renaming.text.trim()
    if (text && text !== doc.components[renaming.id]?.name) {
      store.run([renameCommand(renaming.id, text)], `重命名 ${text}`)
    }
    setRenaming(null)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <PanelTitle
        right={
          <Btn
            label="删除"
            subtle
            disabled={snap.selection.length === 0}
            title="删除所选 Delete"
            onClick={() => store.run(deleteCommands(snap.selection), '删除所选')}
          />
        }
      >
        部件树
      </PanelTitle>
      <div style={scrollArea}>
        {rows.length === 0 ? (
          <Empty text="空项目" />
        ) : (
          rows.map(({ item, hasChildren, expanded }) => {
            const selected = snap.selection.includes(item.id)
            const hovered = snap.hoverId === item.id
            return (
              <div
                key={item.id}
                onMouseEnter={() => store.setHover(item.id)}
                onMouseLeave={() => store.setHover(null)}
                onDoubleClick={() => onFocus([item.id])}
                onClick={(event) => {
                  if (event.shiftKey || event.ctrlKey || event.metaKey) store.toggleSelect(item.id)
                  else store.select([item.id])
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: SPACE.xs,
                  height: ROW_HEIGHT,
                  paddingLeft: SPACE.xs + item.depth * 12,
                  paddingRight: SPACE.sm,
                  background: selected ? COLORS.selectionFill : hovered ? COLORS.panelAlt : 'transparent',
                  borderLeft: `3px solid ${selected ? COLORS.accent : 'transparent'}`,
                  color: item.hidden ? COLORS.textFaint : COLORS.text,
                  font: selected ? '600 12px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif' : FONT.body,
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
                title={`${item.label} · ${TYPE_LABEL[item.type] ?? item.type}`}
              >
                <span
                  role="button"
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (hasChildren) store.toggleExpanded(item.id)
                  }}
                  style={{ width: 12, color: COLORS.textFaint, font: FONT.aux, textAlign: 'center' }}
                >
                  {hasChildren ? (expanded ? '▾' : '▸') : ''}
                </span>
                <span style={{ flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {renaming && renaming.id === item.id ? (
                    <input
                      autoFocus
                      value={renaming.text}
                      onChange={(e) => setRenaming({ id: item.id, text: e.target.value })}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename()
                        if (e.key === 'Escape') setRenaming(null)
                      }}
                      style={{
                        width: '100%',
                        background: COLORS.panelAlt,
                        border: `1px solid ${COLORS.accentDim}`,
                        borderRadius: 3,
                        color: COLORS.text,
                        font: FONT.body,
                        padding: '0 2px',
                      }}
                    />
                  ) : (
                    item.label
                  )}
                </span>
                {item.badges.map((badge) => (
                  <Badge
                    key={badge}
                    text={BADGE_TEXT[badge] ?? badge}
                    tone={badge === 'ai-preview' ? 'ai' : badge === 'unbound' ? 'warning' : 'neutral'}
                  />
                ))}
                <span
                  role="button"
                  tabIndex={-1}
                  title={item.hidden ? '显示 H' : '隐藏 H'}
                  onClick={(event) => {
                    event.stopPropagation()
                    store.toggleHidden([item.id])
                  }}
                  style={{ width: 16, textAlign: 'center', color: item.hidden ? COLORS.textFaint : COLORS.textDim, font: FONT.aux }}
                >
                  {item.hidden ? '○' : '●'}
                </span>
              </div>
            )
          })
        )}
      </div>
      <div style={{ display: 'flex', gap: SPACE.xs, padding: SPACE.xs, borderTop: `1px solid ${COLORS.border}` }}>
        <Btn label="重命名" subtle disabled={snap.selection.length !== 1} title="重命名 F2" onClick={() => {
          const id = snap.selection[0]
          if (id) setRenaming({ id, text: doc.components[id]?.name ?? '' })
        }} />
        <Btn label="全展" subtle onClick={() => store.setExpanded(rows.flatMap((r) => (r.hasChildren ? [r.item.id] : [])))} />
        <Btn label="收起" subtle onClick={() => store.setExpanded([])} />
        <div style={{ flex: '1 1 auto' }} />
        <Btn
          label="仅显示所选"
          subtle
          disabled={snap.selection.length === 0}
          title="隔离 Shift+H"
          onClick={() => {
            const ids = new Set<string>()
            for (const id of snap.selection) for (const d of selfAndDescendants(roots, id)) ids.add(d)
            store.setIsolated([...ids])
          }}
        />
      </div>
    </div>
  )
}
