import type { ParamValue } from '../ports'
import type { SketchSection } from './sketch'

export type PlanPoint = [number, number]

export function outlineFromSections(sections: readonly SketchSection[]): PlanPoint[] {
  const ordered = [...sections].sort((a, b) => a.stationSpan - b.stationSpan)
  const leading = ordered.map(section => [section.leX, section.stationSpan] as PlanPoint)
  const trailing = [...ordered].reverse().map(section => [section.leX - section.chord, section.stationSpan] as PlanPoint)
  return [...leading, ...trailing]
}

export function readPlanformOutline(params: Record<string, ParamValue>, sections: readonly SketchSection[]): PlanPoint[] {
  const raw = params['planformOutline'] as unknown
  if (Array.isArray(raw)) {
    const points = raw.flatMap(item => {
      if (Array.isArray(item) && item.length >= 2) {
        const x = Number(item[0])
        const y = Number(item[1])
        return Number.isFinite(x) && Number.isFinite(y) ? [[x, y] as PlanPoint] : []
      }
      if (typeof item === 'object' && item !== null) {
        const record = item as Record<string, unknown>
        const x = Number(record['x'])
        const y = Number(record['y'])
        return Number.isFinite(x) && Number.isFinite(y) ? [[x, y] as PlanPoint] : []
      }
      return []
    })
    if (points.length >= 3) return points
  }
  return outlineFromSections(sections)
}

export function planformOutlinePayload(points: readonly PlanPoint[]): Record<string, unknown>[] {
  return points.map(point => ({ x: point[0], y: point[1] }))
}

export function resizeOutlineEdge(points: readonly PlanPoint[], edgeIndex: number, targetLength: number): PlanPoint[] {
  if (points.length < 3 || edgeIndex < 0 || edgeIndex >= points.length || !Number.isFinite(targetLength) || targetLength <= 0) throw new Error('线条长度必须是大于 0 的有限数')
  const next = points.map(point => [...point] as PlanPoint)
  const start = points[edgeIndex]!
  const end = points[(edgeIndex + 1) % points.length]!
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const current = Math.hypot(dx, dy)
  const ux = current > 1e-9 ? dx / current : 1
  const uy = current > 1e-9 ? dy / current : 0
  next[(edgeIndex + 1) % points.length] = [start[0] + ux * targetLength, start[1] + uy * targetLength]
  return next
}

/** 在俯视 X/Y 平面按展向扫描闭合轮廓，保留用户坐标，不做旋转或居中。 */
export function sectionsFromPlanformOutline(input: readonly PlanPoint[], stationCount = 8): SketchSection[] {
  const points = input.filter((point, index) => index === 0 || Math.hypot(point[0] - input[index - 1]![0], point[1] - input[index - 1]![1]) > 1e-8)
  if (points.length > 2 && Math.hypot(points[0]![0] - points[points.length - 1]![0], points[0]![1] - points[points.length - 1]![1]) < 1e-8) points.pop()
  if (points.length < 3 || points.some(point => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) throw new Error('俯视轮廓至少需要三个有效顶点')
  const minY = Math.min(...points.map(point => point[1]))
  const maxY = Math.max(...points.map(point => point[1]))
  if (!(maxY - minY > 1e-8)) throw new Error('俯视轮廓的展向尺寸必须大于 0')
  const count = Math.max(2, Math.min(12, Math.round(stationCount)))
  const sections: SketchSection[] = []
  for (let index = 0; index < count; index += 1) {
    const y = minY + (maxY - minY) * index / (count - 1)
    const xs: number[] = []
    for (let edge = 0; edge < points.length; edge += 1) {
      const a = points[edge]!
      const b = points[(edge + 1) % points.length]!
      if (Math.abs(a[1] - b[1]) < 1e-10) {
        if (Math.abs(y - a[1]) < 1e-7) xs.push(a[0], b[0])
        continue
      }
      const low = Math.min(a[1], b[1])
      const high = Math.max(a[1], b[1])
      if (y < low - 1e-7 || y > high + 1e-7) continue
      const t = (y - a[1]) / (b[1] - a[1])
      if (t >= -1e-8 && t <= 1 + 1e-8) xs.push(a[0] + (b[0] - a[0]) * t)
    }
    if (xs.length === 0) continue
    const front = Math.max(...xs)
    const back = Math.min(...xs)
    sections.push({ stationSpan: y - minY, leX: front, chord: Math.max(front - back, 1), source: {} })
  }
  if (sections.length < 2) throw new Error('无法从俯视轮廓生成至少两个截面')
  return sections
}
