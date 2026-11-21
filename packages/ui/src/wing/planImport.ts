import type { SketchSection } from './sketch'

export interface PlanarContour {
  points: [number, number][]
  closed: boolean
}

export function parsePlanarFile(text: string, filename: string): PlanarContour[] {
  const extension = filename.split('.').pop()?.toLowerCase() ?? ''
  if (extension === 'dxf') return parseDxf(text)
  if (extension === 'svg') return parseSvg(text)
  if (extension === 'catdrawing') throw new Error('CATDrawing 请先在 CATIA 中导出为 DXF；当前版本不直接解析该专有二进制格式')
  throw new Error('平面轮廓支持 DXF 和 SVG 文件')
}

export function sectionsFromContour(input: readonly [number, number][], scale = 1, stationCount = 8): SketchSection[] {
  if (input.length < 3 || !Number.isFinite(scale) || scale <= 0) throw new Error('轮廓至少需要三个有效点')
  const scaled = input.map(point => [point[0] * scale, point[1] * scale] as [number, number])
  const points = scaled.filter((point, index) => index === 0 || Math.hypot(point[0] - scaled[index - 1]![0], point[1] - scaled[index - 1]![1]) > 1e-8)
  if (points.length > 2 && Math.hypot(points[0]![0] - points[points.length - 1]![0], points[0]![1] - points[points.length - 1]![1]) < 1e-8) points.pop()
  if (points.length < 3) throw new Error('轮廓去重后不足三个有效点')
  const cx = points.reduce((sum, point) => sum + point[0], 0) / points.length
  const cy = points.reduce((sum, point) => sum + point[1], 0) / points.length
  let xx = 0
  let xy = 0
  let yy = 0
  for (const point of points) {
    const x = point[0] - cx
    const y = point[1] - cy
    xx += x * x
    xy += x * y
    yy += y * y
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy)
  const major: [number, number] = [Math.cos(angle), Math.sin(angle)]
  const minor: [number, number] = [-Math.sin(angle), Math.cos(angle)]
  const projected = points.map(point => {
    const x = point[0] - cx
    const y = point[1] - cy
    return { u: x * major[0] + y * major[1], v: x * minor[0] + y * minor[1] }
  })
  const minU = Math.min(...projected.map(point => point.u))
  const maxU = Math.max(...projected.map(point => point.u))
  if (!(maxU - minU > 0)) throw new Error('轮廓展向尺寸为 0')
  const count = Math.max(2, Math.min(12, Math.round(stationCount)))
  const sections: SketchSection[] = []
  for (let index = 0; index < count; index += 1) {
    const u = minU + (maxU - minU) * index / (count - 1)
    const intersections: number[] = []
    for (let edge = 0; edge < projected.length; edge += 1) {
      const a = projected[edge]!
      const b = projected[(edge + 1) % projected.length]!
      if ((a.u < u && b.u < u) || (a.u > u && b.u > u) || Math.abs(a.u - b.u) < 1e-10) continue
      const t = (u - a.u) / (b.u - a.u)
      if (t < -1e-8 || t > 1 + 1e-8) continue
      intersections.push(a.v + (b.v - a.v) * t)
    }
    if (intersections.length === 0) continue
    const low = Math.min(...intersections)
    const high = Math.max(...intersections)
    sections.push({
      stationSpan: u - minU,
      leX: high,
      chord: Math.max(high - low, 1),
      source: {},
    })
  }
  if (sections.length < 2) throw new Error('无法从轮廓提取至少两个截面')
  return sections
}

