import { describe, expect, it } from 'vitest'
import { buildEllipsoidPanels } from '../src/body-geometry'
import { solveSourcePanels } from '../src/source'
import { coupledInducedVelocity, solveCoupled } from '../src/coupled'
import { rectangularWing } from './vlm.test'
import { magnitude } from '../src/math'

describe('翼身联立源—涡面元', () => {
  it('无翼面时与独立源面元结果一致', () => {
    const bodies = buildEllipsoidPanels({ length: 2, width: 2, height: 2, axialSegments: 6, radialSegments: 12 })
    const independent = solveSourcePanels({ panels: bodies, freestream: [-10, 0, 0] })
    const coupled = solveCoupled({ surfaces: [], bodies, freestream: [-10, 0, 0], integrationOrder: 6 })
    expect(coupled.wingPanels).toHaveLength(0)
    expect(coupled.maxNormalResidual).toBeLessThan(1e-8)
    for (let i = 0; i < bodies.length; i += 1) {
      expect(coupled.bodyPanels[i].strength).toBeCloseTo(independent.panels[i].strength, 8)
      expect(coupled.bodyPanels[i].cp).toBeCloseTo(independent.panels[i].cp, 8)
    }
  })

  it('翼身同时求解满足边界并保留涡线和场采样', () => {
    const surface = rectangularWing(1, 0.1, 8, 2)
    surface.position = [0, 0, 0.25]
    const bodies = buildEllipsoidPanels({ length: 0.6, width: 0.3, height: 0.3, axialSegments: 5, radialSegments: 10 })
    const result = solveCoupled({
      surfaces: [surface], bodies, freestream: [-15, 0, 0], angleOfAttackDeg: 4,
    })
    expect(result.maxNormalResidual).toBeLessThan(1e-8)
    expect(result.wingPanels).toHaveLength(16)
    expect(result.bodyPanels.length).toBeGreaterThan(0)
    expect(result.filaments).toHaveLength(16)
    expect(result.wingPanels.every((panel) => Number.isFinite(panel.sectionCl))).toBe(true)
    expect(result.bodyPanels.every((panel) => Number.isFinite(panel.cp))).toBe(true)
    expect(magnitude(coupledInducedVelocity([0, 0, 0.25], result))).toBeGreaterThan(0)
    expect(magnitude(result.force)).toBeGreaterThan(0)
  })

  it('机身会改变翼面局部入流，而不是只增加一个后处理力', () => {
    const surface = rectangularWing(1, 0.1, 8, 2)
    surface.position = [0, 0, 0.25]
    const bodies = buildEllipsoidPanels({ length: 0.6, width: 0.3, height: 0.3, axialSegments: 5, radialSegments: 10 })
    const wingOnly = solveCoupled({ surfaces: [surface], bodies: [], freestream: [-15, 0, 0], angleOfAttackDeg: 4 })
    const withBody = solveCoupled({ surfaces: [surface], bodies, freestream: [-15, 0, 0], angleOfAttackDeg: 4 })
    expect(withBody.wingPanels.some((panel, i) => Math.abs(panel.gamma - wingOnly.wingPanels[i].gamma) > 1e-6)).toBe(true)
  })
})
