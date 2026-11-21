/**
 * 翼面校用例（01 I10/I11/I12/I13 + 07 §5.3）。
 */

import { describe, expect, it } from 'vitest'
import { hasWingErrors, validateWingParams } from '../../src/wing/validate'
import type { WingSection, WingSectionsParams, WingTemplateParams } from '../../src/wing/types'

const AIRFOILS = {
  afoil_test: {
    license: { name: 'public-formula' },
    source: 'naca4',
    upperPts: Array.from({ length: 101 }, () => [0, 0] as [number, number]),
    lowerPts: Array.from({ length: 101 }, () => [0, 0] as [number, number]),
  },
}

function template(overrides: Partial<WingTemplateParams> = {}): WingTemplateParams {
  return {
    wingMode: 'template',
    span: 3000,
    rootChord: 800,
    tipChord: 480,
    sweepDeg: 0,
    dihedralDeg: 4,
    twistDeg: -2,
    incidenceDeg: 1.5,
    airfoilId: 'afoil_test',
    sweepLocation: 0.25,
    ...overrides,
  }
}

function sectionsParams(sections: WingSection[]): WingSectionsParams {
  return { wingMode: 'sections', airfoilId: 'afoil_test', incidenceDeg: 0, sections }
}

const TWO_SECTIONS: WingSection[] = [
  { sid: 'wsec_a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0, dihedralDeg: 0 },
  {
    sid: 'wsec_b',
    stationSpan: 3000,
    chord: 480,
    leOffset: [0.25 * (480 - 800), 0, 3000 * Math.tan((4 * Math.PI) / 180)],
    twistDeg: -2,
    dihedralDeg: 4,
  },
]

describe('模板参数校验', () => {
  it('合法模板无阻断错误', () => {
    const issues = validateWingParams(template(), { airfoils: AIRFOILS })
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('模板模式带 sections → E_WING_MODE', () => {
    const params = { ...template(), sections: [] } as unknown as WingTemplateParams
    const issues = validateWingParams(params)
    expect(issues.some((issue) => issue.code === 'E_WING_MODE' && issue.severity === 'error')).toBe(true)
  })

  it('span/rootChord 非正 → E_INVALID_PARAM', () => {
    expect(validateWingParams(template({ span: 0 })).some((issue) => issue.code === 'E_INVALID_PARAM')).toBe(true)
    expect(
      validateWingParams(template({ rootChord: 0 })).some((issue) => issue.code === 'E_INVALID_PARAM'),
    ).toBe(true)
  })

  it('span 超出常见范围 → 告警（不阻断）', () => {
    const issues = validateWingParams(template({ span: 50 }))
    expect(issues.some((issue) => issue.severity === 'warning' && issue.param === 'span')).toBe(true)
    expect(hasWingErrors(issues)).toBe(false)
  })

  it('安装角超出 ±10° → 错误（属 params、由生成器施加）', () => {
    expect(
      validateWingParams(template({ incidenceDeg: 15 })).some(
        (issue) => issue.code === 'E_INVALID_PARAM' && issue.param === 'incidenceDeg',
      ),
    ).toBe(true)
    expect(
      validateWingParams(template({ incidenceDeg: 8 })).some((issue) => issue.severity === 'error'),
    ).toBe(false)
  })

  it('后掠超出 ±60° → 错误', () => {
    expect(
      validateWingParams(template({ sweepDeg: 75 })).some(
        (issue) => issue.code === 'E_INVALID_PARAM' && issue.param === 'sweepDeg',
      ),
    ).toBe(true)
  })

  it('梯形比非法 → 错误', () => {
    expect(
      validateWingParams(template({ taper: 1.5 })).some(
        (issue) => issue.code === 'E_INVALID_PARAM' && issue.param === 'taper',
      ),
    ).toBe(true)
  })

  it('累计上反超出观察范围 → 告警（海鸥翼不应被拒绝）', () => {
    const issues = validateWingParams(template({ dihedralDeg: 85 }))
    expect(issues.some((issue) => issue.code === 'W_WING_DIHEDRAL_CUMULATIVE')).toBe(true)
    expect(hasWingErrors(issues)).toBe(false)
  })
})

describe('截面参数校验', () => {
  it('合法截面无阻断错误', () => {
    const issues = validateWingParams(sectionsParams(TWO_SECTIONS), { airfoils: AIRFOILS })
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('站位非严格递增 → E_SECTION_ORDER（对文档顺序判定，不被排序掩盖）', () => {
    const issues = validateWingParams(
      sectionsParams([
        { sid: 'late', stationSpan: 3000, chord: 480, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'root', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
      ]),
    )
    expect(issues.some((issue) => issue.code === 'E_SECTION_ORDER' && issue.severity === 'error')).toBe(true)
  })

  it('截面数超上限 → 错误（I11）', () => {
    const many: WingSection[] = Array.from({ length: 13 }, (_value, index) => ({
      sid: `wsec_${index}`,
      stationSpan: index * 250,
      chord: 800,
      leOffset: [0, 0, 0],
      twistDeg: 0,
    }))
    const issues = validateWingParams(sectionsParams(many))
    expect(issues.some((issue) => issue.code === 'W_WING_SECTION_COUNT' && issue.severity === 'error')).toBe(true)
  })

  it('扭转超数据层 ±45° → 错误；20–45° 之间只告警', () => {
    const tooMuch = validateWingParams(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 3000, chord: 480, leOffset: [0, 0, 0], twistDeg: 50 },
      ]),
    )
    expect(tooMuch.some((issue) => issue.code === 'E_INVALID_PARAM' && issue.param === 'twistDeg')).toBe(true)

    const warn = validateWingParams(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 3000, chord: 480, leOffset: [0, 0, 0], twistDeg: 25 },
      ]),
    )
    expect(warn.some((issue) => issue.code === 'W_WING_TWIST_RANGE')).toBe(true)
    expect(hasWingErrors(warn)).toBe(false)
  })

  it('相邻弦长比过大 → 告警', () => {
    const issues = validateWingParams(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 3000, chord: 30, leOffset: [0, 0, 0], twistDeg: 0 },
      ]),
    )
    expect(issues.some((issue) => issue.code === 'W_WING_CHORD_RATIO')).toBe(true)
    expect(hasWingErrors(issues)).toBe(false)
  })

  it('相邻截面夹角过大 → 告警', () => {
    const issues = validateWingParams(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0, dihedralDeg: 0 },
        { sid: 'b', stationSpan: 300, chord: 800, leOffset: [0, 0, 600], twistDeg: 0 },
      ]),
    )
    expect(issues.some((issue) => issue.code === 'W_WING_ADJACENT_ANGLE')).toBe(true)
  })

  it('leOffset[1] 非零 → 展向残差告警', () => {
    const issues = validateWingParams(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 3000, chord: 480, leOffset: [0, 100, 0], twistDeg: 0 },
      ]),
    )
    expect(issues.some((issue) => issue.code === 'W_SECTION_LEOFFSET_SPAN')).toBe(true)
  })

  it('厚度缩放越界 → 告警', () => {
    const issues = validateWingParams(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 3000, chord: 480, leOffset: [0, 0, 0], twistDeg: 0, thicknessScale: 2.5 },
      ]),
    )
    expect(issues.some((issue) => issue.code === 'W_WING_THICKNESS_SCALE')).toBe(true)
  })

  it('截面模式带模板标量 → E_WING_MODE', () => {
    const params = { ...sectionsParams(TWO_SECTIONS), span: 3000 } as unknown as WingSectionsParams
    expect(validateWingParams(params).some((issue) => issue.code === 'E_WING_MODE')).toBe(true)
  })
})

