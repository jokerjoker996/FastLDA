/**
 * 模板 → 截面物化用例（07 §3.4 / §5.2 硬约束 1：必须是确定性纯函数）。
 */

import { describe, expect, it } from 'vitest'
import {
  chordAtStation,
  dihedralElevations,
  leadingEdgeOffsetAt,
  materializeSections,
  stationFractions,
  sweepLocationOf,
  templateDerived,
  tipChordOf,
} from '../../src/wing/materialize'
import { WingError } from '../../src/wing/errors'
import type { WingTemplateParams } from '../../src/wing/types'

const DEG = Math.PI / 180

function template(overrides: Partial<WingTemplateParams> = {}): WingTemplateParams {
  return {
    wingMode: 'template',
    span: 3000,
    rootChord: 800,
    tipChord: 800,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    airfoilId: 'afoil_test',
    sweepLocation: 0.25,
    ...overrides,
  }
}

describe('模板物化', () => {
  it('矩形翼：2 截面、等弦、无偏移', () => {
    const sections = materializeSections(template())
    expect(sections).toHaveLength(2)
    expect(sections[0].stationSpan).toBe(0)
    expect(sections[1].stationSpan).toBe(3000)
    expect(sections[0].chord).toBeCloseTo(800, 9)
    expect(sections[1].chord).toBeCloseTo(800, 9)
    expect(sections[1].leOffset[0]).toBeCloseTo(0, 9)
    expect(sections[1].leOffset[2]).toBeCloseTo(0, 9)
  })

  it('后掠 25° 以 1/4 弦线定义：梢部前缘后退 span·tanΛ', () => {
    const sections = materializeSections(template({ sweepDeg: 25 }))
    const expected = -3000 * Math.tan(25 * DEG)
    expect(sections[1].leOffset[0]).toBeCloseTo(expected, 6)
    // 1/4 弦线本身也后退同样的量（等弦时）
    const rootQc = sections[0].leOffset[0] - 0.25 * sections[0].chord
    const tipQc = sections[1].leOffset[0] - 0.25 * sections[1].chord
    expect(rootQc - tipQc).toBeCloseTo(3000 * Math.tan(25 * DEG), 6)
  })

  it('收梢翼：后掠参考位置改变时前缘偏移随之改变', () => {
    const quarter = materializeSections(template({ sweepDeg: 20, tipChord: 400, sweepLocation: 0.25 }))
    const leading = materializeSections(template({ sweepDeg: 20, tipChord: 400, sweepLocation: 0 }))
    // 1/4 弦参考：x_le = 0.25(c−c0) − s·tanΛ；前缘参考：x_le = −s·tanΛ
    expect(quarter[1].leOffset[0]).toBeCloseTo(0.25 * (400 - 800) - 3000 * Math.tan(20 * DEG), 6)
    expect(leading[1].leOffset[0]).toBeCloseTo(-3000 * Math.tan(20 * DEG), 6)
  })

  it('上反 5°：逐段累计，梢部 z = span·tan5°', () => {
    const sections = materializeSections(template({ dihedralDeg: 5 }))
    expect(sections[0].leOffset[2]).toBeCloseTo(0, 9)
    expect(sections[1].leOffset[2]).toBeCloseTo(3000 * Math.tan(5 * DEG), 6)
    const elevations = dihedralElevations(template({ dihedralDeg: 5 }), [0, 1500, 3000])
    expect(elevations[1]).toBeCloseTo(1500 * Math.tan(5 * DEG), 6)
    expect(elevations[2]).toBeCloseTo(3000 * Math.tan(5 * DEG), 6)
  })

  it('扭转：根部 0 → 梢部 twistDeg 线性分布', () => {
    const sections = materializeSections(template({ twistDeg: -2 }), { sectionCount: 3 })
    expect(sections[0].twistDeg).toBeCloseTo(0, 9)
    expect(sections[1].twistDeg).toBeCloseTo(-1, 9)
    expect(sections[2].twistDeg).toBeCloseTo(-2, 9)
  })

  it('线性站位与余弦站位都以 0 和 span 收尾', () => {
    expect(stationFractions(4, 'linear')).toEqual([0, 1 / 3, 2 / 3, 1])
    const cosine = stationFractions(4, 'cosine')
    expect(cosine[0]).toBe(0)
    expect(cosine[3]).toBe(1)
    expect(cosine[1]).toBeLessThan(1 / 3)
  })

  it('截面数 5 时等间距站位', () => {
    const sections = materializeSections(template(), { sectionCount: 5 })
    expect(sections.map((section) => section.stationSpan)).toEqual([0, 750, 1500, 2250, 3000])
  })

  it('确定性：同一模板两次物化逐字段一致（redo 可复现）', () => {
    const options = { sectionCount: 4, distribution: 'cosine' as const }
    const first = materializeSections(template({ sweepDeg: 12, dihedralDeg: 3, twistDeg: -1.5 }), options)
    const second = materializeSections(template({ sweepDeg: 12, dihedralDeg: 3, twistDeg: -1.5 }), options)
    expect(second).toEqual(first)
  })

  it('sid 确定性且互不相同', () => {
    const sections = materializeSections(template(), { sectionCount: 3 })
    expect(new Set(sections.map((section) => section.sid)).size).toBe(3)
    expect(sections[0].sid.startsWith('wsec_')).toBe(true)
  })

  it('非法 span/rootChord/截面数抛 WingError', () => {
    expect(() => materializeSections(template({ span: 0 }))).toThrow(WingError)
    expect(() => materializeSections(template({ rootChord: -1 }))).toThrow(WingError)
    expect(() => materializeSections(template(), { sectionCount: 1 })).toThrow(WingError)
    expect(() => materializeSections(template(), { sectionCount: 13 })).toThrow(WingError)
    try {
      materializeSections(template({ span: 0 }))
    } catch (error) {
      expect((error as WingError).code).toBe('E_INVALID_PARAM')
    }
  })
})

describe('派生量与辅助函数', () => {
  it('tipChord 优先于 taper；taper 作为回退', () => {
    expect(tipChordOf({ ...template(), tipChord: 480 })).toBe(480)
    expect(tipChordOf({ ...template(), tipChord: 0, taper: 0.5 })).toBeCloseTo(400, 9)
  })

  it('sweepLocation 缺省 0.25、越界被夹紧', () => {
    const withoutLocation: Pick<WingTemplateParams, 'sweepLocation'> = {}
    expect(sweepLocationOf(withoutLocation)).toBeCloseTo(0.25, 12)
    expect(sweepLocationOf({ sweepLocation: -1 })).toBe(0)
    expect(sweepLocationOf({ sweepLocation: 2 })).toBe(1)
  })

  it('弦长线性插值', () => {
    expect(chordAtStation(template({ tipChord: 400 }), 1500)).toBeCloseTo(600, 9)
    expect(chordAtStation(template({ tipChord: 400 }), 0)).toBeCloseTo(800, 9)
    expect(leadingEdgeOffsetAt(template(), 1500)[0]).toBeCloseTo(0, 9)
  })

  it('派生量：taper 不落盘、1/4 弦后掠等于输入值', () => {
    const derived = templateDerived(template({ sweepDeg: 25, tipChord: 400 }))
    expect(derived.taperRatio).toBeCloseTo(0.5, 9)
    expect(derived.sweepAtQuarterChordDeg).toBeCloseTo(25, 6)
    expect(derived.tipTwistDeg).toBe(0)
  })
})
