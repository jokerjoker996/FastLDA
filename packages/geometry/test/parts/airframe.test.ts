/**
 * 机臂 / 机身 / 电机 / 涵道用例（对应 AC-04 / AC-05 / AC-06 / AC-19 的几何侧）。
 */

import { describe, expect, it } from 'vitest'
import {
  ARM_TEMPLATE_ID,
  BODY_TEMPLATE_ID,
  DUCT_TEMPLATE_ID,
  MOTOR_TEMPLATE_ID,
  generatePart,
  measurePart
} from '../../src/index.js'
import { isClosedManifold } from '../../src/shared/mesh.js'
import { ductProfile } from '../../src/parts/duct.js'

describe('AC-04 机臂末端与装配传播', () => {
  it('tip 沿轴外移 150 mm：末端锚点同步位移 150 mm', () => {
    const before = generatePart(ARM_TEMPLATE_ID, { root: [0, 0, 0], tip: [400, 0, 0] })
    const after = generatePart(ARM_TEMPLATE_ID, { root: [0, 0, 0], tip: [550, 0, 0] })

    const tipBefore = before.anchors['tip']?.position ?? [0, 0, 0]
    const tipAfter = after.anchors['tip']?.position ?? [0, 0, 0]
    expect(tipBefore).toEqual([400, 0, 0])
    expect(tipAfter).toEqual([550, 0, 0])
    expect((tipAfter[0] as number) - (tipBefore[0] as number)).toBeCloseTo(150, 9)
  })

  it('根端锚点固定在局部原点，tip.direction 是根部指向末端', () => {
    const part = generatePart(ARM_TEMPLATE_ID, { root: [100, 20, 30], tip: [100, 20, 430] })
    expect(part.anchors['root']?.position).toEqual([0, 0, 0])
    expect(part.anchors['tip']?.direction).toEqual([0, 0, 1])
    // 几何只用 tip−root 的相对量：Z 向 400 mm
    expect((part.anchors['tip']?.position[2] ?? 0)).toBeCloseTo(400, 9)
  })

  it('三种截面都闭合，且长度由两点派生（无 length 参数）', () => {
    for (const section of ['round', 'rect', 'airfoil'] as const) {
      const part = generatePart(ARM_TEMPLATE_ID, { root: [0, 0, 0], tip: [300, 0, 0], section })
      expect(part.metrics.watertight).toBe(true)
      expect(part.derived['lengthMm'] as number).toBeCloseTo(300, 6)
      expect(part.derived['section']).toBe(section)
    }
  })

  it('两点重合时给出退化提示而不是崩溃', () => {
    const part = generatePart(ARM_TEMPLATE_ID, { root: [0, 0, 0], tip: [0, 0, 0] })
    expect((part.notes ?? []).some((note) => note.includes('重合'))).toBe(true)
  })
})

describe('AC-05 机身截面放样', () => {
  it('默认椭球机身：三轴尺寸、闭合性与中心锚点一致', () => {
    const part = generatePart(BODY_TEMPLATE_ID, { length: 700, width: 220, height: 160 })
    expect(part.metrics.watertight).toBe(true)
    expect(part.derived['shape']).toBe('ellipsoid')
    expect(part.bboxAabbMm).toEqual([-350, -110, -80, 350, 110, 80])
    expect(part.anchors['nose']?.position?.[0]).toBe(-350)
    expect(part.anchors['tail']?.position?.[0]).toBe(350)
    expect(part.anchors['deck']?.position).toEqual([0, 0, 80])
  })

  it('显式截面模式：默认 5 截面、封盖存在、锚点在首尾', () => {
    const part = generatePart(BODY_TEMPLATE_ID, { shape: 'sections' })
    expect(part.metrics.watertight).toBe(true)
    expect(part.metrics.volumeQuality).toBe('exact')
    expect(part.derived['sectionCount']).toBe(5)
    expect(part.anchors['nose']?.position).toEqual([0, 0, 0])
    expect(part.anchors['tail']?.position?.[0]).toBeCloseTo(700, 6)
    expect(part.anchors['deck']?.direction).toEqual([0, 0, 1])
  })

  it('混合截面族（圆 + 圆角矩形 + 翼型）也能放样成闭合体', () => {
    const part = generatePart(BODY_TEMPLATE_ID, {
      shape: 'sections',
      sections: [
        { station: 0, width: 100, height: 100, family: 'circle' },
        { station: 0.35, width: 200, height: 180, family: 'roundedRect', cornerRadius: 40 },
        { station: 0.7, width: 160, height: 120, family: 'airfoil' },
        { station: 1, width: 80, height: 60, family: 'rect' }
      ]
    })
    expect(part.metrics.watertight).toBe(true)
    expect(part.derived['sectionCount']).toBe(4)
  })

  it('原始站位非单调 → SECTION_STATION_NOT_MONOTONIC（error），但仍给出可测量几何', () => {
    const part = generatePart(BODY_TEMPLATE_ID, {
      shape: 'sections',
      sections: [
        { station: 0.8, width: 100, height: 100, family: 'ellipse' },
        { station: 0.2, width: 120, height: 120, family: 'ellipse' },
        { station: 1, width: 80, height: 80, family: 'ellipse' }
      ]
    })
    const codes = part.issues.map((i) => i.code)
    expect(codes).toContain('SECTION_STATION_NOT_MONOTONIC')
    expect(part.metrics.triCount).toBeGreaterThan(0)
  })

  it('截面数超过 8 → SECTION_COUNT_OUT_OF_RANGE（error）', () => {
    const sections = Array.from({ length: 9 }, (_, index) => ({
      station: index / 8,
      width: 100,
      height: 100,
      family: 'ellipse'
    }))
    const part = generatePart(BODY_TEMPLATE_ID, { shape: 'sections', sections })
    const issue = part.issues.find((i) => i.code === 'SECTION_COUNT_OUT_OF_RANGE' && i.severity === 'error')
    expect(issue).toBeDefined()
  })

  it('非正宽高被拒绝并给出可定位 issue', () => {
    const part = generatePart(BODY_TEMPLATE_ID, {
      shape: 'sections',
      sections: [
        { station: 0, width: 0, height: 100, family: 'ellipse' },
        { station: 0.5, width: 120, height: 120, family: 'ellipse' },
        { station: 1, width: 60, height: 60, family: 'ellipse' }
      ]
    })
    expect(part.issues.map((i) => i.code)).toContain('SECTION_SIZE_NON_POSITIVE')
  })
})

