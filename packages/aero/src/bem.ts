/** 径向叶素动量（BEM）实验实现；SI 单位，转轴正向为拉力方向。 */

export interface BemStation {
  radius: number
  chord: number
  /** 桨距角，相对于旋转平面，deg。 */
  pitchAngleDeg: number
}

export interface PolarSample {
  cl: number
  cd: number
}

export type Polar = (alphaRad: number, reynolds: number, mach: number) => PolarSample

export interface BemInput {
  radius: number
  hubRadius: number
  bladeCount: number
  rpm: number
  stations: readonly BemStation[]
  /** 飞行器沿拉力轴的爬升速度；前飞螺旋桨的轴向来流为正。 */
  axialSpeed: number
  density?: number
  kinematicViscosity?: number
  speedOfSound?: number
  polar?: Polar
  /** 实际极曲线标识；用于区分真实数据与默认测试曲线。 */
  polarId?: string
  maxIterations?: number
}

export interface BemStationResult extends BemStation {
  inducedVelocity: number
  inflowAngleDeg: number
  angleOfAttackDeg: number
  relativeVelocity: number
  reynolds: number
  mach: number
  cl: number
  cd: number
  tipHubLoss: number
  thrustPerSpan: number
  torquePerSpan: number
  converged: boolean
}

export interface BemResult {
  thrust: number
  torque: number
  power: number
  advanceRatio: number
  thrustCoefficient: number
  powerCoefficient: number
  tipSpeed: number
  stations: BemStationResult[]
  iterations: number
  converged: boolean
  warnings: string[]
}

/** 仅作数值链路测试的附着流薄翼型极曲线，不是低雷诺数实测数据库。 */
export const thinAirfoilPolar: Polar = (alpha) => ({
  cl: 2 * Math.PI * alpha,
  cd: 0.008 + 0.02 * (2 * Math.PI * alpha) ** 2,
})

function prandtlLoss(radius: number, input: BemInput, phi: number): number {
  const sinPhi = Math.max(Math.abs(Math.sin(phi)), 1e-4)
  const tipExponent = input.bladeCount * (input.radius - radius) / (2 * Math.max(radius, 1e-9) * sinPhi)
  const hubExponent = input.bladeCount * (radius - input.hubRadius) / (2 * Math.max(radius, 1e-9) * sinPhi)
  const factor = (exponent: number): number => 2 / Math.PI * Math.acos(Math.min(1, Math.exp(-Math.max(0, exponent))))
  return Math.max(0.02, Math.min(1, factor(tipExponent) * factor(hubExponent)))
}

function trapezoid(values: readonly number[], radii: readonly number[]): number {
  let sum = 0
  for (let i = 1; i < values.length; i += 1) {
    sum += 0.5 * (values[i] + values[i - 1]) * (radii[i] - radii[i - 1])
  }
  return sum
}

