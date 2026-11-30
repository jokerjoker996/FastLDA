import { describe, expect, it } from 'vitest'
import { buildEllipsoidPanels } from '../src/body-geometry'
import { rectangularWingVortexGrid, solveVortexRing, solveVortexRingCoupled, vortexRingInducedVelocity } from '../src/vortex-ring'

function freestream(angleDeg: number, speed = 15): [number, number, number] {
  const alpha = angleDeg * Math.PI / 180
  return [-speed * Math.cos(alpha), 0, speed * Math.sin(alpha)]
}

describe('开放薄面涡环与尾缘尾迹', () => {
  it('矩形翼满足无穿透残差并产生正向升力', () => {
    const grid = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 8, chordwisePanels: 2 })
    const result = solveVortexRing({ panels: grid.panels, sheddings: grid.sheddings, freestream: freestream(5) })
    expect(result.panels).toHaveLength(32)
    expect(grid.sheddings).toHaveLength(8)
    expect(result.maxNormalResidual).toBeLessThan(1e-8)
    expect(result.panels.every((panel) => Number.isFinite(panel.gamma))).toBe(true)
    expect(result.force[2]).toBeGreaterThan(0)
    expect(result.cl).toBeGreaterThan(0)
    expect(result.cl).toBeLessThan(2)
    expect(vortexRingInducedVelocity([-0.3, 0, 0], result)[2]).toBeLessThan(0)
  })

  it('小攻角范围内升力随攻角增加', () => {
    const grid = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 8, chordwisePanels: 2 })
    const low = solveVortexRing({ panels: grid.panels, sheddings: grid.sheddings, freestream: freestream(2) })
    const high = solveVortexRing({ panels: grid.panels, sheddings: grid.sheddings, freestream: freestream(6) })
    expect(high.cl).toBeGreaterThan(low.cl)
    expect(high.maxNormalResidual).toBeLessThan(1e-8)
    expect(low.maxNormalResidual).toBeLessThan(1e-8)
  })

  it('网格加密后 CL 变化保持在有限范围内', () => {
    const coarse = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 4, chordwisePanels: 1 })
    const fine = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 16, chordwisePanels: 4 })
    const coarseResult = solveVortexRing({ panels: coarse.panels, sheddings: coarse.sheddings, freestream: freestream(5) })
    const fineResult = solveVortexRing({ panels: fine.panels, sheddings: fine.sheddings, freestream: freestream(5) })
    expect(Math.abs(fineResult.cl - coarseResult.cl) / coarseResult.cl).toBeLessThan(0.1)
    expect(fineResult.maxNormalResidual).toBeLessThan(1e-8)
  })

  it('翼身涡环与源面元在同一残差方程中联立', () => {
    const grid = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 4, chordwisePanels: 1 })
    const bodies = buildEllipsoidPanels({ length: 0.6, width: 0.2, height: 0.2, axialSegments: 3, radialSegments: 8 })
    const result = solveVortexRingCoupled({
      panels: grid.panels, sheddings: grid.sheddings, bodies, freestream: freestream(5),
    })
    expect(result.bodyPanels.length).toBeGreaterThan(0)
    expect(result.bodyPanels.every((panel) => Number.isFinite(panel.cp))).toBe(true)
    expect(result.maxNormalResidual).toBeLessThan(1e-8)
    expect(Number.isFinite(result.cl)).toBe(true)
  })

  it('外部滑流进入环量右端项并改变解', () => {
    const grid = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 4, chordwisePanels: 1 })
    const baseline = solveVortexRing({ panels: grid.panels, sheddings: grid.sheddings, freestream: freestream(2) })
    const withWake = solveVortexRingCoupled({
      panels: grid.panels, sheddings: grid.sheddings, freestream: freestream(2),
      externalVelocity: () => [0, 0, 2],
    })
    expect(withWake.maxNormalResidual).toBeLessThan(1e-8)
    expect(Math.abs(withWake.cl - baseline.cl)).toBeGreaterThan(1e-6)
  })

  it('缺少尾缘时仍返回明确适用范围警告', () => {
    const grid = rectangularWingVortexGrid({ span: 1, chord: 0.2, spanwisePanels: 2, chordwisePanels: 1 })
    const result = solveVortexRing({ panels: grid.panels, freestream: freestream(0) })
    expect(result.maxNormalResidual).toBeLessThan(1e-8)
    expect(result.warnings.some((warning) => warning.includes('Cp'))).toBe(true)
  })
})
