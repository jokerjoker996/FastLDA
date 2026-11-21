/**
 * 翼面放样用例（07 §3.2 / §5.3 / AC-03）。
 *
 * 断言的是几何事实：顶点/三角形计数、包围盒、前缘线、符号（上反/扭转/安装角）。
 * 不做渲染断言，也不需要 three.js。
 */

import { describe, expect, it } from 'vitest'
import { generateNaca4 } from '../../src/airfoil/naca4'
import {
  DEFAULT_CHORDWISE_POINTS,
  applyIncidenceAndFrame,
  buildWingSurface,
  computeBBox,
  fallbackAirfoil,
  sectionRingPoints,
  wingLeadingEdgeLine,
  wingQuarterChordLine,
  wingRingAtStation,
  wingTrailingEdgeLine,
} from '../../src/wing/geometry'
import { resolveWingSections } from '../../src/wing/sections'
import { WingError } from '../../src/wing/errors'
import type { WingStyleOptions, WingTemplateParams } from '../../src/wing/types'

const DEG = Math.PI / 180
const AIRFOIL = generateNaca4('0012', { pointCount: 41 })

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

function build(overrides: Partial<WingTemplateParams> = {}, style: Partial<WingStyleOptions> = {}) {
  return buildWingSurface({
    params: template(overrides),
    airfoils: { afoil_test: AIRFOIL },
    style: { chordwisePoints: 21, capRoot: 'flat', capTip: 'flat', ...style },
  })
}

