/** 稳态、不可压、附着流薄翼面涡格法实验实现。所有长度使用 m、角度输入使用 deg。 */
import {
  add, cross, dot, magnitude, normalize, scale, solveDense, sub, vortexSegmentVelocity,
  type Vec3,
} from './math'
import { camberYAt } from './airfoil-model'

export interface VlmStation {
  /** 前缘点，m。 */
  leadingEdge: Vec3
  chord: number
  /** 前缘上抬为正。 */
  twistDeg: number
  /** 当前截面的真实翼型与中弧线；省略时表示低级接口的对称平板翼。 */
  airfoilId?: string
  /** 截面位于两种翼型之间时保留另一端及混合比例。 */
  airfoilIdB?: string
  airfoilBlend?: number
  camber?: readonly (readonly [number, number])[]
}

export interface VlmSurface {
  /** 按整个计算表面从左到右排序的站位列；镜像由适配层生成。 */
  stations: readonly VlmStation[]
  spanwisePanels: number
  chordwisePanels: number
  /** 整翼安装角，前缘上抬为正。 */
  incidenceDeg?: number
  /** 部件世界变换：先欧拉 Rz·Ry·Rx，再平移。 */
  rotationDeg?: Vec3
  position?: Vec3
  /** 可选设计部件标识，用于耦合结果归因。 */
  componentId?: string
}

export interface VlmPanel {
  boundRight: Vec3
  boundLeft: Vec3
  control: Vec3
  boundMidpoint: Vec3
  normal: Vec3
  area: number
  componentId?: string
  airfoilId?: string
  airfoilIdB?: string
  airfoilBlend?: number
  gamma: number
  force: Vec3
}

export interface VlmResult {
  panels: VlmPanel[]
  referenceArea: number
  force: Vec3
  moment: Vec3
  lift: number
  cl: number
  dynamicPressure: number
  warnings: string[]
}

export type ExternalVelocity = (point: Vec3) => Vec3

const zero: Vec3 = [0, 0, 0]
const radians = (deg: number): number => deg * Math.PI / 180

function rotateY(point: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [point[0] * c + point[2] * s, point[1], -point[0] * s + point[2] * c]
}

function rotateEuler(point: Vec3, rotation: Vec3): Vec3 {
  const [rx, ry, rz] = rotation.map(radians)
  const x1 = point[0]
  const y1 = point[1] * Math.cos(rx) - point[2] * Math.sin(rx)
  const z1 = point[1] * Math.sin(rx) + point[2] * Math.cos(rx)
  const x2 = x1 * Math.cos(ry) + z1 * Math.sin(ry)
  const y2 = y1
  const z2 = -x1 * Math.sin(ry) + z1 * Math.cos(ry)
  return [x2 * Math.cos(rz) - y2 * Math.sin(rz), x2 * Math.sin(rz) + y2 * Math.cos(rz), z2]
}

function interpolate(a: VlmStation, b: VlmStation, t: number): VlmStation {
  const camber = a.camber || b.camber
    ? Array.from({ length: 81 }, (_, index) => {
      const x = 0.5 - 0.5 * Math.cos(Math.PI * index / 80)
      return [x, camberYAt(a.camber, x) * (1 - t) + camberYAt(b.camber, x) * t] as const
    })
    : undefined
  return {
    leadingEdge: [
      a.leadingEdge[0] + (b.leadingEdge[0] - a.leadingEdge[0]) * t,
      a.leadingEdge[1] + (b.leadingEdge[1] - a.leadingEdge[1]) * t,
      a.leadingEdge[2] + (b.leadingEdge[2] - a.leadingEdge[2]) * t,
    ],
    chord: a.chord + (b.chord - a.chord) * t,
    twistDeg: a.twistDeg + (b.twistDeg - a.twistDeg) * t,
    ...(a.airfoilId ? { airfoilId: a.airfoilId } : {}),
    ...(a.airfoilId !== b.airfoilId && b.airfoilId ? { airfoilIdB: b.airfoilId, airfoilBlend: t } : {}),
    ...(camber ? { camber } : {}),
  }
}

