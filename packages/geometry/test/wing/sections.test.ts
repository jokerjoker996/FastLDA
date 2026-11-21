/**
 * 截面解析与截面操作用例（01 不变量 I10/I11/I13 + 命令 16–19 的语义）。
 */

import { describe, expect, it } from 'vitest'
import {
  assertModeExclusive,
  findSectionBySid,
  insertSection,
  nextSectionSid,
  removeSection,
  resolveWingSections,
  toSectionsMode,
  toTemplateMode,
  updateSection,
} from '../../src/wing/sections'
import { WingError } from '../../src/wing/errors'
import type { WingSection, WingSectionsParams, WingTemplateParams } from '../../src/wing/types'

const DEG = Math.PI / 180

function template(overrides: Partial<WingTemplateParams> = {}): WingTemplateParams {
  return {
    wingMode: 'template',
    span: 3000,
    rootChord: 800,
    tipChord: 480,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 1,
    airfoilId: 'afoil_test',
    sweepLocation: 0.25,
    ...overrides,
  }
}

function sectionsParams(sections: WingSection[]): WingSectionsParams {
  return {
    wingMode: 'sections',
    airfoilId: 'afoil_test',
    incidenceDeg: 0,
    sections,
  }
}

/** 无后掠收梢翼的两个截面（1/4 弦线共线）。 */
const UNSWEPT_TAPER: WingSection[] = [
  {
    sid: 'wsec_a',
    stationSpan: 0,
    chord: 800,
    leOffset: [0, 0, 0],
    twistDeg: 0,
    dihedralDeg: 0,
  },
  {
    sid: 'wsec_b',
    stationSpan: 3000,
    chord: 480,
    leOffset: [0.25 * (480 - 800), 0, 0],
    twistDeg: 0,
    dihedralDeg: 0,
  },
]

describe('截面解析', () => {
  it('模板模式解析出前缘/后缘/1/4 弦点', () => {
    const resolved = resolveWingSections(template({ dihedralDeg: 5 }))
    expect(resolved).toHaveLength(2)
    expect(resolved[0].leadingEdge[0]).toBeCloseTo(0, 9)
    expect(resolved[0].leadingEdge[1]).toBeCloseTo(0, 9)
    expect(resolved[0].leadingEdge[2]).toBeCloseTo(0, 9)
    const tip = resolved[1]
    expect(tip.stationSpan).toBe(3000)
    expect(tip.leadingEdge[1]).toBeCloseTo(3000, 9)
    expect(tip.leadingEdge[2]).toBeCloseTo(3000 * Math.tan(5 * DEG), 6)
    expect(tip.trailingEdge[0]).toBeCloseTo(tip.leadingEdge[0] - 480, 9)
    expect(tip.quarterChord[0]).toBeCloseTo(tip.leadingEdge[0] - 0.25 * 480, 9)
  })

  it('显式 z（zOffset/leOffset[2]）优先，并反推该段上反角', () => {
    const resolved = resolveWingSections(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 1500, chord: 800, leOffset: [0, 0, 300], twistDeg: 0 },
        { sid: 'c', stationSpan: 3000, chord: 800, leOffset: [0, 0, 450], twistDeg: 0 },
      ]),
    )
    expect(resolved[1].leadingEdge[2]).toBeCloseTo(300, 9)
    expect(resolved[1].dihedralDeg).toBeCloseTo((Math.atan2(300, 1500) * 180) / Math.PI, 6)
    expect(resolved[2].leadingEdge[2]).toBeCloseTo(450, 9)
    expect(resolved[2].dihedralDeg).toBeCloseTo((Math.atan2(150, 1500) * 180) / Math.PI, 6)
  })

  it('未给 z 的截面按逐段上反累计', () => {
    const resolved = resolveWingSections(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0, dihedralDeg: 0 },
        { sid: 'b', stationSpan: 1500, chord: 800, leOffset: [0, 0, 0], twistDeg: 0, dihedralDeg: 4 },
        { sid: 'c', stationSpan: 3000, chord: 800, leOffset: [0, 0, 0], twistDeg: 0, dihedralDeg: 4 },
      ]),
    )
    expect(resolved[1].leadingEdge[2]).toBeCloseTo(1500 * Math.tan(4 * DEG), 6)
    expect(resolved[2].leadingEdge[2]).toBeCloseTo(3000 * Math.tan(4 * DEG), 6)
  })

  it('站位乱序时按站位稳定排序，保证几何仍可生成', () => {
    const resolved = resolveWingSections(
      sectionsParams([
        { sid: 'late', stationSpan: 3000, chord: 480, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'root', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
      ]),
    )
    expect(resolved[0].sid).toBe('root')
    expect(resolved[1].sid).toBe('late')
  })

  it('截面翼型继承全翼默认值', () => {
    const resolved = resolveWingSections(
      sectionsParams([
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 3000, chord: 480, leOffset: [0, 0, 0], twistDeg: 0, airfoilId: 'afoil_override' },
      ]),
    )
    expect(resolved[0].airfoilId).toBe('afoil_test')
    expect(resolved[1].airfoilId).toBe('afoil_override')
    expect(resolved[0].thicknessScale).toBe(1)
  })
})

