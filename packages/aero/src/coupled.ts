/** 薄翼面 VLM 与闭合实体源面元的联立低阶求解器。 */
import {
  add, cross, dot, magnitude, normalize, scale, solveDense, sub, vortexSegmentVelocity, type Vec3,
} from './math'
import {
  buildPanels, type ExternalVelocity, type RawPanel, type VlmPanel, type VlmSurface,
} from './vlm'
import {
  sourceFieldVelocity, sourcePanelVelocity, type SourcePanel, type SourcePanelGeometry,
} from './source'

export interface CoupledWingPanel extends VlmPanel {
  /** 由局部环量换算的截面升力系数，不等同于三维压力系数。 */
  sectionCl: number
  inducedVelocity: Vec3
  localVelocity: Vec3
  sectionCd?: number
  sectionCm?: number
  profileDrag?: number
  reynolds?: number
  mach?: number
  polarStatus?: 'ok' | 'outside-cl' | 'no-data'
  polarMessage?: string
}

export interface VortexFilament {
  boundRight: Vec3
  boundLeft: Vec3
  farRight: Vec3
  farLeft: Vec3
  gamma: number
  componentId?: string
}

export interface CoupledResult {
  wingPanels: CoupledWingPanel[]
  bodyPanels: SourcePanel[]
  filaments: VortexFilament[]
  referenceArea: number
  dynamicPressure: number
  force: Vec3
  moment: Vec3
  lift: number
  cl: number
  /** XFOIL 截面黏性阻力与力矩；未提供极曲线时缺省。 */
  profileDrag?: number
  profileMoment?: Vec3
  maxNormalResidual: number
  wakeLength: number
  externalVelocity: ExternalVelocity
  warnings: string[]
  /** 供旋翼迭代复用的几何影响矩阵。 */
  influenceMatrix: number[][]
  /** 涡环等非 VLM 离散可覆盖统一场采样，避免再近似成马蹄涡。 */
  inducedVelocity?: (point: Vec3) => Vec3
}

function horseshoeVelocity(point: Vec3, panel: RawPanel, wakeDirection: Vec3, wakeLength: number): Vec3 {
  const farRight = add(panel.boundRight, scale(wakeDirection, wakeLength))
  const farLeft = add(panel.boundLeft, scale(wakeDirection, wakeLength))
  return add(add(
    vortexSegmentVelocity(point, farRight, panel.boundRight),
    vortexSegmentVelocity(point, panel.boundRight, panel.boundLeft)),
    vortexSegmentVelocity(point, panel.boundLeft, farLeft))
}

