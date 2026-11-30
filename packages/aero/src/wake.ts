/** 时间平均、均匀载荷的刚性远尾迹圆柱模型；只用于一阶旋翼—翼面耦合试验。 */
import { add, dot, magnitude, normalize, scale, sub, type Vec3 } from './math'

export interface UniformSlipstream {
  center: Vec3
  /** 旋翼拉力方向单位向量。 */
  axis: Vec3
  radius: number
  thrust: number
  freestream: Vec3
  density?: number
}

export interface SlipstreamModel {
  inducedVelocityAtDisk: number
  farWakeRadius: number
  wakeDirection: Vec3
  velocityAt(point: Vec3): Vec3
}

export function createDuctedSlipstream(input: UniformSlipstream & { maxRadius: number }): SlipstreamModel {
  const base = createUniformSlipstream(input)
  const axis = normalize(input.axis)
  const farWakeRadius = Math.min(base.farWakeRadius, input.maxRadius)
  return {
    ...base,
    farWakeRadius,
    velocityAt(point) {
      if (input.thrust <= 0 || base.inducedVelocityAtDisk <= 0) return [0, 0, 0]
      const relative = sub(point, input.center)
      const downstream = dot(relative, base.wakeDirection)
      if (downstream <= 0) return [0, 0, 0]
      const radial = magnitude(sub(relative, scale(base.wakeDirection, downstream)))
      return radial <= farWakeRadius ? scale(axis, -2 * base.inducedVelocityAtDisk) : [0, 0, 0]
    },
  }
}

export function createUniformSlipstream(input: UniformSlipstream): SlipstreamModel {
  const axis = normalize(input.axis)
  const density = input.density ?? 1.225
  const area = Math.PI * input.radius ** 2
  const climbSpeed = -dot(input.freestream, axis)
  const vi = -climbSpeed / 2 + Math.sqrt((climbSpeed / 2) ** 2 + Math.max(0, input.thrust) / (2 * density * area))
  const farSpeed = Math.max(1e-9, climbSpeed + 2 * vi)
  const farWakeRadius = input.radius * Math.sqrt(Math.max(0, climbSpeed + vi) / farSpeed)
  const wakeDirection = normalize(add(input.freestream, scale(axis, -vi)))
  return {
    inducedVelocityAtDisk: vi,
    farWakeRadius,
    wakeDirection,
    velocityAt(point) {
      if (input.thrust <= 0 || vi <= 0) return [0, 0, 0]
      const relative = sub(point, input.center)
      const downstream = dot(relative, wakeDirection)
      if (downstream <= 0) return [0, 0, 0]
      const radial = magnitude(sub(relative, scale(wakeDirection, downstream)))
      return radial <= farWakeRadius ? scale(axis, -2 * vi) : [0, 0, 0]
    },
  }
}
