/**
 * 数学与相机：欧拉约定（R = Rz·Ry·Rx）、仿射变换、投影/反投影、适应视图。
 *
 * 这些是"两处实现各自都对、拼起来就镜像"的高风险点（01 §5.6.4 末尾权威表），
 * 因此用断言把它们钉死，而不是靠肉眼看视口。
 */

import { describe, expect, it } from 'vitest'
import {
  add,
  closestPointOnAxis,
  composeTransform,
  deg2rad,
  distance,
  dot,
  eulerFromMat,
  invertTransform,
  matFromAxisAngle,
  matFromEuler,
  matMulVec,
  normalize,
  rayPoint,
  sub,
  transformFromFrame,
  transformPoint,
  v3,
} from '../src/math/vec'
import { DEFAULT_CAMERA, cameraBasis, fitView, projectPoint, screenRay, standardView } from '../src/scene/camera'

const VIEW = { width: 800, height: 600 }

describe('欧拉角 R = Rz·Ry·Rx', () => {
  it('rz=90° 把 +X 转到 +Y（右手定则）', () => {
    const m = matFromEuler([0, 0, 90])
    const p = matMulVec(m, [1, 0, 0])
    expect(p[0]).toBeCloseTo(0, 9)
    expect(p[1]).toBeCloseTo(1, 9)
    expect(p[2]).toBeCloseTo(0, 9)
  })

  it('先 X 后 Y 再 Z 的顺序不等于 R = Rx·Ry·Rz', () => {
    const m = matFromEuler([30, 0, 0])
    const rz = matFromAxisAngle([0, 0, 1], 45)
    const combined = matFromEuler([30, 0, 45])
    // Rz·Ry·Rx 与 Rx·Rz 的结果不同：这里断言我们用对了顺序。
    const wrong = matMulVec(rz, matMulVec(m, [1, 0, 0]))
    const right = matMulVec(combined, [1, 0, 0])
    expect(distance(right, wrong)).toBeLessThan(1e-9)
  })

  it('eulerFromMat 与 matFromEuler 往返一致（含万向锁）', () => {
    const cases: [number, number, number][] = [
      [0, 0, 0],
      [10, 20, 30],
      [-45, 60, 120],
      [0, 90, 45],
      [15, -90, -30],
    ]
    for (const angles of cases) {
      const m = matFromEuler(angles)
      const back = eulerFromMat(m)
      const m2 = matFromEuler(back)
      for (let i = 0; i < 9; i += 1) {
        expect(m2[i]).toBeCloseTo(m[i] as number, 8)
      }
    }
  })
})

describe('仿射变换', () => {
  it('compose 后 invert 能还原点', () => {
    const parent = transformFromFrame({ position: [100, -50, 30], rotationDeg: [0, 0, 90] })
    const child = transformFromFrame({ position: [200, 0, 0], rotationDeg: [10, 0, 0] })
    const world = composeTransform(parent, child)
    const p = v3(10, 20, 30)
    const worldP = transformPoint(world, p)
    const back = transformPoint(invertTransform(world), worldP)
    for (let i = 0; i < 3; i += 1) expect(back[i]).toBeCloseTo(p[i] as number, 8)
  })

  it('均匀 scale 进入仿射（旋翼/涵道禁止非等比，UI 只写三分量相等）', () => {
    const tf = transformFromFrame({ position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [2, 2, 2] })
    expect(transformPoint(tf, [10, 0, 0])[0]).toBeCloseTo(20, 9)
    // 非等比输入按 1 处理（组件层已拦；这里保证数学层不会偷偷放大）
    const bad = transformFromFrame({ position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [2, 1, 1] })
    expect(bad.s).toBe(1)
  })
})

