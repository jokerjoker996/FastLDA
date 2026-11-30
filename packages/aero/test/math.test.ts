import { describe, expect, it } from 'vitest'
import { solveDense, vortexSegmentVelocity } from '../src/math'

describe('气动数值基础', () => {
  it('带主元的高斯消元求解已知线性系统', () => {
    const x = solveDense([[0, 2, 1], [1, -2, -3], [2, 3, 1]], [3, -3, 8])
    expect(x[0]).toBeCloseTo(2)
    expect(x[1]).toBeCloseTo(1)
    expect(x[2]).toBeCloseTo(1)
  })

  it('拒绝奇异矩阵', () => {
    expect(() => solveDense([[1, 2], [2, 4]], [1, 2])).toThrow('E_AERO_SINGULAR_MATRIX')
  })

  it('有限涡线段的方向和幅值符合 Biot–Savart 解析式', () => {
    const velocity = vortexSegmentVelocity([0, 0, 1], [0, -1, 0], [0, 1, 0])
    expect(velocity[0]).toBeCloseTo(Math.SQRT2 / (4 * Math.PI), 12)
    expect(velocity[1]).toBeCloseTo(0, 12)
    expect(velocity[2]).toBeCloseTo(0, 12)
  })
})
