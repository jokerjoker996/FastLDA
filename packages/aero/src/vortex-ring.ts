/** 开放三角面涡环＋显式尾缘刚性尾迹＋闭合实体源面元联立内核。 */
import {
  add, cross, dot, magnitude, normalize, scale, solveDense, sub, vortexSegmentVelocity, type Vec3,
} from './math'
import {
  makeSourceTriangle, sourcePanelVelocity, type SourcePanel, type SourcePanelGeometry,
} from './source'
import type { ExternalVelocity } from './vlm'

export interface VortexSheddingEdge {
  /** 当前面元在 panels 中的索引。 */
  panel: number
  a: Vec3
  b: Vec3
  directionA: Vec3
  directionB: Vec3
  /** 水密尾缘的另一侧面元；开放尾缘可省略。 */
  partnerPanel?: number
  partnerA?: Vec3
  partnerB?: Vec3
}

export interface VortexRingPanel extends SourcePanelGeometry {
  gamma: number
  force: Vec3
}

export interface VortexRingResult {
  panels: VortexRingPanel[]
  sheddings: VortexSheddingEdge[]
  bodyPanels: SourcePanel[]
  force: Vec3
  moment: Vec3
  lift: number
  cl: number
  referenceArea: number
  dynamicPressure: number
  maxNormalResidual: number
  influenceMatrix: number[][]
  warnings: string[]
  /** 仅用于数值场采样，不向 Worker 返回该函数。 */
  externalVelocity?: ExternalVelocity
}

const VORTEX_CORE_OFFSET = 1e-8

function semiInfiniteVortex(point: Vec3, start: Vec3, direction: Vec3): Vec3 {
  const d = normalize(direction)
  const projection = dot(sub(point, start), d)
  const projected = add(start, scale(d, projection))
  let velocity = vortexSegmentVelocity(point, start, projected, VORTEX_CORE_OFFSET)
  const h = sub(point, projected)
  const h2 = dot(h, h) + VORTEX_CORE_OFFSET * VORTEX_CORE_OFFSET
  velocity = add(velocity, scale(cross(d, h), 1 / (4 * Math.PI * h2)))
  return velocity
}

function horseshoeVelocity(point: Vec3, edge: VortexSheddingEdge, strength = 1, flip = false): Vec3 {
  const a = flip && edge.partnerA ? edge.partnerA : edge.a
  const b = flip && edge.partnerB ? edge.partnerB : edge.b
  const da = flip ? edge.directionB : edge.directionA
  const db = flip ? edge.directionA : edge.directionB
  const velocity = add(add(
    scale(semiInfiniteVortex(point, a, da), -strength),
    vortexSegmentVelocity(point, a, b, VORTEX_CORE_OFFSET),
  ), semiInfiniteVortex(point, b, db))
  // 与现有 VLM 使用同一生物理绕序：正环量在翼后产生下洗。
  return scale(velocity, -1)
}

function ringVelocity(point: Vec3, vertices: readonly [Vec3, Vec3, Vec3]): Vec3 {
  let velocity: Vec3 = [0, 0, 0]
  for (let index = 0; index < 3; index += 1) {
    velocity = add(velocity, vortexSegmentVelocity(point, vertices[index], vertices[(index + 1) % 3], VORTEX_CORE_OFFSET))
  }
  return scale(velocity, -1)
}

function wakeVelocity(point: Vec3, edge: VortexSheddingEdge, gamma: number, partnerGamma: number): Vec3 {
  let velocity = horseshoeVelocity(point, edge, gamma)
  if (edge.partnerPanel !== undefined) velocity = add(velocity, horseshoeVelocity(point, edge, -partnerGamma, true))
  return velocity
}

function totalInducedVelocity(
  point: Vec3,
  panels: readonly SourcePanelGeometry[],
  gammas: readonly number[],
  sheddings: readonly VortexSheddingEdge[],
  bodies: readonly SourcePanelGeometry[] = [],
  strengths: readonly number[] = [],
  external?: ExternalVelocity,
): Vec3 {
  let velocity = external?.(point) ?? [0, 0, 0]
  for (let index = 0; index < panels.length; index += 1) {
    velocity = add(velocity, scale(ringVelocity(point, panels[index].vertices), gammas[index]))
  }
  for (const edge of sheddings) {
    velocity = add(velocity, wakeVelocity(point, edge, gammas[edge.panel], edge.partnerPanel === undefined ? 0 : gammas[edge.partnerPanel]))
  }
  for (let index = 0; index < bodies.length; index += 1) {
    velocity = add(velocity, scale(sourcePanelVelocity(point, bodies[index]), strengths[index]))
  }
  return velocity
}

