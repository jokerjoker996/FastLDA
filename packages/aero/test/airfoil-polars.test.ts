import { describe, expect, it } from 'vitest'
import {
  bemPolarFromData, lookupAlphaPolar, lookupPanelPolar, lookupSectionPolar,
  type AirfoilPolarData,
} from '../src/airfoil-polars'

function data(id = 'test'): AirfoilPolarData {
  return {
    airfoilId: id, source: 'synthetic-interpolation-test',
    series: [1e5, 1e6].flatMap(reynolds => [0, 0.3].map(mach => ({
      reynolds, mach,
      points: [
        { alphaDeg: 0, cl: 0, cd: 0.01, cm: 0 },
        { alphaDeg: 10, cl: 1, cd: 0.02, cm: -0.05 },
        { alphaDeg: 15, cl: 1.2, cd: 0.04, cm: -0.08 },
        { alphaDeg: 20, cl: 0.9, cd: 0.12, cm: -0.12 },
      ],
    }))),
  }
}

describe('翼型极曲线有效范围与插值', () => {
  it('按攻角、log(Re) 和马赫数插值，并正确混合四个角点', () => {
    const result = lookupAlphaPolar(data(), 5 * Math.PI / 180, Math.sqrt(1e5 * 1e6), 0.15)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.sample.cl).toBeCloseTo(0.5, 12)
    expect(result.sample.cd).toBeCloseTo(0.015, 12)
    expect(result.sample.cm).toBeCloseTo(-0.025, 12)
    expect(result.sample.clMax).toBeCloseTo(1.2, 12)
  })

  it('VLM 截面 Cl 可反查阻力，超出有效升力范围时报告失速', () => {
    const valid = lookupSectionPolar(data(), 0.5, 2e5, 0.1)
    expect(valid.ok).toBe(true)
    if (valid.ok) expect(valid.sample.cd).toBeCloseTo(0.015, 12)
    const stalled = lookupSectionPolar(data(), 1.3, 2e5, 0.1)
    expect(stalled).toMatchObject({ ok: false, reason: 'outside-cl' })
  })

  it('缺少攻角、雷诺数或马赫数数据时禁止外推和回退默认极曲线', () => {
    expect(lookupAlphaPolar(data(), 21 * Math.PI / 180, 2e5, 0.1).ok).toBe(false)
    expect(lookupAlphaPolar(data(), 0.1, 2e4, 0.1).ok).toBe(false)
    expect(lookupAlphaPolar(data(), 0.1, 2e5, 0.6).ok).toBe(false)
    expect(() => bemPolarFromData(data())(0.1, 2e5, 0.6)).toThrow('E_AERO_POLAR_NO_DATA')
  })

  it('不同翼型之间按截面混合比例插值', () => {
    const second = data('second')
    for (const series of second.series) for (const point of series.points) point.cd *= 3
    const result = lookupPanelPolar({ test: data(), second }, {
      airfoilId: 'test', airfoilIdB: 'second', airfoilBlend: 0.25,
    }, 0.5, 2e5, 0.1)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.sample.cd).toBeCloseTo(0.0225, 12)
  })
})
