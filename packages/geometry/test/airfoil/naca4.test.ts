/**
 * NACA 4 位翼型生成器的黄金用例（07 §2.3 / §6.3）。
 * 只断言几何量，不断言任何气动含义。
 */

import { describe, expect, it } from 'vitest'
import {
  NACA4_DEFAULT_POINT_COUNT,
  generateNaca4,
  naca4HalfThickness,
  parseNaca4Code,
  tryParseNaca4Code,
} from '../../src/airfoil/naca4'
import { AirfoilError } from '../../src/airfoil/errors'

describe('NACA 4 位翼型生成器', () => {
  it('0012 的最大相对厚度为 0.12（±0.5% 弦长）', () => {
    const geometry = generateNaca4('0012', { pointCount: 201 })
    expect(geometry.metrics.thicknessRatio).toBeCloseTo(0.12, 3)
  })

  it('0012 对称：上下表面同 x 处 y 互为相反数', () => {
    const geometry = generateNaca4('0012')
    expect(geometry.upper.length).toBe(geometry.lower.length)
    for (let index = 0; index < geometry.upper.length; index += 1) {
      expect(geometry.upper[index][0]).toBeCloseTo(geometry.lower[index][0], 9)
      expect(geometry.upper[index][1]).toBeCloseTo(-geometry.lower[index][1], 9)
    }
  })

  it('2412 的最大弯度约为 0.02（±0.001）', () => {
    const geometry = generateNaca4('2412', { pointCount: 201 })
    expect(geometry.metrics.camberRatio).toBeCloseTo(0.02, 3)
    expect(geometry.metrics.thicknessRatio).toBeCloseTo(0.12, 3)
  })

  it('后缘闭合（末项系数取 −0.1036 的变体）', () => {
    expect(naca4HalfThickness(1, 0.12)).toBeCloseTo(0, 10)
    const geometry = generateNaca4('2412')
    const upperTe = geometry.upper[geometry.upper.length - 1]
    const lowerTe = geometry.lower[geometry.lower.length - 1]
    expect(upperTe[1]).toBeCloseTo(lowerTe[1], 10)
    expect(geometry.metrics.teGapRatio).toBeCloseTo(0, 10)
  })

  it('默认每面 101 点，前缘 x=0、后缘 x=1', () => {
    const geometry = generateNaca4('0012')
    expect(geometry.upper.length).toBe(NACA4_DEFAULT_POINT_COUNT)
    expect(geometry.lower.length).toBe(NACA4_DEFAULT_POINT_COUNT)
    expect(geometry.upper[0][0]).toBe(0)
    expect(geometry.lower[0][0]).toBe(0)
    expect(geometry.upper[geometry.upper.length - 1][0]).toBe(1)
    expect(geometry.lower[geometry.lower.length - 1][0]).toBe(1)
  })

  it('确定性：同一代号两次生成逐点一致（redo 可复现）', () => {
    const first = generateNaca4('4412')
    const second = generateNaca4('4412')
    expect(second.upper).toEqual(first.upper)
    expect(second.lower).toEqual(first.lower)
  })

  it('代号解析：2412 → m=0.02、p=0.4、t=0.12', () => {
    const params = parseNaca4Code('NACA 2412')
    expect(params.m).toBeCloseTo(0.02, 10)
    expect(params.p).toBeCloseTo(0.4, 10)
    expect(params.t).toBeCloseTo(0.12, 10)
  })

  it('非法代号抛 AirfoilError（5 位/6 系首版不支持）', () => {
    expect(() => parseNaca4Code('23012')).toThrow(AirfoilError)
    expect(() => parseNaca4Code('12')).toThrow(AirfoilError)
    try {
      parseNaca4Code('23012')
    } catch (error) {
      expect((error as AirfoilError).code).toBe('E_AIRFOIL_FORMAT')
    }
  })

  it('tryParseNaca4Code 不抛异常，返回结构化错误', () => {
    const bad = tryParseNaca4Code('xx')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.code).toBe('E_AIRFOIL_FORMAT')
    const good = tryParseNaca4Code('0012')
    expect(good.ok).toBe(true)
    if (good.ok) expect(good.params.code).toBe('0012')
  })
})