export function solveCoupled(input: {
  surfaces: readonly VlmSurface[]
  bodies: readonly SourcePanelGeometry[]
  freestream: Vec3
  angleOfAttackDeg?: number
  density?: number
  momentReference?: Vec3
  externalVelocity?: ExternalVelocity
  integrationOrder?: number
  /** 几何和网格不变时复用 AIC；旋翼迭代只更新右端入流。 */
  influenceMatrix?: number[][]
}): CoupledResult {
  const inputSpeed = magnitude(input.freestream)
  if (!(inputSpeed > 0)) throw new Error('E_AERO_ZERO_FREESTREAM')
  const alpha = (input.angleOfAttackDeg ?? 0) * Math.PI / 180
  const freestream: Vec3 = [
    input.freestream[0] * Math.cos(alpha), input.freestream[1], input.freestream[2] + inputSpeed * Math.sin(alpha),
  ]
  const speed = magnitude(freestream)
  const density = input.density ?? 1.225
  const external = input.externalVelocity ?? (() => [0, 0, 0] as Vec3)
  const wings = input.surfaces.flatMap(buildPanels)
  const bodies = [...input.bodies]
  const nw = wings.length
  const nb = bodies.length
  if (nw + nb === 0) throw new Error('E_AERO_NO_PANELS')
  const wakeDirection = normalize(freestream)
  const referenceLength = Math.max(...wings.map((panel) => magnitude(sub(panel.boundRight, panel.boundLeft))), speed)
  const wakeLength = Math.max(100 * referenceLength, 100)
  const order = input.integrationOrder ?? 4
  const matrix: number[][] = input.influenceMatrix?.map((row) => [...row]) ?? []
  const rhs: number[] = []

  if (!input.influenceMatrix) {
    for (const target of wings) {
      const row: number[] = []
      for (const source of wings) row.push(dot(horseshoeVelocity(target.control, source, wakeDirection, wakeLength), target.normal))
      for (const source of bodies) row.push(dot(sourcePanelVelocity(target.control, source, order), target.normal))
      matrix.push(row)
      rhs.push(-dot(add(freestream, external(target.control)), target.normal))
    }
    for (const target of bodies) {
      const row: number[] = []
      for (const source of wings) row.push(dot(horseshoeVelocity(target.centroid, source, wakeDirection, wakeLength), target.normal))
      for (const source of bodies) {
        const index = matrix.length - nw
        const sourceIndex = bodies.indexOf(source)
        row.push(index === sourceIndex ? 0.5 : dot(sourcePanelVelocity(target.centroid, source, order), target.normal))
      }
      matrix.push(row)
      rhs.push(-dot(add(freestream, external(target.centroid)), target.normal))
    }
  }
  if (input.influenceMatrix) {
    for (const target of wings) rhs.push(-dot(add(freestream, external(target.control)), target.normal))
    for (const target of bodies) rhs.push(-dot(add(freestream, external(target.centroid)), target.normal))
  }
  const solution = solveDense(matrix, rhs)
  const gammas = solution.slice(0, nw)
  const strengths = solution.slice(nw)
  const q = 0.5 * density * speed * speed
  const force: Vec3 = [0, 0, 0]
  const moment: Vec3 = [0, 0, 0]
  const momentReference = input.momentReference ?? [0, 0, 0]
  let referenceArea = 0

  const wingPanels = wings.map((geometry, i) => {
    let localVelocity = add(freestream, external(geometry.boundMidpoint))
    let inducedVelocity = external(geometry.control)
    for (let j = 0; j < nw; j += 1) {
      const horseshoe = horseshoeVelocity(geometry.control, wings[j], wakeDirection, wakeLength)
      inducedVelocity = add(inducedVelocity, scale(horseshoe, gammas[j]))
      if (i !== j) {
        localVelocity = add(localVelocity, scale(horseshoeVelocity(geometry.boundMidpoint, wings[j], wakeDirection, wakeLength), gammas[j]))
      }
    }
    for (let j = 0; j < nb; j += 1) {
      localVelocity = add(localVelocity, scale(sourcePanelVelocity(geometry.boundMidpoint, bodies[j], order), strengths[j]))
      inducedVelocity = add(inducedVelocity, scale(sourcePanelVelocity(geometry.control, bodies[j], order), strengths[j]))
    }
    const bound = sub(geometry.boundLeft, geometry.boundRight)
    const panelForce = scale(cross(localVelocity, bound), density * gammas[i])
    const panelMoment = cross(sub(geometry.boundMidpoint, momentReference), panelForce)
    const span = Math.max(1e-12, magnitude(bound))
    const chord = geometry.area / span
    referenceArea += geometry.area
    for (let axis = 0; axis < 3; axis += 1) {
      force[axis] += panelForce[axis]
      moment[axis] += panelMoment[axis]
    }
    return {
      ...geometry, gamma: gammas[i], force: panelForce,
      sectionCl: 2 * gammas[i] / Math.max(1e-12, speed * chord),
      inducedVelocity, localVelocity,
    }
  })

  const bodyPanels = bodies.map((geometry, i) => {
    let velocity = add(freestream, external(geometry.centroid))
    for (let j = 0; j < nw; j += 1) {
      velocity = add(velocity, scale(horseshoeVelocity(geometry.centroid, wings[j], wakeDirection, wakeLength), gammas[j]))
    }
    for (let j = 0; j < nb; j += 1) {
      if (i !== j) velocity = add(velocity, scale(sourcePanelVelocity(geometry.centroid, bodies[j], order), strengths[j]))
    }
    const tangential = sub(velocity, scale(geometry.normal, dot(velocity, geometry.normal)))
    const cp = 1 - dot(tangential, tangential) / (speed * speed)
    const panelForce = scale(geometry.normal, -q * cp * geometry.area)
    const panelMoment = cross(sub(geometry.centroid, momentReference), panelForce)
    for (let axis = 0; axis < 3; axis += 1) {
      force[axis] += panelForce[axis]
      moment[axis] += panelMoment[axis]
    }
    return { ...geometry, strength: strengths[i], cp, velocity, force: panelForce }
  })

  const dragDirection = normalize(freestream)
  const liftDirection = normalize(sub([0, 0, 1], scale(dragDirection, dragDirection[2])))
  const lift = dot(force, liftDirection)
  const filaments = wings.map((panel, i) => ({
    boundRight: panel.boundRight, boundLeft: panel.boundLeft,
    farRight: add(panel.boundRight, scale(wakeDirection, wakeLength)),
    farLeft: add(panel.boundLeft, scale(wakeDirection, wakeLength)),
    gamma: gammas[i], ...(panel.componentId ? { componentId: panel.componentId } : {}),
  }))
  return {
    wingPanels, bodyPanels, filaments, referenceArea, dynamicPressure: q,
    force, moment, lift,
    cl: referenceArea > 1e-12 ? lift / (q * referenceArea) : 0,
    maxNormalResidual: Math.max(...matrix.map((row, i) => Math.abs(row.reduce((sum, value, j) => sum + value * solution[j], 0) - rhs[i]))),
    wakeLength, externalVelocity: external,
    influenceMatrix: matrix,
    warnings: [
      '混合 VLM/源面元的三维流场为不可压势流；翼型黏性修正来自独立二维极曲线，不含三维分离和真实尾迹卷起。',
      '翼面 sectionCl 是环量换算的局部升力系数；实体 cp 是切向速度压力系数，二者色标不混用。',
    ],
  }
}

/** 耦合结果在任意空间点的诱导速度，供下洗、流线和剖面云图采样。 */
export function coupledInducedVelocity(point: Vec3, result: CoupledResult, integrationOrder = 4): Vec3 {
  if (result.inducedVelocity) return result.inducedVelocity(point)
  const wings = result.wingPanels
  const wakeDirection = normalize(result.filaments.length > 0
    ? sub(result.filaments[0].farRight, result.filaments[0].boundRight) : [1, 0, 0])
  let velocity = result.externalVelocity(point)
  for (let i = 0; i < wings.length; i += 1) {
    velocity = add(velocity, scale(horseshoeVelocity(point, wings[i], wakeDirection, result.wakeLength), wings[i].gamma))
  }
  return add(velocity, sourceFieldVelocity(point, result.bodyPanels, result.bodyPanels.map((panel) => panel.strength), integrationOrder))
}