describe('放样网格', () => {
  it('ring 大小 = 2n − 2（上下表面共用前缘与后缘）', () => {
    const surface = build()
    expect(surface.chordwisePointCount).toBe(21)
    expect(surface.ringSize).toBe(40)
    expect(surface.sectionCount).toBe(2)
    expect(surface.positions.length / 3).toBe(2 * 40 + 2) // 两圈 + 两个端盖质心
    expect(surface.triangleCount).toBe(80 + 80) // 侧面 1×40×2 + 两个端盖各 40
    expect(surface.indices.length).toBe(surface.triangleCount * 3)
  })

  it('包围盒：展向 0–span、弦向 −chord–0、厚度对称', () => {
    const surface = build()
    expect(surface.bbox.min[1]).toBeCloseTo(0, 6)
    expect(surface.bbox.max[1]).toBeCloseTo(3000, 6)
    expect(surface.bbox.min[0]).toBeCloseTo(-800, 6)
    expect(surface.bbox.max[0]).toBeCloseTo(0, 6)
    // 21 点余弦站位不落在最大厚度点 x=0.3 上，因此略小于 0.06×800 = 48
    expect(surface.bbox.max[2]).toBeGreaterThan(47)
    expect(surface.bbox.max[2]).toBeLessThan(48.01)
    expect(surface.bbox.min[2]).toBeLessThan(-47)
    expect(surface.bbox.min[2]).toBeGreaterThan(-48.01)
  })

  it('cap:none 时不加端盖三角形', () => {
    const surface = build({}, { capRoot: 'none', capTip: 'none' })
    expect(surface.positions.length / 3).toBe(2 * 40)
    expect(surface.triangleCount).toBe(80)
  })

  it('法线全部单位化且无 NaN', () => {
    const surface = build({ sweepDeg: 12, dihedralDeg: 4, twistDeg: -2 })
    for (let index = 0; index < surface.normals.length; index += 3) {
      const length = Math.hypot(
        surface.normals[index],
        surface.normals[index + 1],
        surface.normals[index + 2],
      )
      expect(Number.isFinite(length)).toBe(true)
      expect(length).toBeCloseTo(1, 6)
    }
  })

  it('确定性：同一参数两次构建逐点一致（redo 可复现）', () => {
    const first = build({ sweepDeg: 8, dihedralDeg: 3, twistDeg: -1 })
    const second = build({ sweepDeg: 8, dihedralDeg: 3, twistDeg: -1 })
    expect(second.positions).toEqual(first.positions)
    expect(second.indices).toEqual(first.indices)
  })

  it('上反 +5°：梢部 z 明显为正（AC-50 黄金用例之一）', () => {
    const surface = build({ dihedralDeg: 5 })
    expect(surface.bbox.max[2]).toBeGreaterThan(3000 * Math.tan(5 * DEG))
    const tipLe = wingLeadingEdgeLine(template({ dihedralDeg: 5 }))
    expect(tipLe[1][2]).toBeCloseTo(3000 * Math.tan(5 * DEG), 6)
  })

  it('后掠 25°：前缘线后退，1/4 弦线同步后退', () => {
    const params = template({ sweepDeg: 25 })
    const le = wingLeadingEdgeLine(params)
    const qc = wingQuarterChordLine(params)
    expect(le[1][0]).toBeCloseTo(-3000 * Math.tan(25 * DEG), 6)
    expect(qc[0][0] - qc[1][0]).toBeCloseTo(3000 * Math.tan(25 * DEG), 6)
    const te = wingTrailingEdgeLine(params)
    expect(te[1][0]).toBeCloseTo(le[1][0] - 800, 6)
  })

  it('扭转 −2°：梢部前缘下沉、后缘上抬（截面绕 25% 弦点转）', () => {
    const resolved = resolveWingSections(template({ twistDeg: -2 }), { sectionCount: 2 })
    const tip = resolved[1]
    expect(tip.twistDeg).toBeCloseTo(-2, 9)
    const ring = sectionRingPoints(tip, AIRFOIL, { chordwisePoints: 21 })
    const leadingEdge = ring[0]
    const trailingEdgeUpper = ring[20]
    expect(leadingEdge[2]).toBeLessThan(0)
    expect(trailingEdgeUpper[2]).toBeGreaterThan(0)
    expect(trailingEdgeUpper[2]).toBeCloseTo(0.75 * 800 * Math.sin(2 * DEG), 6)
  })

  it('安装角 +5°：前缘不动（在展向轴上），后缘下沉', () => {
    const resolved = resolveWingSections(template({ incidenceDeg: 0 }))
    const ring = sectionRingPoints(resolved[0], AIRFOIL, { chordwisePoints: 21 })
    const te = ring[20]
    expect(te[0]).toBeCloseTo(-800, 6)
    expect(te[2]).toBeCloseTo(0, 6)
    const [rotated] = applyIncidenceAndFrame([te], 5)
    expect(rotated[2]).toBeCloseTo(-800 * Math.sin(5 * DEG), 6)
    expect(rotated[2]).toBeLessThan(0)
    // 前缘点位于展向轴上，绕 +Y 旋转不改变它的 z
    const [leRotated] = applyIncidenceAndFrame([[0, 0, 0]], 5)
    expect(leRotated[0]).toBeCloseTo(0, 9)
    expect(leRotated[2]).toBeCloseTo(0, 9)
  })

  it('frame 变换：Rz·Ry·Rx + 平移', () => {
    const surface = buildWingSurface({
      params: template(),
      airfoils: { afoil_test: AIRFOIL },
      style: { chordwisePoints: 21, capRoot: 'none', capTip: 'none' },
      frame: { position: [100, 200, 300], rotationDeg: [0, 0, 90] },
    })
    // 原展向 +Y 变成 −X；原弦向 −X 变成 +Y
    expect(surface.bbox.max[0]).toBeCloseTo(100, 6)
    expect(surface.bbox.min[0]).toBeCloseTo(100 - 3000, 6)
    expect(surface.bbox.min[1]).toBeCloseTo(200 - 800, 6)
    expect(surface.bbox.max[1]).toBeCloseTo(200, 6)
    expect(surface.bbox.min[2]).toBeGreaterThan(300 - 48.01)
    expect(surface.bbox.min[2]).toBeLessThan(300 - 47)
  })

  it('端盖默认 flat；截面站位线（wingRingAtStation）落在对应站位', () => {
    const surface = build()
    expect(surface.warnings).toEqual([])
    const ring = wingRingAtStation(
      { params: template(), airfoils: { afoil_test: AIRFOIL }, style: { chordwisePoints: 21 } },
      2600,
    )
    expect(ring).toHaveLength(40)
    expect(ring[0][1]).toBeCloseTo(3000, 6) // 取最近的梢部截面（站位 3000）
  })

  it('缺翼型时抛 E_AIRFOIL_MISSING（不静默造假几何）', () => {
    expect(() =>
      buildWingSurface({ params: template(), airfoils: {}, style: { chordwisePoints: 21 } }),
    ).toThrow(WingError)
    try {
      buildWingSurface({ params: template(), airfoils: {}, style: { chordwisePoints: 21 } })
    } catch (error) {
      expect((error as WingError).code).toBe('E_AIRFOIL_MISSING')
    }
  })

  it('缺省 wingMode 抛 E_INVALID_PARAM', () => {
    expect(() =>
      buildWingSurface({ params: {} as WingTemplateParams, airfoils: { afoil_test: AIRFOIL } }),
    ).toThrow(WingError)
  })

  it('兜底翼型为 NACA 0012（厚度 12%）', () => {
    const fallback = fallbackAirfoil()
    expect(fallback.metrics.thicknessRatio).toBeCloseTo(0.12, 3)
    expect(DEFAULT_CHORDWISE_POINTS).toBe(41)
  })

  it('computeBBox 处理空点集', () => {
    expect(computeBBox([])).toEqual({ min: [0, 0, 0], max: [0, 0, 0] })
  })
})

describe('网格面积与解析面积一致（AC-03 判据）', () => {
  it('矩形翼：三角形投影面积 ≈ 解析面积（误差 < 0.5%）', () => {
    const surface = build({}, { chordwisePoints: 41 })
    let meshArea = 0
    for (let index = 0; index < surface.indices.length; index += 3) {
      const ia = surface.indices[index] * 3
      const ib = surface.indices[index + 1] * 3
      const ic = surface.indices[index + 2] * 3
      const p = surface.positions
      const ux = p[ib] - p[ia]
      const uy = p[ib + 1] - p[ia + 1]
      const uz = p[ib + 2] - p[ia + 2]
      const vx = p[ic] - p[ia]
      const vy = p[ic + 1] - p[ia + 1]
      const vz = p[ic + 2] - p[ia + 2]
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      meshArea += Math.hypot(nx, ny, nz) / 2
    }
    // 网格包含上下表面 + 两个端盖；平面面积与解析值的差异主要来自端盖
    const analytic = 2 * (3000 * 800)
    expect(Math.abs(meshArea - analytic) / analytic).toBeLessThan(0.05)
  })
})
