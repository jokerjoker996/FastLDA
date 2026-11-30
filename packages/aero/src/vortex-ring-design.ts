/** VLM 平均弦面与全三维涡环结果到统一 CoupledResult 的适配。 */
import {
  add, magnitude, normalize, scale, sub, type Vec3,
} from './math'
import { makeSourceTriangle, type SourcePanelGeometry } from './source'
import { sampleVlmChordPoint, stationAt, type VlmSurface } from './vlm'
import type { ExternalVelocity } from './vlm'
import {
  solveVortexRingCoupled, vortexRingInducedVelocity,
  type VortexRingResult, type VortexSheddingEdge,
} from './vortex-ring'
import type { CoupledResult, CoupledWingPanel, VortexFilament } from './coupled'

export function buildVortexGridFromVlmSurface(
  surface: VlmSurface,
  freestream: Vec3,
): { panels: SourcePanelGeometry[]; sheddings: VortexSheddingEdge[] } {
  const ns = Math.max(1, Math.round(surface.spanwisePanels))
  const nc = Math.max(1, Math.round(surface.chordwisePanels))
  const stations = surface.stations
  const y0 = stations[0].leadingEdge[1]
  const y1 = stations[stations.length - 1].leadingEdge[1]
  if (!(y1 > y0)) throw new Error('E_AERO_VLM_SPAN')
  const direction = normalize(freestream)
  const point = (chordIndex: number, spanIndex: number): Vec3 => {
    const y = y0 + (y1 - y0) * spanIndex / ns
    return sampleVlmChordPoint(surface, stationAt(stations, y), chordIndex / nc)
  }
  const panels: SourcePanelGeometry[] = []
  const sheddings: VortexSheddingEdge[] = []
  for (let i = 0; i < ns; i += 1) {
    const middle = stationAt(stations, y0 + (y1 - y0) * (i + 0.5) / ns)
    const airfoil = {
      ...(middle.airfoilId ? { airfoilId: middle.airfoilId } : {}),
      ...(middle.airfoilIdB ? { airfoilIdB: middle.airfoilIdB, airfoilBlend: middle.airfoilBlend } : {}),
    }
    for (let j = 0; j < nc; j += 1) {
      const le0 = point(j, i)
      const le1 = point(j, i + 1)
      const te1 = point(j + 1, i + 1)
      const te0 = point(j + 1, i)
      panels.push({ ...makeSourceTriangle(le0, le1, te1, undefined, surface.componentId), ...airfoil })
      panels.push({ ...makeSourceTriangle(le0, te1, te0, undefined, surface.componentId), ...airfoil })
      if (j === nc - 1) {
        sheddings.push({
          panel: panels.length - 1,
          a: te0, b: te1, directionA: direction, directionB: direction,
        })
      }
    }
  }
  return { panels, sheddings }
}

function asCoupledResult(result: VortexRingResult, freestream: Vec3): CoupledResult {
  const speed = magnitude(freestream)
  const wakeLength = Math.max(100 * Math.max(...result.panels.map((panel) => magnitude(sub(panel.vertices[1], panel.vertices[0]))), speed), 100)
  const wingPanels: CoupledWingPanel[] = result.panels.map((panel) => {
    const boundRight = panel.vertices[0]
    const boundLeft = panel.vertices[1]
    const span = Math.max(1e-12, magnitude(sub(boundLeft, boundRight)))
    const chord = panel.area / span
    const inducedVelocity = vortexRingInducedVelocity(panel.centroid, result)
    return {
      boundRight, boundLeft,
      control: panel.centroid,
      boundMidpoint: scale(add(boundRight, boundLeft), 0.5),
      normal: panel.normal, area: panel.area,
      ...(panel.componentId ? { componentId: panel.componentId } : {}),
      ...(panel.airfoilId ? { airfoilId: panel.airfoilId } : {}),
      ...(panel.airfoilIdB ? { airfoilIdB: panel.airfoilIdB, airfoilBlend: panel.airfoilBlend } : {}),
      gamma: panel.gamma,
      sectionCl: 2 * panel.gamma / Math.max(1e-12, speed * chord),
      inducedVelocity,
      localVelocity: add(freestream, inducedVelocity),
      force: panel.force,
    }
  })
  const filaments: VortexFilament[] = result.sheddings.map((edge) => ({
    boundRight: edge.a, boundLeft: edge.b,
    farRight: add(edge.a, scale(normalize(edge.directionA), wakeLength)),
    farLeft: add(edge.b, scale(normalize(edge.directionB), wakeLength)),
    gamma: result.panels[edge.panel].gamma - (edge.partnerPanel === undefined ? 0 : result.panels[edge.partnerPanel].gamma),
    ...(result.panels[edge.panel].componentId ? { componentId: result.panels[edge.panel].componentId } : {}),
  }))
  return {
    wingPanels,
    bodyPanels: result.bodyPanels,
    filaments,
    referenceArea: result.referenceArea,
    dynamicPressure: result.dynamicPressure,
    force: result.force,
    moment: result.moment,
    lift: result.lift,
    cl: result.cl,
    maxNormalResidual: result.maxNormalResidual,
    wakeLength,
    externalVelocity: result.externalVelocity ?? (() => [0, 0, 0]),
    inducedVelocity: (point) => vortexRingInducedVelocity(point, result),
    influenceMatrix: result.influenceMatrix,
    warnings: result.warnings,
  }
}

export function solveVortexRingAsCoupled(input: {
  surfaces: readonly VlmSurface[]
  bodies: readonly SourcePanelGeometry[]
  freestream: Vec3
  angleOfAttackDeg?: number
  density?: number
  momentReference?: Vec3
  externalVelocity?: ExternalVelocity
  integrationOrder?: number
}): CoupledResult {
  const alpha = (input.angleOfAttackDeg ?? 0) * Math.PI / 180
  const speed = magnitude(input.freestream)
  const freestream: Vec3 = [
    input.freestream[0] * Math.cos(alpha), input.freestream[1], input.freestream[2] + speed * Math.sin(alpha),
  ]
  const panels: SourcePanelGeometry[] = []
  const sheddings: VortexSheddingEdge[] = []
  for (const surface of input.surfaces) {
    const grid = buildVortexGridFromVlmSurface(surface, freestream)
    const panelOffset = panels.length
    panels.push(...grid.panels)
    sheddings.push(...grid.sheddings.map((edge) => ({ ...edge, panel: edge.panel + panelOffset })))
  }
  const result = solveVortexRingCoupled({
    panels, sheddings, bodies: input.bodies, freestream,
    density: input.density, momentReference: input.momentReference,
    externalVelocity: input.externalVelocity, integrationOrder: input.integrationOrder,
  })
  return asCoupledResult(result, freestream)
}
