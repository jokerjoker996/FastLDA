/** VLM／涡环截面环量与 XFOIL 黏性极曲线的准三维耦合。 */
import type { CoupledResult } from './coupled'
import { lookupPanelPolar, type AirfoilPolarData } from './airfoil-polars'
import { add, cross, dot, magnitude, normalize, scale, sub, type Vec3 } from './math'

export interface WingViscousInput {
  airfoilPolars?: Record<string, AirfoilPolarData>
  kinematicViscosity?: number
  speedOfSound?: number
  momentReference?: Vec3
}

export function applyWingPolarCorrections(result: CoupledResult, input: WingViscousInput): CoupledResult {
  const database = input.airfoilPolars
  if (!database || Object.keys(database).length === 0 || result.wingPanels.length === 0) return result
  const nu = input.kinematicViscosity ?? 1.5e-5
  const sound = input.speedOfSound ?? 343
  const reference = input.momentReference ?? [0, 0, 0]
  let profileDrag = 0
  let stalled = 0
  let missing = 0
  let corrected = 0
  const profileMoment: Vec3 = [0, 0, 0]
  for (const panel of result.wingPanels) {
    const bound = sub(panel.boundLeft, panel.boundRight)
    const span = Math.max(1e-12, magnitude(bound))
    const chord = Math.max(1e-12, panel.area / span)
    const speed = Math.max(1e-9, magnitude(panel.localVelocity))
    const reynolds = speed * chord / nu
    const mach = speed / sound
    panel.reynolds = reynolds
    panel.mach = mach
    const lookup = lookupPanelPolar(database, panel, panel.sectionCl, reynolds, mach)
    if (!lookup.ok) {
      panel.polarStatus = lookup.reason
      panel.polarMessage = lookup.message
      if (lookup.reason === 'outside-cl') stalled += 1
      else missing += 1
      continue
    }
    const sample = lookup.sample
    const drag = result.dynamicPressure * panel.area * sample.cd
    const dragForce = scale(normalize(panel.localVelocity), drag)
    const sectionMoment = scale(normalize(bound), result.dynamicPressure * panel.area * chord * sample.cm)
    const dragMoment = cross(sub(panel.boundMidpoint, reference), dragForce)
    panel.force = add(panel.force, dragForce)
    panel.sectionCd = sample.cd
    panel.sectionCm = sample.cm
    panel.profileDrag = drag
    panel.polarStatus = 'ok'
    for (let axis = 0; axis < 3; axis += 1) {
      result.force[axis] += dragForce[axis]
      result.moment[axis] += dragMoment[axis] + sectionMoment[axis]
      profileMoment[axis] += dragMoment[axis] + sectionMoment[axis]
    }
    profileDrag += drag
    corrected += 1
  }
  const wake = result.filaments[0]
  const dragDirection = wake ? normalize(sub(wake.farRight, wake.boundRight)) : [1, 0, 0] as Vec3
  const liftDirection = normalize(sub([0, 0, 1], scale(dragDirection, dragDirection[2])))
  result.lift = dot(result.force, liftDirection)
  result.cl = result.referenceArea > 1e-12 ? result.lift / (result.dynamicPressure * result.referenceArea) : 0
  result.profileDrag = profileDrag
  result.profileMoment = profileMoment
  result.warnings.push(`XFOIL 准三维修正：${corrected} 个翼面面元按局部 Re/M 插值截面阻力与力矩；未将二维极曲线当作三维 CFD。`)
  if (stalled > 0) result.warnings.push(`${stalled} 个翼面面元超过翼型有效 Cl 范围，已标记失速；保留无黏环量但不伪造这些点的黏性阻力。`)
  if (missing > 0) result.warnings.push(`${missing} 个翼面面元缺少当前 Re/M 或 Cl 的有效 XFOIL 数据，未使用默认曲线替代。`)
  return result
}