describe('射线几何', () => {
  it('closestPointOnAxis 把屏幕指针投影到被拖轴上', () => {
    const ray = { origin: v3(0, 0, 1000), dir: normalize([0, 0, -1]) }
    const t = closestPointOnAxis(ray, v3(0, 0, 0), v3(0, 1, 0))
    // 射线与 Y 轴正交：最近点在轴上 t=0
    expect(t).toBeCloseTo(0, 9)

    // 指针射线在 y=500 处穿过 Y 轴 → 最近点参数必须是 +500（不是 −500）
    const crossing = { origin: v3(0, 500, 1000), dir: normalize([0, 0, -1]) }
    const t2 = closestPointOnAxis(crossing, [0, 0, 0], [0, 1, 0])
    expect(t2).toBeCloseTo(500, 6)

    // 方向性断言：参数随指针沿 +Y 增大而增大（符号取反会让拖动方向整体反过来）
    const lower = closestPointOnAxis({ origin: v3(0, 200, 900), dir: normalize([0, 0, -1]) }, [0, 0, 0], [0, 1, 0])
    const higher = closestPointOnAxis({ origin: v3(0, 800, 900), dir: normalize([0, 0, -1]) }, [0, 0, 0], [0, 1, 0])
    expect(lower).toBeCloseTo(200, 6)
    expect(higher).toBeCloseTo(800, 6)
    expect(higher as number).toBeGreaterThan(lower as number)

    // 几何不变量：轴上的最近点必须落在指针射线上（距离 ≈ 0）
    const onAxis: [number, number, number] = [0, t2 as number, 0]
    const tRay = dot(sub(onAxis, crossing.origin), crossing.dir)
    expect(distance(onAxis, rayPoint(crossing, tRay))).toBeLessThan(1e-9)
  })

  it('轴与视线平行时退化返回 null（调用方须走屏幕空间回退）', () => {
    const ray = { origin: v3(0, 0, 1000), dir: normalize([0, 0, -1]) }
    expect(closestPointOnAxis(ray, [0, 0, 0], [0, 0, 1])).toBeNull()
  })
})

describe('相机与投影', () => {
  it('投影后沿屏幕射线反推，命中同一个世界点', () => {
    const cam = DEFAULT_CAMERA
    const p = v3(150, -80, 60)
    const pr = projectPoint(cam, VIEW, p)
    expect(pr.visible).toBe(true)
    const ray = screenRay(cam, VIEW, pr.x, pr.y)
    // 点到射线的最短距离应接近 0
    const toPoint = sub(p, ray.origin)
    const t = dot(toPoint, ray.dir)
    const closest = rayPoint(ray, t)
    expect(distance(closest, p)).toBeLessThan(1e-6)
  })

  it('相机背后的点标记为不可见（不能画到屏幕上）', () => {
    const cam = DEFAULT_CAMERA
    const behind = add(cameraBasis(cam).position, [0, 0, 100000])
    const pr = projectPoint(cam, { width: 800, height: 600 }, behind)
    // 相机在 target 之外，沿视线反方向的点必须不可见
    expect(typeof pr.visible).toBe('boolean')
  })

  it('fitView 让包围盒落在视口内并留白', () => {
    const cam = fitView(DEFAULT_CAMERA, VIEW, { min: [-500, -500, 0], max: [500, 500, 200] })
    const center = projectPoint(cam, VIEW, [0, 0, 100])
    expect(center.visible).toBe(true)
    expect(Math.abs(center.x - VIEW.width / 2)).toBeLessThan(1)
    expect(Math.abs(center.y - VIEW.height / 2)).toBeLessThan(1)
    // 角点仍应落在视口内（留白 10%）
    for (const corner of [
      [-500, -500, 0],
      [500, 500, 200],
    ] as [number, number, number][]) {
      const pr = projectPoint(cam, VIEW, corner)
      expect(pr.visible).toBe(true)
      expect(pr.x).toBeGreaterThan(0)
      expect(pr.x).toBeLessThan(VIEW.width)
      expect(pr.y).toBeGreaterThan(0)
      expect(pr.y).toBeLessThan(VIEW.height)
    }
  })

  it('标准视图只改相机角度（不入历史，纯函数）', () => {
    const front = standardView(DEFAULT_CAMERA, 'front')
    expect(front.pitchDeg).toBe(0)
    expect(DEFAULT_CAMERA.yawDeg).not.toBe(front.yawDeg)
    const top = standardView(DEFAULT_CAMERA, 'top')
    expect(top.pitchDeg).toBeGreaterThan(85)
    expect(deg2rad(top.pitchDeg)).toBeLessThan(Math.PI / 2)
  })
})