describe('电机', () => {
  it('安装面在原点，轴锚点在定子高 + 轴长处', () => {
    const part = generatePart(MOTOR_TEMPLATE_ID, { statorHeight: 31.2, shaftLength: 12 })
    expect(part.anchors['mount']?.position).toEqual([0, 0, 0])
    expect(part.anchors['shaft']?.position?.[2]).toBeCloseTo(43.2, 6)
    expect(part.anchors['shaft']?.direction).toEqual([0, 0, 1])
    expect(part.metrics.watertight).toBe(true)
  })

  it('包围盒 Z 向 = 定子高 + 轴长', () => {
    const part = generatePart(MOTOR_TEMPLATE_ID, { statorHeight: 30, shaftLength: 10 })
    expect((part.bboxAabbMm[5] ?? 0) - (part.bboxAabbMm[2] ?? 0)).toBeCloseTo(40, 6)
  })
})

describe('AC-06 / AC-19 涵道内径契约', () => {
  it('直筒 innerDiameter=320 → innerRadiusMm=160，tipClearanceRatio=(160−150)/150', () => {
    const part = generatePart(DUCT_TEMPLATE_ID, { innerDiameter: 320, height: 120, exitContraction: 0 })
    expect(part.innerRadiusMm).toBe(160)
    const measure = measurePart(DUCT_TEMPLATE_ID, { position: [0, 0, 0], rotationDeg: [0, 0, 0] })
    expect(measure.innerRadiusMm).toBe(160)
    const rotorTip = 150
    const ratio = ((measure.innerRadiusMm ?? 0) - rotorTip) / rotorTip
    expect(ratio).toBeCloseTo(1 / 15, 6)
  })

  it('出口收缩后 innerRadiusMm 取桨盘轴向范围内的最小值（非名义 160）', () => {
    const profile = ductProfile({
      innerDiameterMm: 320,
      heightMm: 120,
      wallThicknessMm: 8,
      lipRadiusMm: 4,
      lipType: 'round',
      exitContraction: 1 - 310 / 320
    })
    expect(profile.tapered).toBe(true)
    expect(profile.innerRadiusMm).toBeCloseTo(155, 6)
    expect(profile.innerRadiusExitMm).toBeCloseTo(155, 6)
    expect(profile.outerRadiusMm).toBeCloseTo(168, 6)
  })

  it('收缩时输出 DUCT_PROFILE_TAPERED 提示', () => {
    const part = generatePart(DUCT_TEMPLATE_ID, { innerDiameter: 320, exitContraction: 0.05 })
    expect((part.notes ?? []).some((note) => note.includes('DUCT_PROFILE_TAPERED'))).toBe(true)
  })

  it('非 duct 部件的 innerRadiusMm 为 null（05 该规则自动降级而不是报错）', () => {
    expect(generatePart('fastlda.rot.prop').innerRadiusMm).toBeNull()
    expect(generatePart(ARM_TEMPLATE_ID).innerRadiusMm).toBeNull()
  })

  it('涵道闭合、锚点在内腔中心与出口', () => {
    const part = generatePart(DUCT_TEMPLATE_ID, { height: 120 })
    expect(isClosedManifold({ positions: part.mesh.positions, indices: part.mesh.indices })).toBe(true)
    expect(part.anchors['mount']?.position).toEqual([0, 0, 0])
    expect(part.anchors['exit']?.position?.[2]).toBeCloseTo(-60, 6)
    expect(part.anchors['exit']?.direction).toEqual([0, 0, -1])
  })
})