/** 开放薄面涡环与实体源面元的统一 Neumann 联立；水密升力网格后续增加内部势／最小二乘边界。 */
export function solveVortexRingCoupled(input: {
  panels: readonly SourcePanelGeometry[]
  sheddings?: readonly VortexSheddingEdge[]
  bodies?: readonly SourcePanelGeometry[]
  freestream: Vec3
  density?: number
  momentReference?: Vec3
  externalVelocity?: ExternalVelocity
  integrationOrder?: number
}): VortexRingResult {
  const { panels } = input
  const bodies = input.bodies ?? []
  const sheddings = input.sheddings ?? []
  if (panels.length + bodies.length === 0) throw new Error('E_AERO_NO_PANELS')
  const speed = magnitude(input.freestream)
  if (!(speed > 0)) throw new Error('E_AERO_ZERO_FREESTREAM')
  const density = input.density ?? 1.225
  const order = input.integrationOrder ?? 4
  const external = input.externalVelocity
  const nw = panels.length
  const matrix: number[][] = []
  const rhs: number[] = []

  for (const target of panels) {
    const row: number[] = []
    for (const source of panels) row.push(dot(ringVelocity(target.centroid, source.vertices), target.normal))
    for (const edge of sheddings) {
      row[edge.panel] += dot(horseshoeVelocity(target.centroid, edge), target.normal)
      if (edge.partnerPanel !== undefined) row[edge.partnerPanel] += dot(horseshoeVelocity(target.centroid, edge, -1, true), target.normal)
    }
    for (const source of bodies) row.push(dot(sourcePanelVelocity(target.centroid, source, order), target.normal))
    matrix.push(row)
    rhs.push(-dot(add(input.freestream, external?.(target.centroid) ?? [0, 0, 0]), target.normal))
  }
  for (let targetIndex = 0; targetIndex < bodies.length; targetIndex += 1) {
    const target = bodies[targetIndex]
    const row: number[] = []
    for (const source of panels) row.push(dot(ringVelocity(target.centroid, source.vertices), target.normal))
    for (const edge of sheddings) {
      row[edge.panel] += dot(horseshoeVelocity(target.centroid, edge), target.normal)
      if (edge.partnerPanel !== undefined) row[edge.partnerPanel] += dot(horseshoeVelocity(target.centroid, edge, -1, true), target.normal)
    }
    for (let sourceIndex = 0; sourceIndex < bodies.length; sourceIndex += 1) {
      row.push(targetIndex === sourceIndex ? 0.5 : dot(sourcePanelVelocity(target.centroid, bodies[sourceIndex], order), target.normal))
    }
    matrix.push(row)
    rhs.push(-dot(add(input.freestream, external?.(target.centroid) ?? [0, 0, 0]), target.normal))
  }

  const solution = solveDense(matrix, rhs)
  const gammas = solution.slice(0, nw)
  const strengths = solution.slice(nw)
  const momentReference = input.momentReference ?? [0, 0, 0]
  const force: Vec3 = [0, 0, 0]
  const moment: Vec3 = [0, 0, 0]
  let referenceArea = 0
  const resultPanels: VortexRingPanel[] = panels.map((panel, panelIndex) => {
    referenceArea += panel.area
    return { ...panel, gamma: gammas[panelIndex], force: [0, 0, 0] }
  })
  // 总力先用尾缘脱落环量估算；非发尾迹面元不伪造分布力。
  for (const edge of sheddings) {
    const gamma = gammas[edge.panel] - (edge.partnerPanel === undefined ? 0 : gammas[edge.partnerPanel])
    const edgeForce = scale(cross(sub(edge.b, edge.a), input.freestream), density * gamma)
    const midpoint = scale(add(edge.a, edge.b), 0.5)
    const edgeMoment = cross(sub(midpoint, momentReference), edgeForce)
    for (let axis = 0; axis < 3; axis += 1) {
      resultPanels[edge.panel].force[axis] += edgeForce[axis]
      force[axis] += edgeForce[axis]
      moment[axis] += edgeMoment[axis]
    }
  }

  const q = 0.5 * density * speed * speed
  const bodyPanels: SourcePanel[] = bodies.map((panel, index) => {
    const velocity = add(input.freestream, totalInducedVelocity(
      panel.centroid, panels, gammas, sheddings, bodies, strengths, external,
    ))
    const withoutSelf = sub(velocity, scale(sourcePanelVelocity(panel.centroid, panel, order), strengths[index]))
    const tangential = sub(withoutSelf, scale(panel.normal, dot(withoutSelf, panel.normal)))
    const cp = 1 - dot(tangential, tangential) / (speed * speed)
    const panelForce = scale(panel.normal, -q * cp * panel.area)
    const panelMoment = cross(sub(panel.centroid, momentReference), panelForce)
    for (let axis = 0; axis < 3; axis += 1) {
      force[axis] += panelForce[axis]
      moment[axis] += panelMoment[axis]
    }
    return { ...panel, strength: strengths[index], cp, velocity, force: panelForce }
  })

  const dragDirection = normalize(input.freestream)
  const liftDirection = normalize(sub([0, 0, 1], scale(dragDirection, dragDirection[2])))
  const lift = dot(force, liftDirection)
  return {
    panels: resultPanels, sheddings: [...sheddings], bodyPanels, force, moment, lift,
    cl: referenceArea > 1e-12 ? lift / (q * referenceArea) : 0,
    referenceArea, dynamicPressure: q,
    maxNormalResidual: Math.max(...matrix.map((row, index) => Math.abs(row.reduce((sum, value, column) => sum + value * solution[column], 0) - rhs[index]))),
    influenceMatrix: matrix,
    warnings: [
      '开放薄面涡环＋显式尾缘刚性尾迹＋实体源面元；未包含自由尾迹卷起、黏性和失速。',
      '机翼总力由尾缘脱落环量估算；实体 Cp 使用切向速度。翼面 Cp 与偶极子梯度尚需独立验证。',
    ],
    ...(external ? { externalVelocity: external } : {}),
  }
}

