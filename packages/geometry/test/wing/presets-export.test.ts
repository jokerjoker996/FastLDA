/**
 * 平面形状预设 + OpenVSP 脚本生成用例（07 §6.4 / §5.5）。
 */

import { describe, expect, it } from 'vitest'
import { generateNaca4 } from '../../src/airfoil/naca4'
import {
  WING_PLANFORM_PRESETS,
  buildSectionsFromSpec,
  createWingTemplate,
  ellipticSections,
  presetSections,
  wingPreset,
} from '../../src/wing/presets'
import { WING_ROLE_DEFAULTS } from '../../src/wing/errors'
import { buildVspPython, MM_TO_M } from '../../src/wing/exportVsp'
import { validateWingParams } from '../../src/wing/validate'
import type { WingTemplateParams } from '../../src/wing/types'

const AIRFOILS = {
  afoil_test: {
    license: { name: 'public-formula' },
    source: 'naca4',
    upperPts: Array.from({ length: 101 }, () => [0, 0] as [number, number]),
    lowerPts: Array.from({ length: 101 }, () => [0, 0] as [number, number]),
  },
}

describe('平面形状预设', () => {
  it('全部预设都能通过翼面校验（无阻断错误）', () => {
    for (const id of WING_PLANFORM_PRESETS) {
      const preset = wingPreset(id, { airfoilId: 'afoil_test' })
      const issues = validateWingParams(preset.params, { airfoils: AIRFOILS })
      expect({ id, errors: issues.filter((issue) => issue.severity === 'error') }).toEqual({ id, errors: [] })
    }
  })

  it('矩形翼：梢弦 = 根弦、无后掠', () => {
    const params = wingPreset('rectangular', { airfoilId: 'afoil_test' }).params
    expect(params.wingMode).toBe('template')
    if (params.wingMode !== 'template') return
    expect(params.tipChord).toBeCloseTo(params.rootChord, 9)
    expect(params.sweepDeg).toBe(0)
  })

  it('梯形翼：默认 taper 0.6', () => {
    const params = wingPreset('trapezoid', { airfoilId: 'afoil_test' }).params
    if (params.wingMode !== 'template') throw new Error('梯形翼应为模板模式')
    expect(params.tipChord / params.rootChord).toBeCloseTo(0.6, 6)
  })

  it('椭圆翼：5–7 截面近似，弦长单调递减且梢弦 > 0', () => {
    const sections = ellipticSections(3000, 800, 6)
    expect(sections).toHaveLength(6)
    for (let index = 1; index < sections.length; index += 1) {
      expect(sections[index].chord).toBeLessThan(sections[index - 1].chord)
      expect(sections[index].chord).toBeGreaterThan(0)
    }
    // 直后缘：前缘随弦长后退
    expect(sections[5].leOffset[0]).toBeLessThan(0)
  })

  it('海鸥翼：逐段上反 +15 / −15 / +15（截面模式）', () => {
    const params = wingPreset('gull', { airfoilId: 'afoil_test' }).params
    expect(params.wingMode).toBe('sections')
    if (params.wingMode !== 'sections') return
    // 索引约定：dihedralDeg[i] 是"止于第 i 个截面"的那一段；首截面无前一段 → 0
    expect(params.sections.map((section) => section.dihedralDeg)).toEqual([0, 15, -15, 15])
    const z = params.sections.map((section) => section.leOffset[2])
    expect(z[0]).toBeCloseTo(0, 9)
    expect(z[1]).toBeGreaterThan(z[0]) // 第一段 +15°
    expect(z[2]).toBeLessThan(z[1]) // 第二段 −15° 回落
    expect(z[3]).toBeGreaterThan(z[2]) // 第三段 +15° 再上翘
    // 三段角度对称：第二段回落量与第一段抬升量相等（同一段长）
    expect(z[1] - z[0]).toBeCloseTo(z[1] - z[2], 6)
  })

  it('双段折翼：折点前只有一半后掠率', () => {
    const params = wingPreset('cranked', { airfoilId: 'afoil_test', sweepDeg: 8 }).params
    if (params.wingMode !== 'sections') throw new Error('折翼应为截面模式')
    const x = params.sections.map((section) => section.leOffset[0])
    expect(x[0]).toBeCloseTo(0, 9)
    expect(x[1]).toBeLessThan(0)
    expect(x[2]).toBeLessThan(x[1])
  })

  it('预设可切换角色（垂尾默认 frame 旋转 90°）', () => {
    expect(WING_ROLE_DEFAULTS.v_tail.frameRotationDeg).toEqual([90, 0, 0])
    expect(WING_ROLE_DEFAULTS.v_tail.airfoilInvert).toBe(true)
    const params = wingPreset('trapezoid', { role: 'v_tail', airfoilId: 'afoil_test' }).params
    expect(params.wingMode).toBe('template')
  })

  it('buildSectionsFromSpec 校验数量一致性', () => {
    expect(() => buildSectionsFromSpec({ stations: [0, 1000], chords: [800] })).toThrow()
    expect(() => buildSectionsFromSpec({ stations: [0], chords: [800] })).toThrow()
  })

  it('预设物化成截面（switch wing.set_mode 预览）', () => {
    const preset = wingPreset('trapezoid', { airfoilId: 'afoil_test' })
    const sections = presetSections(preset, 4)
    expect(sections).toHaveLength(4)
    expect(sections[0].stationSpan).toBe(0)
    expect(sections[3].stationSpan).toBeCloseTo(WING_ROLE_DEFAULTS.main_wing.span, 6)
  })

  it('createWingTemplate 使用角色默认值', () => {
    const hTail = createWingTemplate('h_tail', { airfoilId: 'afoil_test' })
    expect(hTail.span).toBe(WING_ROLE_DEFAULTS.h_tail.span)
    expect(hTail.wingMode).toBe('template')
  })

  it('未知预设抛错', () => {
    expect(() => wingPreset('nope' as never)).toThrow()
  })
})