export function stationAt(stations: readonly VlmStation[], y: number): VlmStation {
  if (stations.length < 2) throw new Error('E_AERO_VLM_STATIONS')
  if (y <= stations[0].leadingEdge[1]) return stations[0]
  const last = stations[stations.length - 1]
  if (y >= last.leadingEdge[1]) return last
  for (let i = 1; i < stations.length; i += 1) {
    const a = stations[i - 1]
    const b = stations[i]
    if (y <= b.leadingEdge[1]) {
      const t = (y - a.leadingEdge[1]) / (b.leadingEdge[1] - a.leadingEdge[1])
      return interpolate(a, b, t)
    }
  }
  return last
}

/** 真实翼型上下表面的平均中弧线采样；无翼型数据的低级接口才回退为平板。 */
function chordPoint(surface: VlmSurface, station: VlmStation, fraction: number): Vec3 {
  const chord = station.chord
  const pivot: Vec3 = [
    station.leadingEdge[0] - 0.25 * chord,
    station.leadingEdge[1],
    station.leadingEdge[2] + camberYAt(station.camber, 0.25) * chord,
  ]
  const base: Vec3 = [
    station.leadingEdge[0] - chord * fraction,
    station.leadingEdge[1],
    station.leadingEdge[2] + camberYAt(station.camber, fraction) * chord,
  ]
  const twisted = rotateY(sub(base, pivot), -radians(station.twistDeg))
  const installed = rotateY(add(twisted, pivot), -radians(surface.incidenceDeg ?? 0))
  const rotated = rotateEuler(installed, surface.rotationDeg ?? zero)
  return add(rotated, surface.position ?? zero)
}

/** 涡环网格复用同一平均弦面采样，避免 VLM 与全三维模式几何不一致。 */
export function sampleVlmChordPoint(surface: VlmSurface, station: VlmStation, fraction: number): Vec3 {
  return chordPoint(surface, station, fraction)
}

export interface RawPanel extends Omit<VlmPanel, 'gamma' | 'force'> {}

export function buildPanels(surface: VlmSurface): RawPanel[] {
  const ns = Math.max(1, Math.round(surface.spanwisePanels))
  const nc = Math.max(1, Math.round(surface.chordwisePanels))
  const stations = surface.stations
  const y0 = stations[0].leadingEdge[1]
  const y1 = stations[stations.length - 1].leadingEdge[1]
  if (!(y1 > y0)) throw new Error('E_AERO_VLM_SPAN')
  const panels: RawPanel[] = []
  for (let i = 0; i < ns; i += 1) {
    const left = stationAt(stations, y0 + (y1 - y0) * i / ns)
    const right = stationAt(stations, y0 + (y1 - y0) * (i + 1) / ns)
    const middle = stationAt(stations, y0 + (y1 - y0) * (i + 0.5) / ns)
    const spanDirection = sub(chordPoint(surface, right, 0), chordPoint(surface, left, 0))
    const normalAt = (fraction: number): Vec3 => {
      // 控制点法线必须取局部中弧线切线；总弦线会抵消翼型弯度。
      const delta = 1e-4
      const before = chordPoint(surface, middle, Math.max(0, fraction - delta))
      const after = chordPoint(surface, middle, Math.min(1, fraction + delta))
      return normalize(cross(spanDirection, sub(after, before)))
    }
    for (let j = 0; j < nc; j += 1) {
      const boundFraction = (j + 0.25) / nc
      const controlFraction = (j + 0.75) / nc
      const normal = normalAt(controlFraction)
      const boundRight = chordPoint(surface, right, boundFraction)
      const boundLeft = chordPoint(surface, left, boundFraction)
      const control = chordPoint(surface, middle, controlFraction)
      const leading = chordPoint(surface, middle, j / nc)
      const trailing = chordPoint(surface, middle, (j + 1) / nc)
      const area = magnitude(cross(sub(trailing, leading), spanDirection))
      panels.push({
        boundRight, boundLeft, control, normal, area,
        boundMidpoint: scale(add(boundRight, boundLeft), 0.5),
        ...(surface.componentId ? { componentId: surface.componentId } : {}),
        ...(middle.airfoilId ? { airfoilId: middle.airfoilId } : {}),
        ...(middle.airfoilIdB ? { airfoilIdB: middle.airfoilIdB, airfoilBlend: middle.airfoilBlend } : {}),
      })
    }
  }
  return panels
}