/** 开放薄面涡环求解；与 solveVortexRingCoupled 共用同一实现，避免两套符号约定。 */
export function solveVortexRing(input: {
  panels: readonly SourcePanelGeometry[]
  sheddings?: readonly VortexSheddingEdge[]
  freestream: Vec3
  density?: number
  momentReference?: Vec3
  externalVelocity?: ExternalVelocity
  integrationOrder?: number
}): VortexRingResult {
  return solveVortexRingCoupled({ ...input, bodies: [] })
}

/** 涡环、尾迹、实体源强和外加速度的空间诱导速度采样。 */
export function vortexRingInducedVelocity(point: Vec3, result: VortexRingResult): Vec3 {
  return totalInducedVelocity(
    point,
    result.panels,
    result.panels.map((panel) => panel.gamma),
    result.sheddings,
    result.bodyPanels,
    result.bodyPanels.map((panel) => panel.strength),
    result.externalVelocity,
  )
}

/** 构造矩形薄翼三角网格及尾缘脱落边，供有限翼基准与后续几何适配复用。 */
export function rectangularWingVortexGrid(input: {
  span: number
  chord: number
  spanwisePanels: number
  chordwisePanels: number
}): { panels: SourcePanelGeometry[]; sheddings: VortexSheddingEdge[] } {
  const ns = Math.max(1, Math.round(input.spanwisePanels))
  const nc = Math.max(1, Math.round(input.chordwisePanels))
  const panels: SourcePanelGeometry[] = []
  const sheddings: VortexSheddingEdge[] = []
  const point = (chordIndex: number, spanIndex: number): Vec3 => [
    -input.chord * chordIndex / nc,
    -input.span / 2 + input.span * spanIndex / ns,
    0,
  ]
  for (let i = 0; i < ns; i += 1) {
    for (let j = 0; j < nc; j += 1) {
      const le0 = point(j, i)
      const le1 = point(j, i + 1)
      const te1 = point(j + 1, i + 1)
      const te0 = point(j + 1, i)
      panels.push(makeSourceTriangle(le0, le1, te1))
      panels.push(makeSourceTriangle(le0, te1, te0))
      if (j === nc - 1) {
        sheddings.push({
          panel: panels.length - 1,
          a: te0, b: te1, directionA: [-1, 0, 0], directionB: [-1, 0, 0],
        })
      }
    }
  }
  return { panels, sheddings }
}
