import { describe, expect, it } from 'vitest'
import { redistributeSections, sketchSectionsFromParams, sketchSectionsPayload, validateSketchSections } from '../src/wing/sketch'

describe('翼面草图转换', () => {
  it('模板物化为可编辑前后缘，并保留截面其他参数', () => {
    const sections = sketchSectionsFromParams({
      wingMode: 'template', span: 1000, rootChord: 300, tipChord: 180,
      sweepDeg: 15, dihedralDeg: 3, twistDeg: 2, incidenceDeg: 0,
      airfoilId: 'af_test', thicknessScale: 1,
    })
    expect(sections).toHaveLength(2)
    const payload = sketchSectionsPayload(sections)
    expect(payload[0]?.stationSpan).toBe(0)
    expect(payload[1]?.stationSpan).toBe(1000)
    expect(payload[0]?.chord).toBe(300)
    expect(payload[1]?.chord).toBe(180)
    expect(payload[0]?.airfoilId).toBe('af_test')
    expect(validateSketchSections(sections)).toEqual([])
  })

  it('非正弦长和重复站位均被拒绝', () => {
    expect(validateSketchSections([
      { stationSpan: 0, leX: 0, chord: 100, source: {} },
      { stationSpan: 500, leX: 20, chord: 0, source: {} },
    ])).not.toEqual([])
    expect(validateSketchSections([
      { stationSpan: 0, leX: 0, chord: 100, source: {} },
      { stationSpan: 0, leX: 20, chord: 100, source: {} },
    ])).toContain('展向站位必须严格递增')
  })
})

describe('截面数量调整', () => {
  const sections = [
    { sid: 'root', stationSpan: 0, leX: 0, chord: 300, source: { sid: 'root', airfoilId: 'af_root', twistDeg: 2 } },
    { sid: 'tip', stationSpan: 1200, leX: 120, chord: 180, source: { sid: 'tip', airfoilId: 'af_tip', thicknessScale: 0.9 } },
  ]

  it('改为四段时均匀分布，保持根梢并插值平面几何', () => {
    const result = redistributeSections(sections, 4)
    expect(result.map(section => section.stationSpan)).toEqual([0, 400, 800, 1200])
    expect(result.map(section => section.leX)).toEqual([0, 40, 80, 120])
    expect(result.map(section => section.chord)).toEqual([300, 260, 220, 180])
    expect(result[0]?.sid).toBe('root')
    expect(result[3]?.sid).toBe('tip')
    expect(result[1]?.sid).toBeUndefined()
    expect(result[1]?.source['sid']).toBeUndefined()
    expect(result[1]?.source['airfoilId']).toBe('af_root')
    expect(result[2]?.source['airfoilId']).toBe('af_tip')
    expect(validateSketchSections(result)).toEqual([])
  })

  it.each([2, 12])('支持 %i 个截面', count => {
    expect(redistributeSections(sections, count)).toHaveLength(count)
  })

  it.each([1, 13, 2.5])('拒绝非法数量 %i', count => {
    expect(() => redistributeSections(sections, count)).toThrow('2–12')
  })
})
