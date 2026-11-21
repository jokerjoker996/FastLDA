import { describe, expect, it } from 'vitest'
import { sketchSectionsFromParams, sketchSectionsPayload, validateSketchSections } from '../src/wing/sketch'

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
