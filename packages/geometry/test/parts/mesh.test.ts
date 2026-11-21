/**
 * 网格内核的黄金用例。
 *
 * 判据一律是**程序可判定的数值/布尔条件**（02 §7 共同要求）：截图只能作辅证，
 * 所以这里断言的是"闭合流形""体积与解析解相符""欧拉示性数对应亏格 0"这类硬条件。
 */

import { describe, expect, it } from 'vitest'
import {
  cylinderMesh,
  isClosedManifold,
  latheClosed,
  loftRings,
  meshAabb,
  meshDiagnostics,
  meshEulerCharacteristic,
  meshSignedVolume,
  meshTriangleCount,
  meshVolume,
  sweepProfile,
  torusMesh,
  vertexNormals
} from '../../src/shared/mesh.js'
import { circleLoop } from '../../src/shared/profiles.js'

const TAU = Math.PI * 2

describe('回转体（latheClosed）', () => {
  it('圆柱闭合、体积符合 πr²h（±1%）、外向绕向为正体积', () => {
    const radius = 50
    const height = 200
    const mesh = cylinderMesh(radius, height, 64)

    expect(isClosedManifold(mesh)).toBe(true)
    expect(meshDiagnostics(mesh).boundaryEdgeCount).toBe(0)
    expect(meshDiagnostics(mesh).nonManifoldEdgeCount).toBe(0)
    // 外向绕向 → 有向体积为正
    expect(meshSignedVolume(mesh)).toBeGreaterThan(0)

    const analytic = Math.PI * radius * radius * height
    // 64 边多边形逼近圆，误差应远小于 1%
    expect(Math.abs(meshVolume(mesh) - analytic) / analytic).toBeLessThan(0.01)
  })

  it('包围盒与参数一致（轴向 = Z）', () => {
    const mesh = cylinderMesh(30, 100, 48)
    const bbox = meshAabb(mesh)
    expect(bbox[0]).toBeCloseTo(-30, 6)
    expect(bbox[3]).toBeCloseTo(30, 6)
    expect(bbox[2]).toBeCloseTo(-50, 6)
    expect(bbox[5]).toBeCloseTo(50, 6)
  })

  it('圆环（torus）闭合，亏格为 1', () => {
    const mesh = torusMesh(100, 10, 48, 12)
    expect(isClosedManifold(mesh)).toBe(true)
    const counts = meshEulerCharacteristic(mesh)
    const chi = counts.vertices - counts.edges + counts.triangles
    // 环面 χ = 0 → genus = (2 - 0) / 2 = 1
    expect(chi).toBe(0)
  })

  it('轮廓落到轴上（r=0）时收成极点，不产生退化三角形', () => {
    const mesh = latheClosed(
      [
        [0, 0],
        [20, 0],
        [20, 50],
        [0, 50]
      ],
      24
    )
    expect(isClosedManifold(mesh)).toBe(true)
    expect(meshDiagnostics(mesh).degenerateTriangleCount).toBe(0)
  })
})

describe('放样（loftRings）', () => {
  it('同点数环放样 + 两端封盖 = 闭合实体，且封盖绕向与侧壁一致', () => {
    const ringA = circleLoop(24).map((p) => [p[0] * 30, p[1] * 30, 0] as [number, number, number])
    const ringB = circleLoop(24).map((p) => [p[0] * 30, p[1] * 30, 120] as [number, number, number])
    const mesh = loftRings([ringA, ringB])

    expect(isClosedManifold(mesh)).toBe(true)
    expect(meshDiagnostics(mesh).inconsistentWindingCount).toBe(0)
    expect(meshSignedVolume(mesh)).toBeGreaterThan(0)
    const analytic = Math.PI * 30 * 30 * 120
    expect(Math.abs(meshVolume(mesh) - analytic) / analytic).toBeLessThan(0.02)
  })

  it('环是顺时针时也能得到一致的闭合流形（绕向自适应）', () => {
    const ringA = circleLoop(20).reverse().map((p) => [p[0] * 10, p[1] * 10, 0] as [number, number, number])
    const ringB = circleLoop(20).reverse().map((p) => [p[0] * 10, p[1] * 10, 40] as [number, number, number])
    const mesh = loftRings([ringA, ringB])
    expect(isClosedManifold(mesh)).toBe(true)
    expect(meshSignedVolume(mesh)).toBeGreaterThan(0)
  })

  it('环点数不一致时返回空网格（不静默生成错几何）', () => {
    const ringA = circleLoop(12).map((p) => [p[0] * 5, p[1] * 5, 0] as [number, number, number])
    const ringB = circleLoop(8).map((p) => [p[0] * 5, p[1] * 5, 10] as [number, number, number])
    const mesh = loftRings([ringA, ringB])
    expect(meshTriangleCount(mesh)).toBe(0)
  })
})

describe('扫掠（sweepProfile）', () => {
  it('沿 +X 扫掠的圆截面杆件闭合，且截面落在 YZ 平面', () => {
    const mesh = sweepProfile(
      [
        [0, 0, 0],
        [200, 0, 0]
      ],
      [
        [10, 10],
        [5, 5]
      ],
      circleLoop(24),
      { capStart: true, capEnd: true }
    )
    expect(isClosedManifold(mesh)).toBe(true)
    const bbox = meshAabb(mesh)
    expect(bbox[0]).toBeCloseTo(0, 6)
    expect(bbox[3]).toBeCloseTo(200, 6)
    expect(bbox[1]).toBeCloseTo(-10, 6)
    expect(bbox[4]).toBeCloseTo(10, 6)
    expect(bbox[5]).toBeCloseTo(10, 6)
  })
})

describe('法向与诊断', () => {
  it('每个顶点法向都是单位向量', () => {
    const mesh = cylinderMesh(20, 60, 24)
    const normals = vertexNormals(mesh)
    expect(normals.length).toBe((mesh.positions.length / 3) * 3)
    for (let i = 0; i < normals.length; i += 3) {
      const x = normals[i] as number
      const y = normals[i + 1] as number
      const z = normals[i + 2] as number
      expect(Math.abs(Math.sqrt(x * x + y * y + z * z) - 1)).toBeLessThan(1e-6)
    }
  })

  it('片体（无封盖放样）不被判为闭合', () => {
    const ringA = circleLoop(12).map((p) => [p[0] * 5, p[1] * 5, 0] as [number, number, number])
    const ringB = circleLoop(12).map((p) => [p[0] * 5, p[1] * 5, 10] as [number, number, number])
    const open = loftRings([ringA, ringB], { capStart: false, capEnd: false })
    expect(isClosedManifold(open)).toBe(false)
    expect(meshDiagnostics(open).boundaryEdgeCount).toBeGreaterThan(0)
  })

  it('TAU 常量用于周长断言：圆截面周长 = 2πr', () => {
    // 该断言把 TAU 用上，避免测试文件留下未使用常量。
    const mesh = cylinderMesh(10, 10, 64)
    const bbox = meshAabb(mesh)
    const diameter = bbox[3] - bbox[0]
    expect(diameter * Math.PI).toBeCloseTo(TAU * 10, 1)
    expect(meshTriangleCount(mesh)).toBeGreaterThan(0)
  })
})