describe('模式互斥（01 I13 / D16）', () => {
  it('模板模式带 sections → E_WING_MODE', () => {
    const params = { ...template(), sections: [] } as unknown as WingTemplateParams
    expect(() => assertModeExclusive(params)).toThrow(WingError)
    try {
      assertModeExclusive(params)
    } catch (error) {
      expect((error as WingError).code).toBe('E_WING_MODE')
    }
  })

  it('截面模式带模板标量 → E_WING_MODE', () => {
    const params = { ...sectionsParams(UNSWEPT_TAPER), span: 3000 } as unknown as WingSectionsParams
    expect(() => assertModeExclusive(params)).toThrow(WingError)
  })

  it('template → sections 物化并删除模板标量', () => {
    const result = toSectionsMode(template())
    expect(result.wingMode).toBe('sections')
    expect(result.sections).toHaveLength(2)
    expect('span' in result).toBe(false)
    expect(result.airfoilId).toBe('afoil_test')
  })

  it('sections → template 必须确认，否则 E_WING_MODE_CONFIRM', () => {
    const params = sectionsParams(UNSWEPT_TAPER)
    expect(() => toTemplateMode(params)).toThrow(WingError)
    try {
      toTemplateMode(params)
    } catch (error) {
      expect((error as WingError).code).toBe('E_WING_MODE_CONFIRM')
    }
    const back = toTemplateMode(params, { confirmDiscardEdits: true })
    expect(back.wingMode).toBe('template')
    expect(back.span).toBeCloseTo(3000, 9)
    expect(back.rootChord).toBeCloseTo(800, 9)
    expect(back.tipChord).toBeCloseTo(480, 9)
    expect(back.sweepDeg).toBeCloseTo(0, 6)
  })
})

describe('截面增删改（命令 17/18/19）', () => {
  it('模板模式下 add_section 在同一变换内先物化', () => {
    const result = insertSection(template(), {
      stationSpan: 1500,
      chord: 640,
      leOffset: [0, 0, 0],
      twistDeg: 0,
      dihedralDeg: 0,
    })
    expect(result.wingMode).toBe('sections')
    expect(result.sections).toHaveLength(3)
    expect(new Set(result.sections.map((section) => section.sid)).size).toBe(3)
    expect(result.sections[1].stationSpan).toBe(1500)
  })

  it('模板模式且 materialize:false → E_WING_MODE', () => {
    expect(() =>
      insertSection(
        template(),
        { stationSpan: 1500, chord: 640, leOffset: [0, 0, 0], twistDeg: 0 },
        { materialize: false },
      ),
    ).toThrow(WingError)
  })

  it('用 sid 定位修改（不用下标），改后仍须满足 I10', () => {
    const params = sectionsParams(UNSWEPT_TAPER)
    const updated = updateSection(params, 'wsec_b', { chord: 520, twistDeg: -2 })
    expect(updated.sections[1].chord).toBe(520)
    expect(updated.sections[1].twistDeg).toBe(-2)
    expect(findSectionBySid(updated, 'wsec_b')?.chord).toBe(520)
    expect(() => updateSection(params, 'wsec_b', { stationSpan: -100 })).toThrow(WingError)
    try {
      updateSection(params, 'wsec_b', { stationSpan: -100 })
    } catch (error) {
      expect(['E_SECTION_ORDER', 'E_INVALID_PARAM']).toContain((error as WingError).code)
    }
    expect(() => updateSection(params, 'missing', { chord: 1 })).toThrow(WingError)
  })

  it('删除到只剩 1 个截面时被拒绝（I11）', () => {
    const params = sectionsParams(UNSWEPT_TAPER)
    expect(() => removeSection(params, 'wsec_b')).toThrow(WingError)
    try {
      removeSection(params, 'wsec_b')
    } catch (error) {
      expect((error as WingError).code).toBe('E_INVALID_PARAM')
    }
    const three = insertSection(params, {
      stationSpan: 1500,
      chord: 640,
      leOffset: [0, 0, 0],
      twistDeg: 0,
    })
    expect(removeSection(three, 'wsec_b').sections).toHaveLength(2)
  })

  it('模板模式做截面操作时报 E_WING_MODE（提示先 set_mode）', () => {
    expect(() => updateSection(template(), 'wsec_x', { chord: 1 })).toThrow(WingError)
    expect(() => removeSection(template(), 'wsec_x')).toThrow(WingError)
    expect(findSectionBySid(template(), 'wsec_x')).toBeUndefined()
  })

  it('nextSectionSid 不复用已存在的编号', () => {
    const sid = nextSectionSid(UNSWEPT_TAPER)
    expect(UNSWEPT_TAPER.some((section) => section.sid === sid)).toBe(false)
    expect(sid.startsWith('wsec_')).toBe(true)
  })

  it('截面数上限 12：插入第 13 个被拒绝', () => {
    const many: WingSection[] = Array.from({ length: 12 }, (_value, index) => ({
      sid: `wsec_${index}`,
      stationSpan: index * 250,
      chord: 800,
      leOffset: [0, 0, 0],
      twistDeg: 0,
    }))
    expect(() =>
      insertSection(sectionsParams(many), {
        stationSpan: 4000,
        chord: 800,
        leOffset: [0, 0, 0],
        twistDeg: 0,
      }),
    ).toThrow(WingError)
  })
})
