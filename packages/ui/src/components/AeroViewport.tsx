/** 自研气动结果视口：精细整机网格、Cp、局部升力、诱导速度、马蹄涡与连续滑流。 */
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { AeroDisplayMeshData, AeroResultData, AeroWakeData, Vec3 } from '../ports'
import {
  DEFAULT_CAMERA, cameraBasis, fitView, orbitBy, panBy, projectPoint, zoomBy,
  type OrbitCamera,
} from '../scene/camera'
import { COLORS, FONT } from '../styles/tokens'
import { aeroColor, aeroColorRgb } from './aeroColors'

export interface AeroLayers {
  bodyCp: boolean
  wingLift: boolean
  filaments: boolean
  downwash: boolean
  wakes: boolean
}

interface Size { width: number; height: number }
type Rgb = [number, number, number]

function add(a: Vec3, b: Vec3): Vec3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
function scale(a: Vec3, s: number): Vec3 { return [a[0] * s, a[1] * s, a[2] * s] }
function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
function length(a: Vec3): number { return Math.hypot(...a) }
function normalize(a: Vec3): Vec3 { const n = length(a); return n > 1e-12 ? scale(a, 1 / n) : [0, 0, 1] }
function cross(a: Vec3, b: Vec3): Vec3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
function clamp01(value: number): number { return Math.max(0, Math.min(1, value)) }

function colorRgb(value: number, min: number, max: number): Rgb {
  return aeroColorRgb(value, min, max)
}

function rgbString(rgb: Rgb, brightness = 1, alpha = 1): string {
  const channel = (value: number): number => Math.round(Math.max(0, Math.min(255, value * brightness)))
  return `rgba(${channel(rgb[0])},${channel(rgb[1])},${channel(rgb[2])},${alpha})`
}

function color(value: number, min: number, max: number): string {
  return aeroColor(value, min, max)
}

function flowColor(ratio: number): string {
  const [r, g, b] = aeroColorRgb(clamp01(ratio), 0, 1).map(Math.round)
  return `rgba(${r},${g},${b},0.68)`
}

function meshVertex(mesh: AeroDisplayMeshData, vertex: number): Vec3 {
  const index = vertex * 3
  return [mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2]]
}

function meshTriangleNormal(mesh: AeroDisplayMeshData, a: number, b: number, c: number): Vec3 {
  return normalize(cross(sub(meshVertex(mesh, b), meshVertex(mesh, a)), sub(meshVertex(mesh, c), meshVertex(mesh, a))))
}

function resultBounds(result: AeroResultData): { box: { min: Vec3; max: Vec3 }; span: number } {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  const include = (point: Vec3): void => {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis])
      max[axis] = Math.max(max[axis], point[axis])
    }
  }
  for (const mesh of result.displayMeshes) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      include([mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2]])
    }
  }
  if (result.displayMeshes.length === 0) {
    for (const panel of result.bodyPanels) for (const point of panel.vertices) include(point)
    for (const panel of result.wingPanels) {
      include(panel.boundLeft)
      include(panel.boundRight)
    }
  }
  if (!Number.isFinite(min[0])) return { box: { min: [-500, -500, -500], max: [500, 500, 500] }, span: 1 }
  const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 0.2)
  return {
    box: {
      min: min.map((value) => value * 1000) as Vec3,
      max: max.map((value) => value * 1000) as Vec3,
    },
    span,
  }
}

