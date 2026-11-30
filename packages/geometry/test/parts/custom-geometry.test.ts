import { describe, expect, it } from 'vitest'
import {
  GeometryError,
  customSectionAt,
  generatePart,
  normalizeCustomLoop,
  parseSections,
  rectangularBodySections,
  tryGeneratePart,
  type AirfoilGeometry,
} from '../../src/index.js'

const cambered: AirfoilGeometry = {
  name: 'test-cambered',
  upper: [[0, 0], [0.25, 0.08], [0.5, 0.07], [1, 0]],
  lower: [[0, 0], [0.25, 0.025], [0.5, 0.02], [1, 0]],
  metrics: { thicknessRatio: 0.055, thicknessAt: 0.25, camberRatio: 0.045, camberAt: 0.4, teGapRatio: 0, upperPointCount: 4, lowerPointCount: 4 },
}

describe('自定义机身截面', () => {
  it('矩形默认可编辑，自动居中并统一 CCW，拒绝自交', () => {
    const sections = rectangularBodySections(160, 80)
    expect(sections).toHaveLength(3)
    expect(sections[0]?.customLoop).toEqual([[-80, -40], [80, -40], [80, 40], [-80, 40]])
    expect(normalizeCustomLoop([[10, 20], [10, 30], [20, 30], [20, 20]]).centered).toBe(true)
    expect(() => customSectionAt(0, [[-1, -1], [1, 1], [-1, 1], [1, -1]])).toThrow('E_CUSTOM_LOOP_SELF_INTERSECT')
    expect(parseSections(rectangularBodySections()).issues).toEqual([])
  })

  it('真实 Y/Z 点列决定形状与尺寸，并可与既有截面族混合放样', () => {
    const sections = rectangularBodySections(180, 120)
    sections[1] = customSectionAt(0.5, [[-40, -30], [50, -30], [50, 20], [0, 60], [-40, 20]])
    const part = generatePart({
      templateId: 'fastlda.body',
      params: { shape: 'custom', length: 600, sections, noseCap: 'flat', tailCap: 'flat' },
    })
    expect(part.metrics.watertight).toBe(true)
    expect(part.bboxAabbMm).toEqual([0, -90, -60, 600, 90, 60])
    expect(part.derived.sectionCount).toBe(3)
    expect(part.issues.filter(issue => issue.severity === 'error')).toEqual([])
    const mixed = generatePart({ templateId: 'fastlda.body', params: {
      shape: 'sections', length: 600,
      sections: [
        { station: 0, width: 100, height: 80, family: 'ellipse' },
        { ...sections[1]!, station: 0.5 },
        { station: 1, width: 80, height: 70, family: 'roundedRect', cornerRadius: 15 },
      ], noseCap: 'flat', tailCap: 'flat',
    } })
    expect(mixed.metrics.watertight).toBe(true)
  })
})

describe('旋翼自定义翼型', () => {
  it('同一 airfoilId 驱动带弯度桨叶，且不把翼型坐标复制进参数', () => {
    const part = generatePart({
      templateId: 'fastlda.rot.prop',
      params: { display: 'blades', airfoilId: 'cambered', bladeCount: 2 },
      airfoils: { cambered },
    })
    expect(part.metrics.watertight).toBe(true)
    expect(part.params.airfoilId).toBe('cambered')
    expect(part.params.airfoils).toBeUndefined()
    expect(part.issues.filter(issue => issue.severity === 'error')).toEqual([])
    const conventional = generatePart({ templateId: 'fastlda.rot.prop', params: { display: 'blades', bladeCount: 2 } })
    expect(part.mesh.positions).not.toEqual(conventional.mesh.positions)
  })

  it('缺失资产明确报 AIRFOIL_MISSING，不允许静默回退', () => {
    expect(() => generatePart({ templateId: 'fastlda.rot.prop', params: { display: 'blades', airfoilId: 'missing' }, airfoils: {} })).toThrow(GeometryError)
    const result = tryGeneratePart({ templateId: 'fastlda.rot.prop', params: { display: 'blades', airfoilId: 'missing' } })
    expect(result.ok).toBe(false)
    if (!result.ok && 'error' in result) expect(result.error.code).toBe('AIRFOIL_MISSING')
    expect(() => generatePart({ templateId: 'fastlda.rot.prop', params: { display: 'blades', airfoilId: 42 }, airfoils: { cambered } })).not.toThrow()
  })
})