/**
 * 求解马蹄涡环量。载荷当前使用自由流＋外加滑流在附着涡处的 Kutta–Joukowski 力；
 * 尚未宣称完成 Trefftz 平面诱导阻力或翼型黏性阻力计算。
 */
export function solveVlm(input: {
  surfaces: readonly VlmSurface[]
  /** 空气相对飞行器的自由流速度；FastLDA 前飞通常为 [-V,0,0]。 */
  freestream: Vec3
  angleOfAttackDeg?: number
  density?: number
  momentReference?: Vec3
  externalVelocity?: ExternalVelocity
}): VlmResult {
  const speed = magnitude(input.freestream)
  if (!(speed > 0)) throw new Error('E_AERO_ZERO_FREESTREAM')
  const density = input.density ?? 1.225
  const alpha = radians(input.angleOfAttackDeg ?? 0)
  const freestream: Vec3 = [
    input.freestream[0] * Math.cos(alpha),
    input.freestream[1],
    input.freestream[2] + speed * Math.sin(alpha),
  ]
  const external = input.externalVelocity ?? (() => zero)
  const rawPanels = input.surfaces.flatMap(buildPanels)
  if (rawPanels.length === 0) throw new Error('E_AERO_NO_PANELS')
  const wakeDirection = normalize(freestream)
  const referenceLength = Math.max(...rawPanels.map((panel) => magnitude(sub(panel.boundRight, panel.boundLeft))), speed)
  const wakeLength = Math.max(100 * referenceLength, 100)
  const matrix: number[][] = []
  const rhs: number[] = []
  for (const panel of rawPanels) {
    const row = rawPanels.map((source) => {
      const farRight = add(source.boundRight, scale(wakeDirection, wakeLength))
      const farLeft = add(source.boundLeft, scale(wakeDirection, wakeLength))
      const velocity = add(
        add(vortexSegmentVelocity(panel.control, farRight, source.boundRight),
          vortexSegmentVelocity(panel.control, source.boundRight, source.boundLeft)),
        vortexSegmentVelocity(panel.control, source.boundLeft, farLeft),
      )
      return dot(velocity, panel.normal)
    })
    matrix.push(row)
    rhs.push(-dot(add(freestream, external(panel.control)), panel.normal))
  }
  const gamma = solveDense(matrix, rhs)
  const force: Vec3 = [0, 0, 0]
  const moment: Vec3 = [0, 0, 0]
  const momentReference = input.momentReference ?? zero
  let referenceArea = 0
  const panels = rawPanels.map((panel, index) => {
    const bound = sub(panel.boundLeft, panel.boundRight)
    const localVelocity = add(freestream, external(panel.boundMidpoint))
    const panelForce = scale(cross(localVelocity, bound), density * gamma[index])
    const arm = sub(panel.boundMidpoint, momentReference)
    const panelMoment = cross(arm, panelForce)
    referenceArea += panel.area
    for (let axis = 0; axis < 3; axis += 1) {
      force[axis] += panelForce[axis]
      moment[axis] += panelMoment[axis]
    }
    return { ...panel, gamma: gamma[index], force: panelForce }
  })
  const dragDirection = normalize(freestream)
  const projectedUp = normalize(sub([0, 0, 1], scale(dragDirection, dragDirection[2])))
  const lift = dot(force, projectedUp)
  const dynamicPressure = 0.5 * density * speed * speed
  return {
    panels, referenceArea, force, moment, lift, dynamicPressure,
    cl: lift / (dynamicPressure * referenceArea),
    warnings: [
      '实验 VLM：仅适用于不可压、附着流、薄升力面；当前平均弦线不含翼型弯度。',
      '当前载荷不含 Trefftz 平面诱导阻力和翼型黏性阻力；CM 依赖显式力矩参考点。',
    ],
  }
}
