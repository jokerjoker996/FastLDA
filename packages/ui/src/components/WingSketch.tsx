import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { setParamCommand, setWingSectionsCommand } from '../commands/builders'
import { redistributeSections, sketchSectionsFromParams, sketchSectionsPayload, validateSketchSections, type SketchSection } from '../wing/sketch'
import { outlineFromSections, planformOutlinePayload, readPlanformOutline, resizeOutlineEdge, sectionsFromPlanformOutline, type PlanPoint } from '../wing/planform'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'

const WIDTH = 560
const HEIGHT = 320

type Drag = { kind: 'outline'; index: number } | { kind: 'section'; index: number; edge: 'leading' | 'trailing' }

export function WingSketch({ componentId, onClose, initialSections, initialOutline }: {
  componentId: string
  onClose: () => void
  initialSections?: SketchSection[]
  initialOutline?: PlanPoint[]
}): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const component = snap.document.components[componentId]
  const [sections, setSections] = useState<SketchSection[]>(() => initialSections ? initialSections.map(section => ({ ...section, source: { ...section.source } })) : component ? sketchSectionsFromParams(component.params) : [])
  const [outline, setOutline] = useState<PlanPoint[]>(() => initialOutline ? initialOutline.map(point => [...point]) : component ? readPlanformOutline(component.params, sections) : [])
  const [sectionCount, setSectionCount] = useState(() => Math.min(12, Math.max(2, sections.length)))
  const [mode, setMode] = useState<'outline' | 'sections'>('outline')
  const [drag, setDrag] = useState<Drag | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null)
  const [selectedEdge, setSelectedEdge] = useState<number | null>(null)
  const [edgeLength, setEdgeLength] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [drawing, setDrawing] = useState(false)
  const [draftPoints, setDraftPoints] = useState<PlanPoint[]>([])
  const [snapGrid, setSnapGrid] = useState(true)
  const [smooth, setSmooth] = useState(component?.params['interpolation'] !== 'linear')

  const [transform] = useState(() => fitSketchView(sections, outline))
  const screen = (x: number, y: number): PlanPoint => [transform.offsetX + x * transform.scale, transform.offsetY - y * transform.scale]
  const worldPoint = (event: ReactPointerEvent<SVGSVGElement>): PlanPoint => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) * WIDTH / rect.width
    const y = (event.clientY - rect.top) * HEIGHT / rect.height
    const raw: PlanPoint = [(x - transform.offsetX) / transform.scale, (transform.offsetY - y) / transform.scale]
    return snapGrid ? [Math.round(raw[0] / 10) * 10, Math.round(raw[1] / 10) * 10] : raw
  }

  const move = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!drag) return
    const [worldX, worldY] = worldPoint(event)
    if (drag.kind === 'outline') {
      setOutline(current => current.map((point, index) => index === drag.index ? [worldX, worldY] : point))
      return
    }
    setSections(current => current.map((section, index) => {
      if (index !== drag.index) return section
      if (drag.edge === 'leading') {
        const trailingX = section.leX - section.chord
        return { ...section, stationSpan: worldY, leX: worldX, chord: worldX - trailingX }
      }
      return { ...section, stationSpan: worldY, chord: section.leX - worldX }
    }))
  }

  const canvasDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!drawing) return
    const point = worldPoint(event)
    setDraftPoints(points => [...points, point])
  }

  const finishDraft = (): void => {
    try {
      const nextOutline = draftPoints.filter((point, index) => index === 0 || Math.hypot(point[0] - draftPoints[index - 1]![0], point[1] - draftPoints[index - 1]![1]) > 1e-6)
      const nextSections = sectionsFromPlanformOutline(nextOutline, sectionCount)
      setOutline(nextOutline)
      setSections(nextSections)
      setSectionCount(nextSections.length)
      setSelected(null)
      setSelectedPoint(null)
      setDrawing(false)
      setDraftPoints([])
      setMode('outline')
      setErrors([])
    } catch (caught) {
      setErrors([caught instanceof Error ? caught.message : '轮廓无法闭合'])
    }
  }

  const apply = (): void => {
    try {
      const nextSections = mode === 'outline' ? sectionsFromPlanformOutline(outline, sectionCount) : sections
      const nextOutline = mode === 'outline' ? outline : outlineFromSections(nextSections)
      const problems = validateSketchSections(nextSections)
      setErrors(problems)
      if (problems.length > 0) return
      const result = store.run([
        setWingSectionsCommand(componentId, sketchSectionsPayload(nextSections)),
        setParamCommand(componentId, 'planformOutline', planformOutlinePayload(nextOutline)),
        setParamCommand(componentId, 'interpolation', smooth ? 'smooth' : 'linear'),
        setParamCommand(componentId, 'spanwiseSubdivisions', smooth ? 4 : 1),
      ], '应用平面草图')
      if (result?.ok) onClose()
      else if (result?.error?.message) setErrors([result.error.message])
    } catch (caught) {
      setErrors([caught instanceof Error ? caught.message : '俯视轮廓无效'])
    }
  }

  const selectedSection = mode === 'sections' && selected !== null ? sections[selected] : undefined
  const updateSelected = (patch: Record<string, unknown>): void => {
    if (selected === null) return
    setSections(current => current.map((section, index) => index === selected ? { ...section, source: { ...section.source, ...patch } } : section))
  }
  const updateSelectedGeometry = (patch: Partial<Pick<SketchSection, 'stationSpan' | 'leX' | 'chord'>>): void => {
    if (selected === null) return
    setSections(current => current.map((section, index) => index === selected ? { ...section, ...patch } : section))
  }
  const showSections = (): void => {
    if (mode === 'sections') return
    try {
      const next = sectionsFromPlanformOutline(outline, sectionCount)
      setSections(next)
      setSectionCount(next.length)
      setMode('sections')
      setSelectedPoint(null)
      setSelected(null)
      setErrors([])
    } catch (caught) {
      setErrors([caught instanceof Error ? caught.message : '截面生成失败'])
    }
  }
  const applySectionCount = (): void => {
    try {
      const next = redistributeSections(sections, sectionCount)
      setSections(next)
      setOutline(outlineFromSections(next))
      setSelected(null)
      setErrors([])
    } catch (caught) {
      setErrors([caught instanceof Error ? caught.message : '截面数量无效'])
    }
  }
  const chooseEdge = (index: number): void => {
    const a = outline[index]!
    const b = outline[(index + 1) % outline.length]!
    setSelectedEdge(index)
    setSelectedPoint(null)
    setEdgeLength(String(Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 100) / 100))
  }
  const applyEdgeLength = (): void => {
    if (selectedEdge === null) return
    try {
      const target = Number(edgeLength)
      setOutline(resizeOutlineEdge(outline, selectedEdge, target))
      setEdgeLength(String(target))
      setErrors([])
    } catch (caught) {
      setErrors([caught instanceof Error ? caught.message : '线条长度无效'])
    }
  }
  const outlinePoints = outline.map(point => screen(...point))
  const leadingPoints = sections.map(section => screen(section.leX, section.stationSpan))
  const trailingPoints = sections.map(section => screen(section.leX - section.chord, section.stationSpan))
  const sectionPolygon = `${leadingPoints.map(point => point.join(',')).join(' ')} ${[...trailingPoints].reverse().map(point => point.join(',')).join(' ')}`

  return (
    <div style={{ borderBottom: `1px solid ${COLORS.border}`, padding: SPACE.md }}>
      <svg aria-label="翼面平面草图" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} style={{ width: '100%', height: 240, background: COLORS.bg, border: `1px solid ${COLORS.border}`, touchAction: 'none', cursor: drawing ? 'crosshair' : 'default' }}
        onPointerDown={canvasDown} onPointerMove={move} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
        {Array.from({ length: 15 }, (_, index) => <line key={`v${index}`} x1={index * 40} y1={0} x2={index * 40} y2={HEIGHT} stroke={COLORS.border} strokeWidth={0.5} />)}
        {Array.from({ length: 9 }, (_, index) => <line key={`h${index}`} x1={0} y1={index * 40} x2={WIDTH} y2={index * 40} stroke={COLORS.border} strokeWidth={0.5} />)}
        {mode === 'outline' ? <polygon points={outlinePoints.map(point => point.join(',')).join(' ')} fill={COLORS.selectionFill} stroke={COLORS.accent} strokeWidth={2} /> : <>
          <polygon points={sectionPolygon} fill={COLORS.selectionFill} stroke="none" />
          <path d={curvePath(leadingPoints, smooth)} fill="none" stroke={COLORS.accent} strokeWidth={2} />
          <path d={curvePath(trailingPoints, smooth)} fill="none" stroke={COLORS.textDim} strokeWidth={2} />
        </>}
        {mode === 'outline' ? outlinePoints.map((point, index) => {
          const next = outlinePoints[(index + 1) % outlinePoints.length]!
          const a = outline[index]!
          const b = outline[(index + 1) % outline.length]!
          return <g key={`edge-${index}`}>
            <line aria-label={`边 ${index + 1}`} x1={point[0]} y1={point[1]} x2={next[0]} y2={next[1]} stroke={selectedEdge === index ? COLORS.warning : 'transparent'} strokeWidth={selectedEdge === index ? 4 : 12} style={{ cursor: 'pointer', pointerEvents: 'stroke' }} onPointerDown={event => { event.stopPropagation(); chooseEdge(index) }} />
            <text x={(point[0] + next[0]) / 2} y={(point[1] + next[1]) / 2 - 5} textAnchor="middle" fontSize="10" fill={COLORS.textDim} style={{ pointerEvents: 'none' }}>{Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]))} mm</text>
          </g>
        }) : null}
        {draftPoints.length > 0 ? <polyline points={draftPoints.map(point => screen(...point).join(',')).join(' ')} fill="none" stroke={COLORS.warning} strokeWidth={2} /> : null}
        {draftPoints.map((point, index) => { const position = screen(...point); return <circle key={`draft-${index}`} cx={position[0]} cy={position[1]} r={4} fill={COLORS.warning} /> })}
        {mode === 'outline' ? outlinePoints.map((point, index) => <circle key={`outline-${index}`} aria-label={`轮廓顶点 ${index + 1}`} cx={point[0]} cy={point[1]} r={6} fill={selectedPoint === index ? COLORS.accent : COLORS.panel} stroke={COLORS.accent} strokeWidth={2} style={{ cursor: 'move' }} onPointerDown={event => {
          event.stopPropagation()
          event.currentTarget.setPointerCapture(event.pointerId)
          setSelectedPoint(index)
          setDrag({ kind: 'outline', index })
        }} />) : sections.map((section, index) => {
          const lead = screen(section.leX, section.stationSpan)
          const trail = screen(section.leX - section.chord, section.stationSpan)
          return <g key={section.sid ?? `new-${index}`}>
            <line x1={lead[0]} y1={lead[1]} x2={trail[0]} y2={trail[1]} stroke={COLORS.borderStrong} strokeDasharray="3 3" />
            {(['leading', 'trailing'] as const).map(edge => {
              const point = edge === 'leading' ? lead : trail
              return <circle key={edge} aria-label={`截面 ${index + 1} ${edge}`} cx={point[0]} cy={point[1]} r={6} fill={selected === index ? COLORS.accent : COLORS.panel} stroke={COLORS.accent} strokeWidth={2} style={{ cursor: 'move' }} onPointerDown={event => {
                event.stopPropagation()
                event.currentTarget.setPointerCapture(event.pointerId)
                setSelected(index)
                setDrag({ kind: 'section', index, edge })
              }} />
            })}
          </g>
        })}
      </svg>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: SPACE.xs, marginTop: SPACE.sm }}>
        <Btn label="轮廓" active={mode === 'outline'} onClick={() => { setMode('outline'); setSelected(null) }} />
        <Btn label="截面与翼型" active={mode === 'sections'} onClick={showSections} />
        <Btn label={drawing ? '取消绘制' : '绘制轮廓'} active={drawing} onClick={() => { setDrawing(!drawing); setDraftPoints([]); setDrag(null); if (!drawing) setMode('outline') }} />
        {drawing ? <Btn label="闭合轮廓" tone="accent" disabled={draftPoints.length < 3} onClick={finishDraft} /> : null}
        <Btn label="捕捉 10 mm" active={snapGrid} onClick={() => setSnapGrid(!snapGrid)} />
        <Btn label="光滑插值" active={smooth} onClick={() => setSmooth(!smooth)} />
        {mode === 'outline' ? <>
          <Btn label="新增顶点" disabled={outline.length >= 12} onClick={() => {
            if (outline.length < 3 || outline.length >= 12) return
            let edge = 0
            for (let index = 1; index < outline.length; index += 1) {
              const a = outline[index]!; const b = outline[(index + 1) % outline.length]!
              const oldA = outline[edge]!; const oldB = outline[(edge + 1) % outline.length]!
              if (Math.hypot(b[0] - a[0], b[1] - a[1]) > Math.hypot(oldB[0] - oldA[0], oldB[1] - oldA[1])) edge = index
            }
            const a = outline[edge]!; const b = outline[(edge + 1) % outline.length]!
            const next = [...outline]; next.splice(edge + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
            setOutline(next); setSelectedPoint(edge + 1)
          }} />
          <Btn label="删除顶点" disabled={selectedPoint === null || outline.length <= 3} onClick={() => {
            if (selectedPoint === null || outline.length <= 3) return
            setOutline(outline.filter((_, index) => index !== selectedPoint)); setSelectedPoint(null)
          }} />
        </> : <>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: SPACE.sm, font: FONT.body, color: COLORS.textDim }}>截面数量
            <input aria-label="截面数量" type="number" min={2} max={12} step={1} value={sectionCount} onChange={event => setSectionCount(Number(event.target.value))} onKeyDown={event => { if (event.key === 'Enter') applySectionCount() }} style={{ width: 56, height: 24, boxSizing: 'border-box', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}`, borderRadius: 4, padding: '0 4px' }} />
          </label>
          <Btn label="应用数量" onClick={applySectionCount} />
          <Btn label="新增截面" onClick={() => {
            if (sections.length >= 12) return
            const ordered = [...sections].sort((a, b) => a.stationSpan - b.stationSpan)
            const a = ordered[Math.floor((ordered.length - 1) / 2)]!
            const b = ordered[Math.min(Math.floor((ordered.length - 1) / 2) + 1, ordered.length - 1)]!
            const created: SketchSection = { stationSpan: a === b ? a.stationSpan + 100 : (a.stationSpan + b.stationSpan) / 2, leX: (a.leX + b.leX) / 2, chord: (a.chord + b.chord) / 2, source: { ...a.source } }
            delete created.source['sid']
            const next = [...sections, created].sort((left, right) => left.stationSpan - right.stationSpan)
            setSections(next)
            setSectionCount(next.length)
            setSelected(next.indexOf(created))
          }} disabled={sections.length >= 12} />
          <Btn label="删除截面" disabled={selected === null || sections.length <= 2} onClick={() => {
            if (selected === null || sections.length <= 2) return
            const next = sections.filter((_, index) => index !== selected)
            setSections(next)
            setSectionCount(next.length)
            setSelected(null)
          }} />
        </>}
        <Btn label="取消" onClick={onClose} />
        <Btn label="应用" tone="accent" onClick={apply} />
      </div>
      {mode === 'outline' && selectedEdge !== null ? <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, marginTop: SPACE.sm, font: FONT.body, color: COLORS.textDim }}>
        <span>边 {selectedEdge + 1}</span>
        <input aria-label="线条长度" type="number" min="0.01" step="1" value={edgeLength} onChange={event => setEdgeLength(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') applyEdgeLength() }} style={{ width: 100, background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}`, padding: '3px 6px' }} />
        <span>mm</span>
        <Btn label="应用长度" onClick={applyEdgeLength} />
      </div> : null}
      {selectedSection ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: SPACE.sm, marginTop: SPACE.md, font: FONT.body, color: COLORS.textDim }}>
        <label>站位 mm<input aria-label="截面站位" type="number" step={1} value={selectedSection.stationSpan} onChange={event => updateSelectedGeometry({ stationSpan: Number(event.target.value) })} style={{ display: 'block', width: '100%', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }} /></label>
        <label>前缘 X mm<input aria-label="前缘 X" type="number" step={1} value={selectedSection.leX} onChange={event => updateSelectedGeometry({ leX: Number(event.target.value) })} style={{ display: 'block', width: '100%', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }} /></label>
        <label>弦长 mm<input aria-label="截面弦长" type="number" min={0.01} step={1} value={selectedSection.chord} onChange={event => updateSelectedGeometry({ chord: Number(event.target.value) })} style={{ display: 'block', width: '100%', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }} /></label>
        <label>翼型<select aria-label="截面翼型" value={String(selectedSection.source['airfoilId'] ?? component?.params['airfoilId'] ?? '')} onChange={event => updateSelected({ airfoilId: event.target.value || undefined })} style={{ display: 'block', width: '100%', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }}>
          <option value="">默认翼型</option>{Object.values(snap.document.airfoils ?? {}).map(airfoil => <option key={airfoil.id} value={airfoil.id}>{airfoil.name}</option>)}
        </select></label>
        <label>扭转 °<input aria-label="截面扭转" type="number" value={Number(selectedSection.source['twistDeg'] ?? 0)} onChange={event => updateSelected({ twistDeg: Number(event.target.value) })} style={{ display: 'block', width: '100%', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }} /></label>
        <label>厚度 ×<input aria-label="截面厚度" type="number" step="0.05" min="0.2" value={Number(selectedSection.source['thicknessScale'] ?? 1)} onChange={event => updateSelected({ thicknessScale: Number(event.target.value) })} style={{ display: 'block', width: '100%', background: COLORS.panel, color: COLORS.text, border: `1px solid ${COLORS.border}` }} /></label>
      </div> : null}
      {errors.length > 0 ? <div style={{ marginTop: SPACE.sm, color: COLORS.error, font: FONT.body }}>{errors[0]}</div> : null}
    </div>
  )
}

