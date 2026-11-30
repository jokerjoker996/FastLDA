import { describe, expect, it } from 'vitest'
import { solveVlm, type VlmSurface } from '../src/vlm'

export function rectangularWing(span = 1, chord = 0.1, spanwisePanels = 12, chordwisePanels = 4): VlmSurface {
  return {
    stations: [
      { leadingEdge: [0, -span / 2, 0], chord, twistDeg: 0 },
      { leadingEdge: [0, span / 2, 0], chord, twistDeg: 0 },
    ],
    spanwisePanels,
    chordwisePanels,
  }
}

describe('自研 VLM', () => {
  it('零攻角对称矩形翼无升力，正攻角升力斜率符合有限翼理论量级', () => {
    const surface = rectangularWing()
    const zero = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0] })
    const result = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 5 })
    expect(zero.lift).toBeCloseTo(0, 10)
    expect(result.referenceArea).toBeCloseTo(0.1, 12)
    expect(result.cl).toBeGreaterThan(0.3)
    const alpha = 5 * Math.PI / 180
    const theoreticalSlope = 2 * Math.PI / (1 + 2 / 10)
    expect(result.cl / alpha / theoreticalSlope).toBeGreaterThan(0.8)
    expect(result.cl / alpha / theoreticalSlope).toBeLessThan(1.2)
  })

  it('左右面元环量对称', () => {
    const surface = rectangularWing(1, 0.1, 8, 2)
    const result = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 4 })
    for (let span = 0; span < 8; span += 1) {
      for (let chord = 0; chord < 2; chord += 1) {
        const a = result.panels[span * 2 + chord].gamma
        const b = result.panels[(7 - span) * 2 + chord].gamma
        expect(a).toBeCloseTo(b, 10)
      }
    }
  })

  it('加密网格后总升力保持收敛趋势', () => {
    const coarse = solveVlm({ surfaces: [rectangularWing(1, 0.1, 8, 2)], freestream: [-15, 0, 0], angleOfAttackDeg: 5 })
    const fine = solveVlm({ surfaces: [rectangularWing(1, 0.1, 16, 4)], freestream: [-15, 0, 0], angleOfAttackDeg: 5 })
    expect(Math.abs(fine.cl - coarse.cl) / Math.abs(fine.cl)).toBeLessThan(0.12)
  })
})


describe('旋转翼面坐标一致性', () => {
  it('绕 X 旋转 90° 的垂尾使用世界系法线，不再产生奇异矩阵', () => {
    const surface: VlmSurface = {
      stations: [
        { leadingEdge: [0, 0, 0], chord: 0.2, twistDeg: 0 },
        { leadingEdge: [-0.05, 0.25, 0], chord: 0.12, twistDeg: 0 },
      ],
      spanwisePanels: 4,
      chordwisePanels: 2,
      rotationDeg: [90, 0, 0],
    }
    const result = solveVlm({ surfaces: [surface], freestream: [-15, 0, 0], angleOfAttackDeg: 2 })
    expect(result.panels).toHaveLength(8)
    expect(result.referenceArea).toBeCloseTo(0.04, 12)
    expect(result.cl).toBeCloseTo(0, 10)
    expect(result.panels.every((panel) => Number.isFinite(panel.gamma))).toBe(true)
  })
})
