import { describe, expect, it } from 'vitest'
import { buildEllipsoidPanels, buildCylinderPanels } from '../src/body-geometry'
import { makeSourceTriangle, solveSourcePanels, sourcePanelVelocity } from '../src/source'
import { magnitude } from '../src/math'

describe('闭合源面元', () => {
  it('圆球压力分布接近解析解且势流合力接近零', () => {
    const geometry = buildEllipsoidPanels({ length: 2, width: 2, height: 2, axialSegments: 10, radialSegments: 20 })
    const result = solveSourcePanels({ panels: geometry, freestream: [-1, 0, 0] })
    let meanError = 0
    let maxError = 0
    for (const panel of result.panels) {
      const center = panel.centroid.map((value) => value / magnitude(panel.centroid))
      const exact = -1.25 + 2.25 * center[0] ** 2
      const error = Math.abs(panel.cp - exact)
      meanError += error
      maxError = Math.max(maxError, error)
    }
    meanError /= result.panels.length
    expect(result.maxNormalResidual).toBeLessThan(1e-8)
    expect(meanError).toBeLessThan(0.08)
    expect(maxError).toBeLessThan(0.35)
    expect(magnitude(result.force)).toBeLessThan(0.02)
    expect(Math.min(...result.panels.map((panel) => panel.cp))).toBeGreaterThan(-1.45)
    expect(Math.max(...result.panels.map((panel) => panel.cp))).toBeLessThan(1.1)
  })

  it('加密圆球网格后平均 Cp 误差不增大', () => {
    const solve = (axialSegments: number, radialSegments: number) => {
      const geometry = buildEllipsoidPanels({ length: 2, width: 2, height: 2, axialSegments, radialSegments })
      const result = solveSourcePanels({ panels: geometry, freestream: [-1, 0, 0] })
      return result.panels.reduce((sum, panel) => {
        const center = panel.centroid.map((value) => value / magnitude(panel.centroid))
        return sum + Math.abs(panel.cp - (-1.25 + 2.25 * center[0] ** 2))
      }, 0) / result.panels.length
    }
    const coarse = solve(6, 12)
    const fine = solve(10, 20)
    expect(fine).toBeLessThanOrEqual(coarse * 1.05)
  })

  it('圆柱机臂面元闭合且轴向流动合力接近零', () => {
    const panels = buildCylinderPanels({ start: [0, 0, 0], end: [1, 0, 0], radiusStart: 0.05, axialSegments: 5, radialSegments: 16 })
    expect(panels.every((panel) => panel.area > 0)).toBe(true)
    const result = solveSourcePanels({ panels, freestream: [-1, 0, 0] })
    expect(result.maxNormalResidual).toBeLessThan(1e-8)
    expect(magnitude(result.force)).toBeLessThan(0.02)
  })

  it('近场细分的子三角形退化时停止细分并保留有限速度', () => {
    const panel = makeSourceTriangle([0, 0, 0], [0.001, 0, 0], [0, 1e-10, 0])
    expect(panel.area).toBeGreaterThan(1e-14)
    const velocity = sourcePanelVelocity([1e-4, 1e-11, 1e-6], panel)
    expect(velocity.every(Number.isFinite)).toBe(true)
  })
})
