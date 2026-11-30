/** 参数化闭合实体面元：椭球机身与圆柱／圆锥机臂。单位 m、deg。 */
import { add, cross, magnitude, normalize, scale, sub, type Vec3 } from './math'
import { makeSourceTriangle, type SourcePanelGeometry } from './source'

export interface BodyFrame {
  position?: Vec3
  rotationDeg?: Vec3
}

function rotate(point: Vec3, degrees: Vec3): Vec3 {
  const [rx, ry, rz] = degrees.map((value) => value * Math.PI / 180)
  const y1 = point[1] * Math.cos(rx) - point[2] * Math.sin(rx)
  const z1 = point[1] * Math.sin(rx) + point[2] * Math.cos(rx)
  const x2 = point[0] * Math.cos(ry) + z1 * Math.sin(ry)
  const z2 = -point[0] * Math.sin(ry) + z1 * Math.cos(ry)
  return [x2 * Math.cos(rz) - y1 * Math.sin(rz), x2 * Math.sin(rz) + y1 * Math.cos(rz), z2]
}

function transform(point: Vec3, frame?: BodyFrame): Vec3 {
  return add(rotate(point, frame?.rotationDeg ?? [0, 0, 0]), frame?.position ?? [0, 0, 0])
}

export function buildEllipsoidPanels(input: {
  length: number
  width: number
  height: number
  axialSegments?: number
  radialSegments?: number
  frame?: BodyFrame
  componentId?: string
  onDegenerate?: () => void
}): SourcePanelGeometry[] {
  const [a, b, c] = [input.length / 2, input.width / 2, input.height / 2]
  if (!(a > 0 && b > 0 && c > 0)) throw new Error('E_AERO_BODY_SIZE')
  const na = Math.max(3, Math.round(input.axialSegments ?? 8))
  const nr = Math.max(8, Math.round(input.radialSegments ?? 16))
  const center = transform([0, 0, 0], input.frame)
  const point = (theta: number, phi: number): Vec3 => transform([
    a * Math.cos(theta), b * Math.sin(theta) * Math.cos(phi), c * Math.sin(theta) * Math.sin(phi),
  ], input.frame)
  const triangles: SourcePanelGeometry[] = []
  const addTri = (pa: Vec3, pb: Vec3, pc: Vec3): void => {
    try {
      triangles.push(makeSourceTriangle(pa, pb, pc, center, input.componentId))
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('E_AERO_DEGENERATE_PANEL')) {
        input.onDegenerate?.()
        return
      }
      throw error
    }
  }
  const north = point(0, 0)
  const south = point(Math.PI, 0)
  const rings: Vec3[][] = []
  for (let i = 1; i < na; i += 1) {
    const theta = Math.PI * i / na
    rings.push(Array.from({ length: nr }, (_, j) => point(theta, 2 * Math.PI * j / nr)))
  }
  for (let j = 0; j < nr; j += 1) {
    addTri(north, rings[0][j], rings[0][(j + 1) % nr])
    addTri(south, rings[rings.length - 1][(j + 1) % nr], rings[rings.length - 1][j])
  }
  for (let i = 0; i < rings.length - 1; i += 1) {
    for (let j = 0; j < nr; j += 1) {
      const next = (j + 1) % nr
      addTri(rings[i][j], rings[i + 1][j], rings[i + 1][next])
      addTri(rings[i][j], rings[i + 1][next], rings[i][next])
    }
  }
  return triangles
}

export function buildCylinderPanels(input: {
  start: Vec3
  end: Vec3
  radiusStart: number
  radiusEnd?: number
  axialSegments?: number
  radialSegments?: number
  frame?: BodyFrame
  componentId?: string
  onDegenerate?: () => void
}): SourcePanelGeometry[] {
  const vector = sub(input.end, input.start)
  const length = magnitude(vector)
  if (!(length > 1e-9) || !(input.radiusStart > 0) || !((input.radiusEnd ?? input.radiusStart) > 0)) {
    throw new Error('E_AERO_ARM_SIZE')
  }
  const na = Math.max(1, Math.round(input.axialSegments ?? 4))
  const nr = Math.max(8, Math.round(input.radialSegments ?? 12))
  const axis = normalize(vector)
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const e1 = normalize(cross(axis, helper))
  const e2 = normalize(cross(axis, e1))
  const midpoint = scale(add(input.start, input.end), 0.5)
  const center = transform(midpoint, input.frame)
  const point = (s: number, phi: number): Vec3 => {
    const radius = input.radiusStart + ((input.radiusEnd ?? input.radiusStart) - input.radiusStart) * s
    const centerline = add(input.start, scale(vector, s))
    return transform(add(centerline, add(scale(e1, radius * Math.cos(phi)), scale(e2, radius * Math.sin(phi)))), input.frame)
  }
  const rings = Array.from({ length: na + 1 }, (_, i) =>
    Array.from({ length: nr }, (_, j) => point(i / na, 2 * Math.PI * j / nr)))
  const triangles: SourcePanelGeometry[] = []
  const addTri = (pa: Vec3, pb: Vec3, pc: Vec3): void => {
    try {
      triangles.push(makeSourceTriangle(pa, pb, pc, center, input.componentId))
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('E_AERO_DEGENERATE_PANEL')) {
        input.onDegenerate?.()
        return
      }
      throw error
    }
  }
  const startCenter = transform(input.start, input.frame)
  const endCenter = transform(input.end, input.frame)
  for (let j = 0; j < nr; j += 1) {
    addTri(startCenter, rings[0][(j + 1) % nr], rings[0][j])
    addTri(endCenter, rings[na][j], rings[na][(j + 1) % nr])
  }
  for (let i = 0; i < na; i += 1) {
    for (let j = 0; j < nr; j += 1) {
      const next = (j + 1) % nr
      addTri(rings[i][j], rings[i + 1][j], rings[i + 1][next])
      addTri(rings[i][j], rings[i + 1][next], rings[i][next])
    }
  }
  return triangles
}
