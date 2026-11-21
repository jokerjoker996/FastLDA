import { describe, expect, it } from 'vitest'
import { buildWingSurface } from '@fastlda/geometry'
import { outlineFromSections, planformOutlinePayload, readPlanformOutline, resizeOutlineEdge, sectionsFromPlanformOutline } from '../src/wing/planform'
import { sketchSectionsPayload } from '../src/wing/sketch'

describe('俯视平面轮廓', () => {
  it('四个顶点分别保留坐标，非矩形俯视轮廓生成真实变弦长截面', () => {
    const outline: [number, number][] = [[0, 0], [-120, 1000], [-360, 1100], [-300, 0]]
    const sections = sectionsFromPlanformOutline(outline, 8)
    expect(sections).toHaveLength(8)
    expect(sections[0]?.chord).toBe(300)
    expect(Math.max(...sections.map(section => section.stationSpan))).toBe(1100)
    expect(Math.min(...sections.map(section => section.leX))).toBeLessThan(0)
    const surface = buildWingSurface({ params: { wingMode: 'sections', airfoilId: '', incidenceDeg: 0, sections: sketchSectionsPayload(sections) as never } })
    expect(surface.bbox.max[1]).toBeCloseTo(1100, 4)
    expect(surface.positions.length).toBeGreaterThan(100)
  })

  it('保存并重新打开后仍读取可独立编辑的俯视顶点', () => {
    const outline: [number, number][] = [[0, 0], [50, 900], [-200, 1000], [-300, 0]]
    const sections = sectionsFromPlanformOutline(outline)
    expect(readPlanformOutline({ planformOutline: planformOutlinePayload(outline) as never }, sections)).toEqual(outline)
    expect(outlineFromSections(sections)).toHaveLength(16)
  })

  it('每条边可按毫米指定长度，固定起点且不改其他独立顶点', () => {
    const outline: [number, number][] = [[0, 0], [300, 400], [0, 800], [-200, 400]]
    const resized = resizeOutlineEdge(outline, 0, 1000)
    expect(resized[0]).toEqual([0, 0])
    expect(resized[1]![0]).toBeCloseTo(600, 8)
    expect(resized[1]![1]).toBeCloseTo(800, 8)
    expect(Math.hypot(resized[1]![0] - resized[0]![0], resized[1]![1] - resized[0]![1])).toBeCloseTo(1000, 8)
    expect(resized[2]).toEqual(outline[2])
    expect(resized[3]).toEqual(outline[3])
    expect(() => resizeOutlineEdge(outline, 0, 0)).toThrow()
  })

  it('写回时展向只由 stationSpan 决定，避免重复叠加', () => {
    const payload = sketchSectionsPayload([{ sid: 'tip', stationSpan: 1000, leX: -50, chord: 200, source: { leOffset: [-50, 1000, 30] } }])
    expect(payload[0]?.leOffset).toEqual([-50, 0, 30])
  })
})