export function AeroViewport({ result, layers, cpRange = { min: -1.25, max: 1 }, wingClRange = 0.5 }: {
  result: AeroResultData
  layers: AeroLayers
  cpRange?: { min: number; max: number }
  wingClRange?: number
}): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const gesture = useRef<{ x: number; y: number; pan: boolean } | null>(null)
  const [size, setSize] = useState<Size>({ width: 800, height: 600 })
  const [camera, setCamera] = useState<OrbitCamera>(DEFAULT_CAMERA)
  const model = useMemo(() => resultBounds(result), [result])

  const fitCamera = (): void => setCamera((current) => fitView(current, size, model.box))

  useEffect(() => {
    fitCamera()
  }, [model, size.width, size.height])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = (): void => {
      const rect = element.getBoundingClientRect()
      setSize({ width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // 非 passive 原生监听：确保 Chromium 不把滚轮事件交给父级滚动区。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (event: globalThis.WheelEvent): void => {
      event.preventDefault()
      setCamera((current) => zoomBy(current, event.deltaY))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.width, size.height)
    ctx.fillStyle = COLORS.bg
    ctx.fillRect(0, 0, size.width, size.height)
    const basis = cameraBasis(camera)
    const project = (point: Vec3) => projectPoint(camera, size, scale(point, 1000), basis)
    const line = (a: Vec3, b: Vec3, stroke: string, width = 1, alpha = 1): void => {
      const pa = project(a); const pb = project(b)
      if (!pa.visible || !pb.visible) return
      ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = stroke; ctx.lineWidth = width
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke(); ctx.restore()
    }
    const arrow = (start: Vec3, vector: Vec3, stroke: string, width = 1.2): void => {
      if (length(vector) < 1e-8) return
      const end = add(start, vector)
      const a = project(start); const b = project(end)
      if (!a.visible || !b.visible) return
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      const head = Math.min(7, Math.max(3.5, Math.hypot(b.x - a.x, b.y - a.y) * 0.25))
      ctx.save(); ctx.strokeStyle = stroke; ctx.fillStyle = stroke; ctx.lineWidth = width
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(b.x, b.y)
      ctx.lineTo(b.x - head * Math.cos(angle - Math.PI / 6), b.y - head * Math.sin(angle - Math.PI / 6))
      ctx.lineTo(b.x - head * Math.cos(angle + Math.PI / 6), b.y - head * Math.sin(angle + Math.PI / 6))
      ctx.closePath(); ctx.fill(); ctx.restore()
    }

    const wakeGeometry = (wake: AeroWakeData): {
      direction: Vec3; e1: Vec3; e2: Vec3; length: number; radius: (fraction: number) => number
    } => {
      const direction = normalize(wake.wakeDirection)
      const e1 = normalize(cross(direction, Math.abs(direction[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]))
      const e2 = normalize(cross(direction, e1))
      const wakeLength = Math.max(model.span * 0.9, wake.radius * 6)
      return {
        direction, e1, e2, length: wakeLength,
        radius: (fraction) => wake.radius + (wake.farWakeRadius - wake.radius) * Math.min(1, fraction * 2),
      }
    }
    const wakePoint = (wake: AeroWakeData, geometry: ReturnType<typeof wakeGeometry>, fraction: number, angle: number): Vec3 => {
      const radius = geometry.radius(fraction)
      return add(wake.center, add(
        scale(geometry.direction, geometry.length * fraction),
        add(scale(geometry.e1, radius * Math.cos(angle)), scale(geometry.e2, radius * Math.sin(angle))),
      ))
    }

    // 先画半透明流管，再画实体，避免流管圆环像标签一样浮在机身表面。
    if (layers.wakes) {
      for (const wake of result.wakes) {
        const geometry = wakeGeometry(wake)
        const quads: { depth: number; points: { x: number; y: number }[] }[] = []
        const segments = 16
        const rings = 8
        for (let ring = 0; ring < rings; ring += 1) {
          const f0 = ring / rings
          const f1 = (ring + 1) / rings
          for (let segment = 0; segment < segments; segment += 1) {
            const a0 = segment * Math.PI * 2 / segments
            const a1 = (segment + 1) * Math.PI * 2 / segments
            const projected = [
              project(wakePoint(wake, geometry, f0, a0)), project(wakePoint(wake, geometry, f0, a1)),
              project(wakePoint(wake, geometry, f1, a1)), project(wakePoint(wake, geometry, f1, a0)),
            ]
            if (projected.some((point) => !point.visible)) continue
            quads.push({
              depth: projected.reduce((sum, point) => sum + point.depth, 0) / 4,
              points: projected.map((point) => ({ x: point.x, y: point.y })),
            })
          }
        }
        quads.sort((a, b) => b.depth - a.depth)
        for (const quad of quads) {
          ctx.beginPath(); ctx.moveTo(quad.points[0].x, quad.points[0].y)
          for (let index = 1; index < 4; index += 1) ctx.lineTo(quad.points[index].x, quad.points[index].y)
          ctx.closePath(); ctx.fillStyle = wake.ductId ? 'rgba(20,150,165,0.075)' : 'rgba(50,125,210,0.065)'; ctx.fill()
        }
      }
    }

    const surfaceItems: { depth: number; points: { x: number; y: number }[]; fill: string }[] = []
    const light = normalize([-0.35, -0.55, 0.76])
    for (const mesh of result.displayMeshes) {
      const projected = Array.from({ length: mesh.positions.length / 3 }, (_, index) => project(meshVertex(mesh, index)))
      const showScalar = (mesh.scalar === 'cp' && layers.bodyCp) || (mesh.scalar === 'sectionCl' && layers.wingLift)
      for (let index = 0; index < mesh.indices.length; index += 3) {
        const ia = mesh.indices[index]; const ib = mesh.indices[index + 1]; const ic = mesh.indices[index + 2]
        const pa = projected[ia]; const pb = projected[ib]; const pc = projected[ic]
        if (!pa.visible || !pb.visible || !pc.visible) continue
        let base: Rgb = mesh.componentType === 'rot' || mesh.componentType === 'prop' ? [116, 132, 146] : [177, 188, 198]
        if (showScalar) {
          const average = (mesh.values[ia] + mesh.values[ib] + mesh.values[ic]) / 3
          base = mesh.scalar === 'cp' ? colorRgb(average, cpRange.min, cpRange.max) : colorRgb(average, -wingClRange, wingClRange)
        }
        const normal = meshTriangleNormal(mesh, ia, ib, ic)
        const brightness = showScalar ? 0.84 + 0.16 * Math.abs(dot(normal, light)) : 0.68 + 0.32 * Math.abs(dot(normal, light))
        surfaceItems.push({
          depth: (pa.depth + pb.depth + pc.depth) / 3,
          points: [{ x: pa.x, y: pa.y }, { x: pb.x, y: pb.y }, { x: pc.x, y: pc.y }],
          fill: rgbString(base, brightness),
        })
      }
    }
    surfaceItems.sort((a, b) => b.depth - a.depth)
    for (const item of surfaceItems) {
      ctx.beginPath(); ctx.moveTo(item.points[0].x, item.points[0].y)
      for (let index = 1; index < 3; index += 1) ctx.lineTo(item.points[index].x, item.points[index].y)
      ctx.closePath(); ctx.fillStyle = item.fill; ctx.fill()
    }

    // 没有精细网格的旧结果仍可回退显示，不让历史数据变成空白。
    if (result.displayMeshes.length === 0) {
      if (layers.bodyCp) {
        for (const panel of result.bodyPanels) {
          const projected = panel.vertices.map(project)
          if (projected.some((point) => !point.visible)) continue
          ctx.beginPath(); ctx.moveTo(projected[0].x, projected[0].y)
          ctx.lineTo(projected[1].x, projected[1].y); ctx.lineTo(projected[2].x, projected[2].y)
          ctx.closePath(); ctx.fillStyle = color(panel.cp, cpRange.min, cpRange.max); ctx.fill()
        }
      }
      if (layers.wingLift) {
        for (const panel of result.wingPanels) line(panel.boundRight, panel.boundLeft, color(panel.sectionCl, -wingClRange, wingClRange), 2, 0.9)
      }
    }

    if (layers.filaments) {
      const stride = Math.max(1, Math.ceil(result.filaments.length / 48))
      for (let index = 0; index < result.filaments.length; index += stride) {
        const filament = result.filaments[index]
        const stroke = color(filament.gamma, -0.5, 0.5)
        line(filament.boundRight, filament.boundLeft, stroke, 1.25, 0.85)
        const rightDirection = normalize(sub(filament.farRight, filament.boundRight))
        const leftDirection = normalize(sub(filament.farLeft, filament.boundLeft))
        line(filament.boundRight, add(filament.boundRight, scale(rightDirection, model.span * 0.9)), stroke, 0.9, 0.48)
        line(filament.boundLeft, add(filament.boundLeft, scale(leftDirection, model.span * 0.9)), stroke, 0.9, 0.48)
      }
    }

    if (layers.wakes) {
      for (const wake of result.wakes) {
        const geometry = wakeGeometry(wake)
        const stroke = wake.ductId ? 'rgba(10,145,160,0.65)' : 'rgba(35,115,205,0.58)'
        for (let segment = 0; segment < 12; segment += 1) {
          const angle = segment * Math.PI / 6
          for (let ring = 0; ring < 8; ring += 1) {
            line(wakePoint(wake, geometry, ring / 8, angle), wakePoint(wake, geometry, (ring + 1) / 8, angle), stroke, 0.85, 0.72)
          }
        }
        for (const fraction of [0, 1]) {
          for (let segment = 0; segment < 20; segment += 1) {
            line(
              wakePoint(wake, geometry, fraction, segment * Math.PI / 10),
              wakePoint(wake, geometry, fraction, (segment + 1) * Math.PI / 10),
              stroke, 0.8, 0.36,
            )
          }
        }
        const arrowStart = add(wake.center, scale(geometry.direction, geometry.length * 0.72))
        arrow(arrowStart, scale(geometry.direction, geometry.length * 0.18), 'rgba(20,115,190,0.9)', 1.5)
      }
    }

    if (layers.downwash) {
      const maxMagnitude = Math.max(...result.fieldSamples.map((sample) => length(sample.velocity)), 1e-6)
      for (const sample of result.fieldSamples) {
        const magnitude = length(sample.velocity)
        if (magnitude < 1e-5) continue
        const ratio = Math.sqrt(magnitude / maxMagnitude)
        const arrowLength = model.span * (0.035 + 0.12 * ratio)
        arrow(sample.position, scale(normalize(sample.velocity), arrowLength), flowColor(ratio), 1.05)
      }
    }

    ctx.save()
    ctx.fillStyle = COLORS.textDim; ctx.font = FONT.aux
    ctx.fillText('左键旋转 · Shift/中键平移 · 滚轮缩放', 10, size.height - 12)
    ctx.restore()
  }, [result, layers, size, camera, cpRange.min, cpRange.max, wingClRange, model])

  const point = (event: PointerEvent<HTMLCanvasElement>): { x: number; y: number; pan: boolean } => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, pan: event.shiftKey || event.button === 1 }
  }

  const toolButton = (label: string, title: string, onClick: () => void): ReactNode => (
    <button
      key={label}
      type="button"
      title={title}
      onClick={onClick}
      style={{ minWidth: 30, height: 28, padding: '0 8px', border: `1px solid ${COLORS.border}`, borderRadius: 5, background: 'rgba(255,255,255,.92)', color: COLORS.text, cursor: 'pointer' }}
    >{label}</button>
  )

  return (
    <div ref={containerRef} style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, minHeight: 240, overflow: 'hidden', background: COLORS.bg }}>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab' }}
        onPointerDown={(event) => {
          const p = point(event); gesture.current = p
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const previous = gesture.current
          if (!previous) return
          const p = point(event)
          const dx = p.x - previous.x; const dy = p.y - previous.y
          setCamera((current) => previous.pan ? panBy(current, size, dx, dy) : orbitBy(current, dx, dy))
          gesture.current = p
        }}
        onPointerUp={() => { gesture.current = null }}
        onPointerCancel={() => { gesture.current = null }}
      />
      <div style={{ position: 'absolute', top: 12, right: 12, display: 'flex', gap: 6 }}>
        {toolButton('适应', '按完整整机网格重新取景', fitCamera)}
        {toolButton('＋', '放大', () => setCamera((current) => zoomBy(current, -180)))}
        {toolButton('−', '缩小', () => setCamera((current) => zoomBy(current, 180)))}
      </div>
    </div>
  )
}
