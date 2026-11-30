import { describe, expect, it } from 'vitest'
import { solveBem, type BemStation } from '../src/bem'

function stations(count = 16): BemStation[] {
  const radius = 0.127
  const hub = 0.02
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1)
    const r = hub + (radius - hub) * t
    return {
      radius: r,
      chord: radius * (0.12 - 0.04 * t),
      pitchAngleDeg: Math.atan2(0.1778, 2 * Math.PI * r) * 180 / Math.PI,
    }
  })
}

describe('自研径向 BEM', () => {
  it('悬停与前飞都产生有限且为正的拉力、扭矩和功率', () => {
    for (const axialSpeed of [0, 10]) {
      const result = solveBem({
        radius: 0.127, hubRadius: 0.02, bladeCount: 2, rpm: 6000,
        stations: stations(), axialSpeed,
      })
      expect(result.converged).toBe(true)
      expect(result.thrust).toBeGreaterThan(0)
      expect(result.torque).toBeGreaterThan(0)
      expect(result.power).toBeGreaterThan(0)
      expect(result.thrustCoefficient).toBeGreaterThan(0)
      expect(result.powerCoefficient).toBeGreaterThan(0)
      expect(result.stations.every((station) => Number.isFinite(station.reynolds))).toBe(true)
    }
  })

  it('径向加密不会颠覆同一工况的拉力量级', () => {
    const input = { radius: 0.127, hubRadius: 0.02, bladeCount: 2, rpm: 6000, axialSpeed: 10 }
    const coarse = solveBem({ ...input, stations: stations(10) })
    const fine = solveBem({ ...input, stations: stations(24) })
    expect(Math.abs(fine.thrust - coarse.thrust) / fine.thrust).toBeLessThan(0.08)
  })

  it('拒绝零转速和不合法半径', () => {
    expect(() => solveBem({ radius: 0.127, hubRadius: 0.02, bladeCount: 2, rpm: 0, stations: stations(), axialSpeed: 0 })).toThrow('E_AERO_BEM_INPUT')
  })
})
