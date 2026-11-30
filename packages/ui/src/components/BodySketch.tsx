import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { customSectionAt, normalizeCustomLoop, rectangularBodySections, type PartSection } from '@fastlda/geometry'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { setParamCommand, setParamsCommand } from '../commands/builders'
import { parsePlanarFile } from '../wing/planImport'
import { Btn } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'

function editableSections(component: { params: Record<string, unknown> }): PartSection[] {
  const raw = Array.isArray(component.params.sections) ? component.params.sections : []
  const source = raw.length >= 3 ? raw : rectangularBodySections()
  return source.map((value, index) => {
    const section = value as PartSection
    if (section.family === 'custom' && section.customLoop) return customSectionAt(section.station, section.customLoop)
    const loop = [[-section.width / 2, -section.height / 2], [section.width / 2, -section.height / 2], [section.width / 2, section.height / 2], [-section.width / 2, section.height / 2]] as [number, number][]
    return customSectionAt(index / Math.max(1, source.length - 1), loop)
  })
}

export function BodySketch({ componentId }: { componentId: string }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const component = snap.document.components[componentId]
  const [open, setOpen] = useState(false)
  const [sections, setSections] = useState<PartSection[]>(() => component ? editableSections(component) : [])
  const [selected, setSelected] = useState(0)
  const [selectedPoint, setSelectedPoint] = useState(0)
  const [length, setLength] = useState(() => Number(component?.params.length ?? 700))
  const [dragging, setDragging] = useState<number | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const fileRef = useRef<HTMLInputElement | null>(null)
  const selectedSection = sections[selected] ?? sections[0]
  const transform = useMemo(() => {
    const loop = selectedSection?.customLoop ?? []
    if (!loop.length) return { minY: -1, minZ: -1, scale: 1, width: 1, height: 1 }
    const minY = Math.min(...loop.map(point => point[0])); const maxY = Math.max(...loop.map(point => point[0]))
    const minZ = Math.min(...loop.map(point => point[1])); const maxZ = Math.max(...loop.map(point => point[1]))
    const width = Math.max(maxY - minY, 1); const height = Math.max(maxZ - minZ, 1)
    return { minY, minZ, width, height, scale: Math.min(250 / width, 180 / height) }
  }, [selectedSection])
  const screen = (point: [number, number]): [number, number] => [25 + (point[0] - transform.minY) * transform.scale, 205 - (point[1] - transform.minZ) * transform.scale]
  const updateSelected = (section: PartSection): void => setSections(current => current.map((item, index) => index === selected ? section : item))
  const move = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (dragging === null || !selectedSection?.customLoop) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) * 300 / rect.width
    const y = (event.clientY - rect.top) * 230 / rect.height
    const point: [number, number] = [transform.minY + (x - 25) / transform.scale, transform.minZ + (205 - y) / transform.scale]
    const loop = selectedSection.customLoop.map((item, index) => index === dragging ? point : item)
    const width = Math.max(...loop.map(item => item[0])) - Math.min(...loop.map(item => item[0]))
    const height = Math.max(...loop.map(item => item[1])) - Math.min(...loop.map(item => item[1]))
    updateSelected({ ...selectedSection, customLoop: loop, width, height })
  }
  const addSection = (): void => {
    if (sections.length >= 8) return
    let index = 0; let gap = 0
    for (let i = 1; i < sections.length; i += 1) {
      const current = sections[i]!.station - sections[i - 1]!.station
      if (current > gap) { gap = current; index = i - 1 }
    }
    const left = sections[index]!
    const right = sections[index + 1]!
    const added = { ...left, customLoop: left.customLoop?.map(point => [...point] as [number, number]), station: (left.station + right.station) / 2 }
    const next = [...sections]; next.splice(index + 1, 0, added)
    setSections(next); setSelected(index + 1); setSelectedPoint(0)
  }
  const removeSection = (): void => {
    if (sections.length <= 3) return
    const next = sections.filter((_item, index) => index !== selected)
    setSections(next); setSelected(Math.max(0, Math.min(next.length - 1, selected))); setSelectedPoint(0)
  }
  const importProfile = async (file: File): Promise<void> => {
    try {
      const contours = parsePlanarFile(await file.text(), file.name)
      const area = (points: [number, number][]): number => Math.abs(points.reduce((sum, point, index) => {
        const next = points[(index + 1) % points.length]!
        return sum + point[0] * next[1] - next[0] * point[1]
      }, 0))
      const contour = contours.filter(item => item.points.length >= 3).sort((a, b) => area(b.points) - area(a.points))[0]
      if (!contour) throw new Error('文件中没有可用闭合轮廓')
      updateSelected(customSectionAt(selectedSection?.station ?? 0, contour.points))
      setSelectedPoint(0); setErrors([])
    } catch (error) { setErrors([error instanceof Error ? error.message : String(error)]) }
  }
  const apply = (): void => {
    try {
      if (!Number.isFinite(length) || length <= 0) throw new Error('机身长度必须大于 0')
      const normalized = sections.map(section => customSectionAt(section.station, section.customLoop ?? []))
      const ordered = [...normalized].sort((a, b) => a.station - b.station)
      for (let index = 1; index < ordered.length; index += 1) if (!(ordered[index]!.station > ordered[index - 1]!.station)) throw new Error('站位必须严格递增')
      const result = store.run([setParamsCommand([
        { componentId, param: 'length', value: length },
        { componentId, param: 'shape', value: 'custom' },
        { componentId, param: 'sections', value: ordered as unknown as Record<string, unknown>[] },
        { componentId, param: 'noseCap', value: 'flat' },
        { componentId, param: 'tailCap', value: 'flat' },
      ])], '应用自定义机身草图')
      if (result?.ok) { setErrors([]); setOpen(false) }
      else if (result?.error?.message) setErrors([result.error.message])
    } catch (error) { setErrors([error instanceof Error ? error.message : String(error)]) }
  }
  if (!component) return null
  return <div style={{ borderBottom: `1px solid ${COLORS.border}`, padding: SPACE.md }}>
    <div style={{ display: 'flex', gap: SPACE.xs }}><Btn label={open ? '收起机身草图' : '自定义机身草图'} active={open} onClick={() => { if (component) { setSections(editableSections(component)); setSelected(0) }; setOpen(!open) }} /><Btn label="快速椭球" onClick={() => { store.run([setParamCommand(componentId, 'shape', 'ellipsoid')], '切换快速机身'); setOpen(false) }} /></div>
    {open && selectedSection?.customLoop ? <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: SPACE.xs, marginTop: SPACE.sm }}><Btn label="添加截面" disabled={sections.length >= 8} onClick={addSection} /><Btn label="删除截面" disabled={sections.length <= 3} onClick={removeSection} /><Btn label="导入 DXF/SVG" onClick={() => fileRef.current?.click()} /><Btn label="加点" onClick={() => { const loop = selectedSection.customLoop!; const next = [...loop]; next.splice(selectedPoint + 1, 0, [(loop[selectedPoint]![0] + loop[(selectedPoint + 1) % loop.length]![0]) / 2, (loop[selectedPoint]![1] + loop[(selectedPoint + 1) % loop.length]![1]) / 2]); updateSelected({ ...selectedSection, customLoop: next }); setSelectedPoint(selectedPoint + 1) }} /><Btn label="删点" disabled={selectedSection.customLoop.length <= 3} onClick={() => { updateSelected({ ...selectedSection, customLoop: selectedSection.customLoop!.filter((_point, index) => index !== selectedPoint) }); setSelectedPoint(0) }} /></div>
      <input ref={fileRef} type="file" accept=".dxf,.svg" style={{ display: 'none' }} onChange={event => { const file = event.target.files?.[0]; if (file) void importProfile(file); event.target.value = '' }} />
      <div style={{ display: 'flex', gap: SPACE.xs, marginTop: SPACE.sm, alignItems: 'center' }}><select aria-label="机身截面" value={selected} onChange={event => { setSelected(Number(event.target.value)); setSelectedPoint(0) }}>{sections.map((section, index) => <option key={index} value={index}>截面 {index + 1} · x={section.station.toFixed(3)}</option>)}</select><input aria-label="归一化站位" type="number" min={0} max={1} step={0.01} value={selectedSection.station} onChange={event => updateSelected({ ...selectedSection, station: Number(event.target.value) })} /><input aria-label="机身草图长度" type="number" min={1} value={length} onChange={event => setLength(Number(event.target.value))} /><span style={{ font: FONT.aux }}>mm</span></div>
      <svg aria-label="机身截面草图" viewBox="0 0 300 230" onPointerMove={move} onPointerUp={() => setDragging(null)} onPointerCancel={() => setDragging(null)} style={{ width: '100%', height: 230, marginTop: SPACE.sm, background: COLORS.bg, border: `1px solid ${COLORS.border}`, touchAction: 'none' }}>
        <polygon points={selectedSection.customLoop.map(point => screen(point).join(',')).join(' ')} fill={COLORS.selectionFill} stroke={COLORS.accent} strokeWidth={2} />
        {selectedSection.customLoop.map((point, index) => { const position = screen(point); return <circle key={index} aria-label={`机身点 ${index + 1}`} cx={position[0]} cy={position[1]} r={6} fill={selectedPoint === index ? COLORS.accent : COLORS.panel} stroke={COLORS.accent} strokeWidth={2} style={{ cursor: 'move' }} onPointerDown={event => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); setSelectedPoint(index); setDragging(index) }} /> })}
      </svg>
      <div style={{ display: 'flex', gap: SPACE.xs, marginTop: SPACE.sm }}><Btn label="应用自定义机身" tone="accent" onClick={apply} /><Btn label="取消" onClick={() => setOpen(false)} /></div>
      {errors.length ? <div style={{ marginTop: SPACE.sm, color: COLORS.error, font: FONT.body }}>{errors.join('；')}</div> : null}
    </> : null}
  </div>
}
