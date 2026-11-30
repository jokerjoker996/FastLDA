import { describe, expect, it } from 'vitest'
import { solveCoupled } from '../src/coupled'
import { applyWingPolarCorrections } from '../src/wing-viscous'
import type { AirfoilPolarData } from '../src/airfoil-polars'
import { rectangularWing } from './vlm.test'

function database(): Record<string, AirfoilPolarData> {
  return {
    test: {
      airfoilId: 'test', source: 'synthetic-wing-viscous-test',
      series: [1e4, 1e6].flatMap(reynolds => [0, 0.3].map(mach => ({
        reynolds, mach,
        points: [
          { alphaDeg: -20, cl: -2, cd: 0.03, cm: 0.02 },
          { alphaDeg: 0, cl: 0, cd: 0.01, cm: 0 },
          { alphaDeg: 10, cl: 1, cd: 0.02, cm: -0.05 },
          { alphaDeg: 15, cl: 1.2, cd: 0.04, cm: -0.08 },
          { alphaDeg: 20, cl: 0.9, cd: 0.12, cm: -0.12 },
        ],
      }))),
    },
  }
}

function wing() {
  const surface = rectangularWing(1, 0.1, 8, 2)
  for (const station of surface.stations) station.airfoilId = 'test'
  return surface
}

describe('VLM 与翼型黏性极曲线耦合', () => {
  it('为截面增加阻力与力矩，而不是只显示极曲线', () => {
    const inviscid = solveCoupled({ surfaces: [wing()], bodies: [], freestream: [-15, 0, 0], angleOfAttackDeg: 4 })
    const result = applyWingPolarCorrections(inviscid, { airfoilPolars: database() })
    expect(result.profileDrag!).toBeGreaterThan(0)
    expect(result.profileMoment![1]).not.toBe(0)
    expect(result.wingPanels.every(panel => (panel.sectionCd ?? 0) > 0 && panel.polarStatus === 'ok')).toBe(true)
    expect(result.wingPanels.every(panel => (panel.reynolds ?? 0) > 0)).toBe(true)
    expect(result.warnings.some(warning => warning.includes('XFOIL 准三维修正'))).toBe(true)
  })

  it('超出有效 Cl 的面元明确标记失速，不生成虚假阻力', () => {
    const result = applyWingPolarCorrections(
      solveCoupled({ surfaces: [wing()], bodies: [], freestream: [-15, 0, 0], angleOfAttackDeg: 25 }),
      { airfoilPolars: database() },
    )
    expect(result.wingPanels.some(panel => panel.polarStatus === 'outside-cl')).toBe(true)
    expect(result.wingPanels.filter(panel => panel.polarStatus === 'outside-cl').every(panel => panel.sectionCd === undefined)).toBe(true)
    expect(result.warnings.some(warning => warning.includes('失速'))).toBe(true)
  })
})