describe('OpenVSP 脚本生成（不执行、不写 .vsp3）', () => {
  function spec(overrides: Partial<WingTemplateParams> = {}) {
    const params: WingTemplateParams = {
      wingMode: 'template',
      span: 3000,
      rootChord: 800,
      tipChord: 480,
      sweepDeg: 3,
      dihedralDeg: 4,
      twistDeg: -2,
      incidenceDeg: 1.5,
      airfoilId: 'afoil_test',
      sweepLocation: 0.25,
      ...overrides,
    }
    return {
      name: 'MAIN_WING',
      params,
      airfoil: generateNaca4('0012', { pointCount: 21 }),
      mirrored: true,
      style: { mirrored: true, capRoot: 'flat' as const, capTip: 'flat' as const },
    }
  }

  it('包含必需的 OpenVSP 调用与单位换算', () => {
    const script = buildVspPython(spec())
    expect(MM_TO_M).toBe(0.001)
    expect(script).toContain('import openvsp as vsp')
    expect(script).toContain('AddGeom("WING")')
    expect(script).toContain('SetParmVal')
    expect(script).toContain('WriteVSPFile')
    expect(script).toContain('ExportFile')
    expect(script).toContain('FACTOR_MM_TO_M = 0.001')
    expect(script).toContain('SetXSecPnts')
  })

  it('镜像时 total_span 为两侧总展长（mm → m）', () => {
    const script = buildVspPython(spec())
    // span 3000 mm 单侧 + 镜像 → 6000 mm = 6.0 m
    expect(script).toContain('"total_span_m": 6.0')
    const single = buildVspPython({ ...spec(), mirrored: false, style: { mirrored: false } })
    expect(single).toContain('"total_span_m": 3.0')
  })

  it('生成文本确定性（无时间戳/随机）', () => {
    expect(buildVspPython(spec())).toBe(buildVspPython(spec()))
  })

  it('多片翼面（主翼/平尾/垂尾）各自一个 WING 条目', () => {
    const hTail = spec({ span: 1200, rootChord: 420, tipChord: 260 })
    const vTail = spec({ span: 900, rootChord: 520, tipChord: 300 })
    const script = buildVspPython([
      spec(),
      { ...hTail, name: 'H_TAIL' },
      { ...vTail, name: 'V_TAIL' },
    ])
    expect(script).toContain('"name": "MAIN_WING"')
    expect(script).toContain('"name": "H_TAIL"')
    expect(script).toContain('"name": "V_TAIL"')
    expect(script).toContain('WINGS = [')
  })

  it('脚本带免责声明与待验证项（不把未验证结论写成事实）', () => {
    const script = buildVspPython(spec())
    expect(script).toContain('不用于气动')
    expect(script).toContain('TODO(verify)')
    expect(script).toContain('OpenVSP 3.56.0')
  })

  it('role 语义通过几何名前缀保留（OpenVSP 无对应字段）', () => {
    const script = buildVspPython({ ...spec(), namePrefix: 'CANARD' })
    expect(script).toContain('"name": "CANARD_MAIN_WING"')
  })
})