export function solveBem(input: BemInput): BemResult {
  if (!(input.radius > input.hubRadius && input.hubRadius >= 0)) throw new Error('E_AERO_BEM_RADIUS')
  if (!(input.rpm > 0) || input.bladeCount < 2 || input.stations.length < 2) throw new Error('E_AERO_BEM_INPUT')
  const rho = input.density ?? 1.225
  const nu = input.kinematicViscosity ?? 1.5e-5
  const sound = input.speedOfSound ?? 343
  const polar = input.polar ?? thinAirfoilPolar
  const omega = input.rpm * 2 * Math.PI / 60
  const maxIterations = input.maxIterations ?? 200
  let maxIterationsUsed = 0
  let outsideAttachedRange = false

  const evaluate = (station: BemStation, vi: number): Omit<BemStationResult, 'inducedVelocity' | 'converged'> => {
    const theta = station.pitchAngleDeg * Math.PI / 180
    const vp = input.axialSpeed + vi
    const vt = omega * station.radius
    const phi = Math.atan2(vp, vt)
    const alpha = theta - phi
    const relativeVelocity = Math.hypot(vp, vt)
    const reynolds = relativeVelocity * station.chord / nu
    const mach = relativeVelocity / sound
    const { cl, cd } = polar(alpha, reynolds, mach)
    if (Math.abs(alpha) > 12 * Math.PI / 180) outsideAttachedRange = true
    const coefficient = 0.5 * rho * input.bladeCount * relativeVelocity ** 2 * station.chord
    return {
      ...station, inflowAngleDeg: phi * 180 / Math.PI, angleOfAttackDeg: alpha * 180 / Math.PI,
      relativeVelocity, reynolds, mach, cl, cd, tipHubLoss: prandtlLoss(station.radius, input, phi),
      thrustPerSpan: coefficient * (cl * Math.cos(phi) - cd * Math.sin(phi)),
      torquePerSpan: coefficient * (cl * Math.sin(phi) + cd * Math.cos(phi)) * station.radius,
    }
  }

  // 每个径向叶素求解 F(vi)=dT_blade/dr−dT_momentum/dr=0。
  // 动量项随 vi 单调增长，使用括区间二分避免叶尖/叶根处固定点迭代振荡。
  const finalStations: BemStationResult[] = input.stations.map((station) => {
    const residual = (vi: number): number => {
      const state = evaluate(station, vi)
      return state.thrustPerSpan
        - 4 * Math.PI * rho * station.radius * state.tipHubLoss * (input.axialSpeed + vi) * vi
    }
    let low = 0
    let high = Math.max(1, omega * input.radius * 0.25)
    let iterations = 0
    let converged = false
    if (residual(0) <= 0) {
      high = 0
      converged = true
    } else {
      while (residual(high) > 0 && iterations < 60) {
        high *= 2
        iterations += 1
      }
      converged = residual(high) <= 0
      while (converged && iterations < maxIterations) {
        const middle = 0.5 * (low + high)
        if (residual(middle) > 0) low = middle
        else high = middle
        iterations += 1
        if (high - low <= 1e-8 * Math.max(1, middle)) break
      }
      converged = converged && high - low <= 1e-6 * Math.max(1, high)
    }
    const vi = 0.5 * (low + high)
    maxIterationsUsed = Math.max(maxIterationsUsed, iterations)
    return { ...evaluate(station, vi), inducedVelocity: vi, converged }
  })
  const radii = finalStations.map((station) => station.radius)
  const thrust = trapezoid(finalStations.map((station) => station.thrustPerSpan), radii)
  const torque = trapezoid(finalStations.map((station) => station.torquePerSpan), radii)
  const revolutionsPerSecond = input.rpm / 60
  const diameter = 2 * input.radius
  const power = torque * omega
  const warnings = [input.polar
    ? `BEM 使用 ${input.polarId ?? '调用方提供'} 的有效翼型极曲线；不收敛点不做外推。`
    : '实验 BEM：默认极曲线只用于数值链路测试，不能代替低雷诺数翼型实测数据。']
  if (thrust < 0 || power < 0) {
    warnings.push('当前桨距、转速和来流组合产生负拉力或负功率，可能处于顺桨／风车状态；请检查几何桨距和旋向，不取绝对值冒充推进性能。')
  }
  if (outsideAttachedRange) warnings.push(input.polar
    ? '至少一个叶素攻角超出 ±12°；已使用有效极曲线，但仍需关注分离和低阶 BEM 的适用范围。'
    : '至少一个叶素攻角超出 ±12° 的默认附着流建议范围；需要真实极曲线与失速模型。')
  if (omega * input.radius / sound > 0.8) warnings.push('桨尖马赫数超过 0.8；当前不可压模型不适用。')
  if (finalStations.some((station) => !station.converged)) warnings.push('至少一个叶素达到迭代上限。')
  return {
    thrust, torque, power,
    advanceRatio: input.axialSpeed / (revolutionsPerSecond * diameter),
    thrustCoefficient: thrust / (rho * revolutionsPerSecond ** 2 * diameter ** 4),
    powerCoefficient: power / (rho * revolutionsPerSecond ** 3 * diameter ** 5),
    tipSpeed: omega * input.radius,
    stations: finalStations,
    iterations: maxIterationsUsed,
    converged: finalStations.every((station) => station.converged),
    warnings,
  }
}
