import type { ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { setParamCommand } from '../commands/builders'
import type { ComponentLike } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'

/** 几何与气动共用文档中的同一个翼型引用；缺省由求解器关联。 */
export function RotorAirfoilField({ component }: { component: ComponentLike }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const airfoils = Object.values(store.activeDoc(snap).airfoils ?? {})
  return (
    <div style={{ padding: `${SPACE.sm}px ${SPACE.md}px`, borderBottom: `1px solid ${COLORS.border}` }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, font: FONT.body }}>
        <span style={{ width: 82, color: COLORS.textDim }}>气动翼型</span>
        <select
          aria-label="旋翼气动翼型"
          value={String(component.params.airfoilId ?? '')}
          onChange={event => store.run([setParamCommand(component.id, 'airfoilId', event.target.value)], '设置旋翼气动翼型')}
          style={{ flex: 1, minWidth: 0, background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }}
        >
          <option value="">随主翼／唯一翼型</option>
          {airfoils.map(airfoil => <option key={airfoil.id} value={airfoil.id}>{airfoil.name}</option>)}
        </select>
      </label>
    </div>
  )
}