function fitSketchView(sections: readonly SketchSection[], outline: readonly PlanPoint[]): { scale: number; offsetX: number; offsetY: number } {
  const xs = [...sections.flatMap(section => [section.leX, section.leX - section.chord]), ...outline.map(point => point[0])]
  const minX = Math.min(...xs, 0)
  const maxX = Math.max(...xs, 1)
  const maxY = Math.max(...sections.map(section => section.stationSpan), ...outline.map(point => point[1]), 1)
  const minY = Math.min(...outline.map(point => point[1]), 0)
  const scale = Math.min((WIDTH - 100) / Math.max(maxX - minX, 1), (HEIGHT - 80) / Math.max(maxY - minY, 1))
  const offsetX = (WIDTH - (maxX - minX) * scale) / 2 - minX * scale
  return { scale, offsetX, offsetY: HEIGHT - 40 + minY * scale }
}

function curvePath(points: readonly PlanPoint[], smooth: boolean): string {
  if (points.length === 0) return ''
  if (!smooth || points.length < 3) return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0]},${point[1]}`).join(' ')
  let path = `M${points[0]![0]},${points[0]![1]}`
  for (let index = 0; index + 1 < points.length; index += 1) {
    const p0 = points[Math.max(0, index - 1)]!
    const p1 = points[index]!
    const p2 = points[index + 1]!
    const p3 = points[Math.min(points.length - 1, index + 2)]!
    const c1: PlanPoint = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2: PlanPoint = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    path += ` C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${p2[0]},${p2[1]}`
  }
  return path
}
