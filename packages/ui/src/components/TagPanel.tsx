/**
 * TAG / 规则区（左栏第二分区）：只放分类按钮，不放解释性文字（S-2 / 03 §4.1）。
 *
 * 添加类按钮 → `component.create`；布局类按钮 → `relation.upsert`。
 * 倾转只暴露"倾转轴 + 倾转角"，**不会**把角度塞进 `frame.rotationDeg`（01 §5.9 第 7 行）。
 */

import { type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn, PanelTitle, scrollArea } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { createCommand, createDuctAssemblyCommands } from '../commands/builders'

const ADD_TYPES: { type: string; label: string }[] = [
  { type: 'arm', label: '机臂' },
  { type: 'body', label: '机身' },
  { type: 'wing', label: '翼面' },
  { type: 'rot', label: '旋翼' },
  { type: 'duct', label: '涵道' },
]

export function TagPanel(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const parentId = snap.selection.length === 1 ? (snap.selection[0] as string) : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <PanelTitle>添加</PanelTitle>
      <div style={{ ...scrollArea, padding: SPACE.sm }}>
        <GroupLabel text="添加" />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: SPACE.xs }}>
          {ADD_TYPES.map((t) => (
            <Btn
              key={t.type}
              label={t.label}
              onClick={() => store.run(t.type === 'duct' ? createDuctAssemblyCommands(parentId) : [createCommand({ parentId, type: t.type, name: t.label })], `添加${t.label}`)}
              style={{ justifyContent: 'center' }}
            />
          ))}
        </div>
        <GroupLabel text="显示" />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: SPACE.xs }}>
          <Btn label="隐藏 H" disabled={snap.selection.length === 0} onClick={() => store.toggleHidden(snap.selection)} />
          <Btn
            label="隔离 Shift+H"
            disabled={snap.selection.length === 0}
            onClick={() => store.setIsolated(snap.selection)}
          />
        </div>
      </div>
    </div>
  )
}

function GroupLabel({ text }: { text: string }): ReactNode {
  return <div style={{ font: FONT.aux, color: COLORS.textFaint, margin: `${SPACE.md}px 0 ${SPACE.xs}px` }}>{text}</div>
}

