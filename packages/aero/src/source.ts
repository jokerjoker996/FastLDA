/** 闭合三角面常量源面元：Neumann 无穿透、Cp、压力载荷与速度场采样。 */
import { add, cross, dot, magnitude, normalize, scale, solveDense, sub, type Vec3 } from './math'
import type { ExternalVelocity } from './vlm'

export interface SourcePanel {
  vertices: [Vec3, Vec3, Vec3]
  centroid: Vec3
  normal: Vec3
  area: number
  componentId?: string
  airfoilId?: string
  airfoilIdB?: string
  airfoilBlend?: number
  strength: number
  cp: number
  velocity: Vec3
  force: Vec3
}

export interface SourcePanelGeometry extends Omit<SourcePanel, 'strength' | 'cp' | 'velocity' | 'force'> {}

export function makeSourceTriangle(a: Vec3, b: Vec3, c: Vec3, insidePoint?: Vec3, componentId?: string): SourcePanelGeometry {
  const crossVector = cross(sub(b, a), sub(c, a))
  const area = magnitude(crossVector) / 2
  if (!(area > 1e-14)) throw new Error(`E_AERO_DEGENERATE_PANEL:${componentId ?? 'unknown'}:${JSON.stringify({ area, a, b, c })}`)
  let normal = normalize(crossVector)
  const centroid = scale(add(add(a, b), c), 1 / 3)
  if (insidePoint && dot(normal, sub(centroid, insidePoint)) < 0) normal = scale(normal, -1)
  return { vertices: [a, b, c], centroid, normal, area, ...(componentId ? { componentId } : {}) }
}

const gauss4X = [-0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526]
const gauss4W = [0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538]
const gauss6X = [-0.9324695142031521, -0.6612093864662645, -0.2386191860831969, 0.2386191860831969, 0.6612093864662645, 0.9324695142031521]
const gauss6W = [0.1713244923791704, 0.3607615730481386, 0.4679139345726910, 0.4679139345726910, 0.3607615730481386, 0.1713244923791704]
const gauss8X = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498, 0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363]
const gauss8W = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620, 0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763]

function quadrature(order: number): { x: number[]; w: number[] } {
  if (order >= 8) return { x: gauss8X, w: gauss8W }
  if (order >= 6) return { x: gauss6X, w: gauss6W }
  return { x: gauss4X, w: gauss4W }
}

/** Duffy 变换把单位方形映射到三角形；返回总面积归一为 1 的积分点权重。 */
function trianglePoints(panel: SourcePanelGeometry, order: number): { point: Vec3; weight: number }[] {
  const { x, w } = quadrature(order)
  const [a, b, c] = panel.vertices
  const points: { point: Vec3; weight: number }[] = []
  let sum = 0
  for (let i = 0; i < x.length; i += 1) {
    const u = (x[i] + 1) / 2
    for (let j = 0; j < x.length; j += 1) {
      const v = (x[j] + 1) / 2
      const point = add(a, add(scale(sub(b, a), u), scale(sub(c, a), (1 - u) * v)))
      const weight = w[i] * w[j] * (1 - u) / 4
      points.push({ point, weight })
      sum += weight
    }
  }
  return points.map((entry) => ({ ...entry, weight: entry.weight / sum }))
}

function subdivide(panel: SourcePanelGeometry): SourcePanelGeometry[] {
  const [a, b, c] = panel.vertices
  const ab = scale(add(a, b), 0.5)
  const bc = scale(add(b, c), 0.5)
  const ca = scale(add(c, a), 0.5)
  const vertices: [Vec3, Vec3, Vec3][] = [
    [a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca],
  ]
  // 细长三角形本身可能刚过面积阈值，但其子三角形会退化。
  // 此时停止细分并沿用父面元积分，不能让近场自适应把整个求解打断。
  if (vertices.some(([pa, pb, pc]) => magnitude(cross(sub(pb, pa), sub(pc, pa))) / 2 <= 1e-14)) return [panel]
  return vertices.map(([pa, pb, pc]) => makeSourceTriangle(pa, pb, pc, undefined, panel.componentId))
}

function velocityWithRefinement(point: Vec3, panel: SourcePanelGeometry, order: number, depth: number): Vec3 {
  if (depth > 0) {
    const children = subdivide(panel)
    if (!(children.length === 1 && children[0] === panel)) {
      let velocity: Vec3 = [0, 0, 0]
      for (const child of children) {
        const ratio = magnitude(sub(point, child.centroid)) / Math.sqrt(child.area)
        const childDepth = ratio < 1.5 ? Math.min(depth, 2) : ratio < 3 ? Math.min(depth, 1) : 0
        velocity = add(velocity, velocityWithRefinement(point, child, order, childDepth))
      }
      return velocity
    }
    // children=[panel] 表示子面元退化：落到下方父面元积分，不能再次递归。
  }
  let velocity: Vec3 = [0, 0, 0]
  for (const sample of trianglePoints(panel, order)) {
    const delta = sub(point, sample.point)
    const distance = magnitude(delta)
    if (distance < 1e-12) continue
    velocity = add(velocity, scale(delta, panel.area * sample.weight / (4 * Math.PI * distance ** 3)))
  }
  return velocity
}

