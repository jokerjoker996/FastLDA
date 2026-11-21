import { describe, expect, it } from 'vitest'
import { parsePlanarFile, sectionsFromContour } from '../src/wing/planImport'

describe('平面轮廓导入', () => {
  it('DXF 闭合 LWPOLYLINE 转为展向截面', () => {
    const dxf = `0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n70\n1\n10\n0\n20\n0\n10\n1000\n20\n0\n10\n1000\n20\n200\n10\n0\n20\n200\n0\nENDSEC\n0\nEOF`
    const contours = parsePlanarFile(dxf, 'wing.dxf')
    expect(contours).toHaveLength(1)
    const sections = sectionsFromContour(contours[0]!.points)
    expect(sections.length).toBeGreaterThanOrEqual(2)
    expect(sections[0]?.stationSpan).toBeCloseTo(0, 6)
    expect(sections[sections.length - 1]?.stationSpan).toBeCloseTo(1000, 6)
    expect(sections[3]?.chord).toBeCloseTo(200, 6)
  })

  it('SVG path 与 polygon 可以导入', () => {
    const svg = `<svg><path d="M0 0 L100 0 L100 50 L0 50 Z"/><polygon points="0,0 10,0 10,10 0,10"/></svg>`
    const contours = parsePlanarFile(svg, 'wing.svg')
    expect(contours).toHaveLength(2)
    const pathContour = contours.find(contour => contour.points.length === 5)
    expect(pathContour).toBeDefined()
    const sections = sectionsFromContour(pathContour!.points, 1, 4)
    expect(sections[sections.length - 1]?.stationSpan).toBeCloseTo(100, 6)
    expect(sections[1]?.chord).toBeCloseTo(50, 6)
  })

  it('CATDrawing 不会伪装成已解析', () => {
    expect(() => parsePlanarFile('binary', 'drawing.CATDrawing')).toThrow('导出为 DXF')
  })
})
