import { useState, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { buildScene, worldTransforms } from '../scene/sceneModel'
import { axisDirections, rotateFrames, type AxisId } from '../interaction/transform'
import { isolateSingleComponentFrames } from '../interaction/isolation'
import { IDENTITY_TRANSFORM } from '../math/vec'
import {
  arrayComponentCommand,
  coaxialComponentCommand,
  mirrorComponentCommand,
  setFrameCommands,
} from '../commands/builders'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'
import type { CommandResultLike } from '../ports'

export type OperationKind = 'rotate' | 'mirror' | 'array' | 'coaxial'

const inputStyle = {
  width: '100%', height: 24, boxSizing: 'border-box', background: COLORS.panel,
  border: `1px solid ${COLORS.border}`, borderRadius: 4, color: COLORS.text,
  font: FONT.numeric, padding: `0 ${SPACE.sm}px`,
} as const

export function OperationForm({ operation, onClose }: { operation: OperationKind; onClose: () => void }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const id = snap.selection[0]
  const component = id ? snap.document.components[id] : undefined
  const initialPart = id ? buildScene(snap.document).byId[id] : undefined
  const [axis, setAxis] = useState<AxisId>('z')
  const [angle, setAngle] = useState(45)
  const [plane, setPlane] = useState<'xy' | 'xz' | 'yz'>('yz')
  const [count, setCount] = useState(4)
  const [radius, setRadius] = useState(300)
  const [center, setCenter] = useState<[number, number, number]>([0, 0, 0])
  const [spacing, setSpacing] = useState(120)
  const [linkPolicy, setLinkPolicy] = useState<'instance' | 'independent'>('instance')
  const [rotateMembers, setRotateMembers] = useState(true)
  const [alternateSpin, setAlternateSpin] = useState(true)

  if (!id || !component) return null
  const componentId = id
  const selectedComponent = component

  const apply = (): void => {
    let result: CommandResultLike | null = null
    if (operation === 'rotate') {
      const transforms = worldTransforms(snap.document)
      const parentWorld = selectedComponent.parentId
        ? transforms[selectedComponent.parentId] ?? IDENTITY_TRANSFORM
        : IDENTITY_TRANSFORM
      const direction = axisDirections('world')[axis]
      const patches = isolateSingleComponentFrames(snap.document, rotateFrames(
        [{ component: selectedComponent, parentWorld }],
        initialPart?.center ?? [0, 0, 0], direction, angle, 'local',
      ), snap.transformScope)
      result = store.run(setFrameCommands(patches), '数值旋转')
    } else if (operation === 'mirror') {
      result = store.run([mirrorComponentCommand(componentId, plane, linkPolicy, center, snap.transformScope === 'assembly')], '镜像复制')
    } else if (operation === 'array') {
      result = store.run([arrayComponentCommand({
        componentId, count, axis, center, radiusMm: radius,
        startAngleDeg: 0, rotateMembers, linkPolicy,
      })], '环形阵列')
    } else {
      result = store.run([coaxialComponentCommand(componentId, spacing, alternateSpin, linkPolicy)], '共轴复制')
    }
    if (result?.ok) onClose()
  }

  return (
    <div style={{ minWidth: 280, padding: SPACE.md, display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
      <div style={{ font: FONT.panelTitle, color: COLORS.text }}>
        {{ rotate: '数值旋转', mirror: '镜像复制', array: '环形阵列', coaxial: '共轴复制' }[operation]}
      </div>
      {operation === 'mirror' ? (
        <>
          <Field label="对称平面">
            <select aria-label="对称平面" value={plane} onChange={event => setPlane(event.target.value as typeof plane)} style={inputStyle}>
              <option value="yz">YZ</option><option value="xz">XZ</option><option value="xy">XY</option>
            </select>
          </Field>
          <Field label="原点 XYZ">
            <div style={{ display: 'flex', gap: SPACE.xs }}>
              {center.map((value, index) => (
                <input key={index} aria-label={`镜像原点 ${'XYZ'[index]}`} type="number" value={value} style={inputStyle} onChange={event => {
                  const next = [...center] as [number, number, number]
                  next[index] = Number(event.target.value)
                  setCenter(next)
                }} />
              ))}
            </div>
          </Field>
        </>
      ) : null}
      {operation === 'rotate' || operation === 'array' ? (
        <Field label="转轴">
          <select aria-label="转轴" value={axis} onChange={event => setAxis(event.target.value as AxisId)} style={inputStyle}>
            <option value="x">X</option><option value="y">Y</option><option value="z">Z</option>
          </select>
        </Field>
      ) : null}
      {operation === 'rotate' ? <NumberField label="角度" unit="°" value={angle} onChange={setAngle} /> : null}
      {operation === 'array' ? (
        <>
          <NumberField label="总数量" value={count} onChange={value => setCount(Math.round(value))} min={2} max={24} />
          <NumberField label="半径" unit="mm" value={radius} onChange={setRadius} min={1} />
          <Field label="中心 XYZ">
            <div style={{ display: 'flex', gap: SPACE.xs }}>
              {center.map((value, index) => (
                <input key={index} aria-label={`中心 ${'XYZ'[index]}`} type="number" value={value} style={inputStyle} onChange={event => {
                  const next = [...center] as [number, number, number]
                  next[index] = Number(event.target.value)
                  setCenter(next)
                }} />
              ))}
            </div>
          </Field>
          <label style={{ font: FONT.body, color: COLORS.textDim }}>
            <input type="checkbox" checked={rotateMembers} onChange={event => setRotateMembers(event.target.checked)} /> 跟随朝向
          </label>
        </>
      ) : null}
      {operation === 'coaxial' ? (
        <>
          <NumberField label="间距" unit="mm" value={spacing} onChange={setSpacing} />
          <label style={{ font: FONT.body, color: COLORS.textDim }}>
            <input type="checkbox" checked={alternateSpin} onChange={event => setAlternateSpin(event.target.checked)} /> 交替旋向
          </label>
        </>
      ) : null}
      {operation !== 'rotate' ? (
        <Field label="参数关系">
          <select aria-label="参数关系" value={linkPolicy} onChange={event => setLinkPolicy(event.target.value as typeof linkPolicy)} style={inputStyle}>
            <option value="instance">关联</option><option value="independent">独立</option>
          </select>
        </Field>
      ) : null}
      <div style={{ display: 'flex', gap: SPACE.sm, justifyContent: 'flex-end' }}>
        <Btn label="取消" onClick={onClose} />
        <Btn label="应用" tone="accent" onClick={apply} />
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, font: FONT.body, color: COLORS.textDim }}><span style={{ width: 64 }}>{label}</span><span style={{ flex: 1 }}>{children}</span></label>
}

function NumberField({ label, unit, value, onChange, min, max }: { label: string; unit?: string; value: number; onChange: (value: number) => void; min?: number; max?: number }): ReactNode {
  return (
    <Field label={label}>
      <span style={{ display: 'flex', alignItems: 'center', gap: SPACE.xs }}>
        <input aria-label={label} type="number" value={value} min={min} max={max} onChange={event => onChange(Number(event.target.value))} style={inputStyle} />
        {unit ? <span>{unit}</span> : null}
      </span>
    </Field>
  )
}
