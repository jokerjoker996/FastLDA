/** 共享的翼面精确放样：与 STEP 导出使用同一组截面点、安装角和世界变换。 */
import {
  applyIncidenceAndFrame, computeAirfoilMetrics, resolveSectionAirfoil,
  resolveWingSections, sectionRingPoints,
  type AirfoilGeometry, type WingParams,
} from '@fastlda/geometry'
import type { FastLDADocument } from '@fastlda/io'
import type { OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm'

type Cad = typeof import('brepjs/quick')
type WingKernel = Pick<OcctKernel, 'interpolatePoints' | 'makeWire' | 'makeLineEdge' | 'loft'>
export interface AnalyticWingOptions {
  ruled?: boolean
  /** 仅原生融合需要连续截面；默认折线与既有 STEP 导出完全一致。 */
  curveMode?: 'polyline' | 'spline'
  kernel?: WingKernel
}
type Component = FastLDADocument['components'][string]
type Pose = { position: [number, number, number]; rotationDeg: [number, number, number] }
export type AnalyticWingShape = import('brepjs/quick').AnyShape

/** brepjs 的包装句柄与 occt-wasm 原生句柄之间的唯一转换点。 */
export function occtShapeOf(shape: AnalyticWingShape): ShapeHandle {
  if (typeof (shape as unknown) === 'number') return shape as unknown as ShapeHandle
  return shape.wrapped.id as unknown as ShapeHandle
}

function mirrorLocal(points: [number, number, number][], plane: Component['mirrorPlane']): [number, number, number][] {
  if (plane === 'xy') return points.map(([x, y, z]) => [x, y, -z])
  if (plane === 'xz') return points.map(([x, y, z]) => [x, -y, z])
  if (plane === 'yz') return points.map(([x, y, z]) => [-x, y, z])
  return points
}

function airfoilTable(document: FastLDADocument): Record<string, AirfoilGeometry> {
  return Object.fromEntries(Object.entries(document.airfoils).map(([id, airfoil]) => [id, {
    name: airfoil.name, upper: airfoil.upperPts, lower: airfoil.lowerPts,
    metrics: computeAirfoilMetrics(airfoil.upperPts, airfoil.lowerPts),
  }]))
}

export function buildAnalyticWing(cad: Cad, document: FastLDADocument, component: Component, pose: Pose, options: AnalyticWingOptions = {}): AnalyticWingShape {
  const params = component.params as unknown as WingParams
  const airfoils = airfoilTable(document)
  const kernel = options.curveMode === 'spline' ? options.kernel : undefined
  if (options.curveMode === 'spline' && !kernel) throw new Error('E_WING_KERNEL_REQUIRED: 连续翼面截面需要原生几何内核')
  const sections = resolveWingSections(params).map(section => {
    const airfoil = resolveSectionAirfoil(section, { airfoils })
    const local = sectionRingPoints(section, airfoil, { chordwisePoints: 25 })
    return applyIncidenceAndFrame(mirrorLocal(local, component.mirrorPlane), params.incidenceDeg, pose)
  })
  if (kernel) {
    const wires = sections.map(points => {
      // 上下表面分别插值，保留真实前缘闭合边；避免折线截面在布尔后产生碎边。
      const n = (points.length + 2) / 2
      const vec = ([x, y, z]: [number, number, number]): Vec3 => ({ x, y, z })
      const upper = kernel.interpolatePoints(points.slice(0, n).map(vec))
      const lower = kernel.interpolatePoints(points.slice(n).map(vec))
      const leading = kernel.makeLineEdge(vec(points[0]!), vec(points[points.length - 1]!))
      // sectionRingPoints 不重复前缘点；必须显式补上后缘与前缘两段闭合线。
      const trailing = kernel.makeLineEdge(vec(points[n - 1]!), vec(points[n]!))
      return kernel.makeWire([upper, trailing, lower, leading])
    })
    return kernel.loft(wires, true, options.ruled ?? false) as unknown as AnalyticWingShape
  }
  const wires = sections.map(points => {
    const edges = points.map((point, index) => cad.line(point, points[(index + 1) % points.length]))
    return cad.unwrap(cad.wireLoop(edges))
  })
  return cad.unwrap(cad.loft(wires, { ruled: options.ruled ?? true })) as unknown as AnalyticWingShape
}