describe('翼型引用校验（I12）', () => {
  it('缺少 airfoilId → E_AIRFOIL_MISSING', () => {
    expect(validateWingParams(template({ airfoilId: '' })).some((issue) => issue.code === 'E_AIRFOIL_MISSING')).toBe(
      true,
    )
  })

  it('引用不存在 → E_AIRFOIL_MISSING', () => {
    const issues = validateWingParams(template({ airfoilId: 'missing' }), { airfoils: AIRFOILS })
    expect(issues.some((issue) => issue.code === 'E_AIRFOIL_MISSING')).toBe(true)
  })

  it('翼型缺许可 → E_AIRFOIL_LICENSE', () => {
    const issues = validateWingParams(template(), {
      airfoils: { afoil_test: { license: { name: '' }, source: 'selig', upperPts: [], lowerPts: [] } },
    })
    expect(issues.some((issue) => issue.code === 'E_AIRFOIL_LICENSE')).toBe(true)
  })

  it('翼型点数偏少 → 告警', () => {
    const issues = validateWingParams(template(), {
      airfoils: {
        afoil_test: {
          license: { name: 'public-formula' },
          source: 'naca4',
          upperPts: Array.from({ length: 5 }, () => [0, 0] as [number, number]),
          lowerPts: Array.from({ length: 5 }, () => [0, 0] as [number, number]),
        },
      },
    })
    expect(issues.some((issue) => issue.code === 'W_WING_AIRFOIL_POINTS')).toBe(true)
  })
})