function parseDxf(text: string): PlanarContour[] {
  const lines = text.split(/\r?\n/)
  const pairs: { code: number; value: string }[] = []
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const code = Number(lines[index]?.trim())
    if (Number.isFinite(code)) pairs.push({ code, value: lines[index + 1]?.trim() ?? '' })
  }
  const entities: { type: string; pairs: { code: number; value: string }[] }[] = []
  let current: { type: string; pairs: { code: number; value: string }[] } | null = null
  for (const pair of pairs) {
    if (pair.code === 0) {
      if (current) entities.push(current)
      current = { type: pair.value.toUpperCase(), pairs: [] }
    } else if (current) current.pairs.push(pair)
  }
  if (current) entities.push(current)
  const contours: PlanarContour[] = []
  for (const entity of entities) {
    const value = (code: number, occurrence = 0): number => Number(entity.pairs.filter(pair => pair.code === code)[occurrence]?.value ?? 0)
    if (entity.type === 'LINE') {
      contours.push({ points: [[value(10), value(20)], [value(11), value(21)]], closed: false })
    } else if (entity.type === 'LWPOLYLINE' || entity.type === 'SPLINE') {
      const points: [number, number][] = []
      for (const pair of entity.pairs) {
        if (pair.code === 10) points.push([Number(pair.value), 0])
        else if (pair.code === 20 && points.length > 0) points[points.length - 1]![1] = Number(pair.value)
      }
      if (points.length >= 2) contours.push({ points, closed: (value(70) & 1) === 1 })
    } else if (entity.type === 'CIRCLE' || entity.type === 'ARC') {
      const center: [number, number] = [value(10), value(20)]
      const radius = value(40)
      const start = value(50) * Math.PI / 180
      let end = value(51) * Math.PI / 180
      if (entity.type === 'CIRCLE') end = start + Math.PI * 2
      else if (end <= start) end += Math.PI * 2
      const steps = Math.max(12, Math.ceil(Math.abs(end - start) / (Math.PI * 2) * 64))
      const points = Array.from({ length: steps + 1 }, (_, index) => {
        const angle = start + (end - start) * index / steps
        return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)] as [number, number]
      })
      contours.push({ points, closed: entity.type === 'CIRCLE' })
    }
  }
  if (contours.length === 0) throw new Error('DXF 中未找到 LINE、LWPOLYLINE、SPLINE、ARC 或 CIRCLE 轮廓')
  return contours
}

function parseSvg(text: string): PlanarContour[] {
  const contours: PlanarContour[] = []
  for (const match of text.matchAll(/<(?:polygon|polyline)\b[^>]*points=["']([^"']+)["'][^>]*>/gi)) {
    const numbers = match[1]?.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? []
    const points: [number, number][] = []
    for (let index = 0; index + 1 < numbers.length; index += 2) points.push([numbers[index]!, numbers[index + 1]!])
    if (points.length >= 2) contours.push({ points, closed: match[0].toLowerCase().startsWith('<polygon') })
  }
  for (const match of text.matchAll(/<path\b[^>]*d=["']([^"']+)["'][^>]*>/gi)) {
    const contour = parseSvgPath(match[1] ?? '')
    if (contour.points.length >= 2) contours.push(contour)
  }
  if (contours.length === 0) throw new Error('SVG 中未找到 path、polygon 或 polyline 轮廓')
  return contours
}

function parseSvgPath(data: string): PlanarContour {
  const tokens = data.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []
  const points: [number, number][] = []
  let index = 0
  let command = ''
  let current: [number, number] = [0, 0]
  let start: [number, number] = [0, 0]
  let closed = false
  const number = (): number => Number(tokens[index++])
  const point = (relative: boolean): [number, number] => {
    const next: [number, number] = [number(), number()]
    return relative ? [current[0] + next[0], current[1] + next[1]] : next
  }
  while (index < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[index] ?? '')) command = tokens[index++]!
    if (!command) break
    const relative = command === command.toLowerCase()
    const upper = command.toUpperCase()
    if (upper === 'Z') {
      closed = true
      break
    }
    if (upper === 'M' || upper === 'L') {
      current = point(relative)
      points.push(current)
      if (upper === 'M') start = current
      if (upper === 'M') command = relative ? 'l' : 'L'
    } else if (upper === 'H' || upper === 'V') {
      const value = number()
      current = upper === 'H' ? [relative ? current[0] + value : value, current[1]] : [current[0], relative ? current[1] + value : value]
      points.push(current)
    } else if (upper === 'C') {
      const from = current
      const c1 = point(relative)
      const c2 = point(relative)
      const end = point(relative)
      for (let step = 1; step <= 16; step += 1) {
        const t = step / 16
        const m = 1 - t
        points.push([
          m ** 3 * from[0] + 3 * m * m * t * c1[0] + 3 * m * t * t * c2[0] + t ** 3 * end[0],
          m ** 3 * from[1] + 3 * m * m * t * c1[1] + 3 * m * t * t * c2[1] + t ** 3 * end[1],
        ])
      }
      current = end
    } else if (upper === 'Q') {
      const from = current
      const control = point(relative)
      const end = point(relative)
      for (let step = 1; step <= 16; step += 1) {
        const t = step / 16
        const m = 1 - t
        points.push([m * m * from[0] + 2 * m * t * control[0] + t * t * end[0], m * m * from[1] + 2 * m * t * control[1] + t * t * end[1]])
      }
      current = end
    } else {
      index += 1
    }
  }
  if (closed && points.length > 0) points.push(start)
  return { points, closed }
}
