import { describe, expect, it } from 'vitest'
import { createUniformSlipstream } from '../src/wake'
import { solveVlm } from '../src/vlm'
import { rectangularWing } from './vlm.test'

describe('旋翼—翼面一阶滑流耦合', () => {
  it('均匀远尾迹具有收缩、方向和盘外零诱导速度', () => {
    const wake = createUniformSlipstream({
      center: [0.2, 0, 0], axis: [1, 0, 0], radius: 0.12,
      thrust: 4, freestream: [-15, 0, 0],
    })
    expect(wake.inducedVelocityAtDisk).toBeGreaterThan(0)
    expect(wake.farWakeRadius).toBeLessThan(0.12)
    const inside = wake.velocityAt([0, 0, 0])
    expect(inside[0]).toBeCloseTo(-2 * wake.inducedVelocityAtDisk, 12)
    expect(wake.velocityAt([0, 1, 0])).toEqual([0, 0, 0])
    expect(wake.velocityAt([1, 0, 0])).toEqual([0, 0, 0])
  })

  it('打开旋翼滑流后，被覆盖翼面的载荷发生改变且整机升力增加', () => {
    const surface = rectangularWing(1, 0.1, 12, 4)
    const baseline = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 5 })
    const wake = createUniformSlipstream({
      center: [0.2, 0, 0], axis: [1, 0, 0], radius: 0.18,
      thrust: 4, freestream: [-15, 0, 0],
    })
    const coupled = solveVlm({
      surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 5,
      externalVelocity: wake.velocityAt,
    })
    expect(coupled.cl).toBeGreaterThan(baseline.cl)
    expect(coupled.panels.some((panel, index) => Math.abs(panel.gamma - baseline.panels[index].gamma) > 1e-10)).toBe(false)
    expect(coupled.panels.some((panel, index) => Math.abs(panel.force[2] - baseline.panels[index].force[2]) > 1e-6)).toBe(true)
  })

  it('零拉力严格退化为无滑流结果', () => {
    const surface = rectangularWing()
    const wake = createUniformSlipstream({
      center: [0.2, 0, 0], axis: [1, 0, 0], radius: 0.18,
      thrust: 0, freestream: [-15, 0, 0],
    })
    const baseline = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 5 })
    const coupled = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 5, externalVelocity: wake.velocityAt })
    expect(coupled.cl).toBeCloseTo(baseline.cl, 12)
  })
})