/** 单位源强面元在任意点的诱导速度；近场自动细分三角形以缓解近奇异积分误差。 */
export function sourcePanelVelocity(point: Vec3, panel: SourcePanelGeometry, order = 6): Vec3 {
  const delta = sub(point, panel.centroid)
  const distance = magnitude(delta)
  const ratio = distance / Math.sqrt(panel.area)
  // 远场使用面元质心近似，避免在大矩阵装配中反复创建积分点对象。
  // 近场仍使用 Duffy 积分和自适应细分，不以远场近似掩盖近奇异。
  if (ratio >= 6 && distance > 1e-12) return scale(delta, panel.area / (4 * Math.PI * distance ** 3))
  const depth = ratio < 1.5 ? 2 : ratio < 3 ? 1 : 0
  return velocityWithRefinement(point, panel, order, depth)
}

export interface SourceSolveResult {
  panels: SourcePanel[]
  force: Vec3
  moment: Vec3
  dynamicPressure: number
  maxNormalResidual: number
  warnings: string[]
}

export function solveSourcePanels(input: {
  panels: readonly SourcePanelGeometry[]
  freestream: Vec3
  density?: number
  momentReference?: Vec3
  externalVelocity?: ExternalVelocity
  integrationOrder?: number
}): SourceSolveResult {
  const speed = magnitude(input.freestream)
  if (!(speed > 0)) throw new Error('E_AERO_ZERO_FREESTREAM')
  if (input.panels.length === 0) throw new Error('E_AERO_NO_PANELS')
  const external = input.externalVelocity ?? (() => [0, 0, 0] as Vec3)
  const order = input.integrationOrder ?? 6
  const matrix = input.panels.map((target, i) => input.panels.map((source, j) =>
    i === j ? 0.5 : dot(sourcePanelVelocity(target.centroid, source, order), target.normal)))
  const rhs = input.panels.map((panel) => -dot(add(input.freestream, external(panel.centroid)), panel.normal))
  const strengths = solveDense(matrix, rhs)
  const density = input.density ?? 1.225
  const q = 0.5 * density * speed * speed
  const force: Vec3 = [0, 0, 0]
  const moment: Vec3 = [0, 0, 0]
  const momentReference = input.momentReference ?? [0, 0, 0]
  const panels = input.panels.map((geometry, i) => {
    let velocity = add(input.freestream, external(geometry.centroid))
    for (let j = 0; j < input.panels.length; j += 1) {
      if (i !== j) velocity = add(velocity, scale(sourcePanelVelocity(geometry.centroid, input.panels[j], order), strengths[j]))
    }
    const tangentialVelocity = sub(velocity, scale(geometry.normal, dot(velocity, geometry.normal)))
    const cp = 1 - dot(tangentialVelocity, tangentialVelocity) / (speed * speed)
    const panelForce = scale(geometry.normal, -q * cp * geometry.area)
    const panelMoment = cross(sub(geometry.centroid, momentReference), panelForce)
    for (let axis = 0; axis < 3; axis += 1) {
      force[axis] += panelForce[axis]
      moment[axis] += panelMoment[axis]
    }
    return { ...geometry, strength: strengths[i], cp, velocity, force: panelForce }
  })
  let maxNormalResidual = 0
  for (let i = 0; i < input.panels.length; i += 1) {
    const target = input.panels[i]
    let induced = external(target.centroid)
    for (let j = 0; j < input.panels.length; j += 1) {
      const unit = i === j ? scale(target.normal, 0.5) : sourcePanelVelocity(target.centroid, input.panels[j], order)
      induced = add(induced, scale(unit, strengths[j]))
    }
    maxNormalResidual = Math.max(maxNormalResidual, Math.abs(dot(add(input.freestream, induced), target.normal)))
  }
  return {
    panels, force, moment, dynamicPressure: q, maxNormalResidual,
    warnings: ['常量源面元仅计算不可压势流；压力阻力、分离和黏性尾迹需另设模型。'],
  }
}

/** 已求源强分布在外部任意点的诱导速度，不添加自面元跳跃。 */
export function sourceFieldVelocity(
  point: Vec3,
  panels: readonly SourcePanelGeometry[],
  strengths?: readonly number[],
  order = 4,
): Vec3 {
  let velocity: Vec3 = [0, 0, 0]
  for (let i = 0; i < panels.length; i += 1) {
    velocity = add(velocity, scale(sourcePanelVelocity(point, panels[i], order), strengths?.[i] ?? 1))
  }
  return velocity
}
