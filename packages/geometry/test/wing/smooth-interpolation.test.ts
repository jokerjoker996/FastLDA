import { describe, expect, it } from 'vitest'
import { buildWingSurface, generateNaca4 } from '../../src/index'

describe('多截面翼型光滑插值', () => {
  const params = {
    wingMode: 'sections',
    incidenceDeg: 0,
    sections: [
      { sid: 'root', stationSpan: 0, chord: 300, leOffset: [0, 0, 0], twistDeg: 0, dihedralDeg: 0, airfoilId: 'a', thicknessScale: 1 },
      { sid: 'tip', stationSpan: 1000, chord: 180, leOffset: [-80, 0, 20], twistDeg: 4, dihedralDeg: 2, airfoilId: 'b', thicknessScale: 1 },
    ],
  } as never
  const airfoils = { a: generateNaca4('0012'), b: generateNaca4('4412') }

  it('在定义截面之间生成额外过渡环并保持定义截面数量', () => {
    const linear = buildWingSurface({ params, airfoils, style: { chordwisePoints: 11, spanwiseSubdivisions: 1 } })
    const dense = buildWingSurface({ params, airfoils, style: { chordwisePoints: 11, spanwiseSubdivisions: 4, smoothInterpolation: false } })
    const smooth = buildWingSurface({ params, airfoils, style: { chordwisePoints: 11, spanwiseSubdivisions: 4, smoothInterpolation: true } })
    expect(dense.sectionCount).toBe(2)
    expect(smooth.sectionCount).toBe(2)
    expect(dense.positions.length).toBeGreaterThan(linear.positions.length * 2)
    expect(dense.positions.length).toBe((dense.ringSize * 5 + 2) * 3)
    expect(smooth.positions.length).toBe(dense.positions.length)
    expect(smooth.positions).not.toEqual(dense.positions)
    expect(smooth.positions.every(Number.isFinite)).toBe(true)
    expect(smooth.indices.every(index => Number.isInteger(index) && index >= 0)).toBe(true)
  })
})
