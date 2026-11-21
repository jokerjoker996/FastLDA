/**
 * 角度符号黄金用例（01 §5.6.4 权威符号表的唯一实现点）。
 *
 * 这两条符号（上反绕 +X 为正、扭转/安装角"前缘上抬为正"= 绕 +Y 转 −角度）
 * 是"两套实现各自算对、拼起来却镜像/反向"的典型来源，因此必须有专门用例。
 */

import { describe, expect, it } from 'vitest'
import {
  DEG_TO_RAD,
  degToRad,
  dihedralDegToRotXRad,
  eulerDegToMat3,
  mat3Apply,
  normalizeDeg,
  pitchUpDegToRotYRad,
  radToDeg,
  rotateAboutAxis,
  rotateAboutX,
  rotateAboutY,
  rotateAboutZ,
  transformPoint,
} from '../../src/wing/angles'

const EPS = 1e-9

describe('上反符号（07 / 01 权威表）', () => {
  it('右翼上反 +5°：展向 (0,1,0) 绕 +X 转后 z 为正', () => {
    const rotated = rotateAboutX([0, 1, 0], dihedralDegToRotXRad(5))
    expect(rotated[1]).toBeCloseTo(Math.cos(5 * DEG_TO_RAD), 12)
    expect(rotated[2]).toBeCloseTo(Math.sin(5 * DEG_TO_RAD), 12)
    expect(rotated[2]).toBeGreaterThan(0)
  })

  it('上反 −5°：梢部 z 为负（下反）', () => {
    const rotated = rotateAboutX([0, 1, 0], dihedralDegToRotXRad(-5))
    expect(rotated[2]).toBeLessThan(0)
  })
})

describe('扭转/安装角符号（前缘上抬为正）', () => {
  it('前缘点 (c,0,0) 绕 +Y 转 −角度后 z 为正', () => {
    const chord = 800
    const rotated = rotateAboutY([chord, 0, 0], pitchUpDegToRotYRad(2))
    expect(rotated[2]).toBeCloseTo(chord * Math.sin(2 * DEG_TO_RAD), 9)
    expect(rotated[2]).toBeGreaterThan(0)
  })

  it('后缘点 (−c,0,0) 同时下沉（前后缘相对转动，不是整体平移）', () => {
    const chord = 800
    const te = rotateAboutY([-chord, 0, 0], pitchUpDegToRotYRad(2))
    expect(te[2]).toBeCloseTo(-chord * Math.sin(2 * DEG_TO_RAD), 9)
    expect(te[2]).toBeLessThan(0)
  })
})

describe('欧拉角顺序 R = Rz·Ry·Rx（01 D3）', () => {
  it('Rx(90°) 把 +Y 转到 +Z', () => {
    const rotated = mat3Apply(eulerDegToMat3([90, 0, 0]), [0, 1, 0])
    expect(rotated[0]).toBeCloseTo(0, 12)
    expect(rotated[1]).toBeCloseTo(0, 12)
    expect(rotated[2]).toBeCloseTo(1, 12)
  })

  it('Rz(90°) 把 +X 转到 +Y', () => {
    const rotated = mat3Apply(eulerDegToMat3([0, 0, 90]), [1, 0, 0])
    expect(rotated[0]).toBeCloseTo(0, 12)
    expect(rotated[1]).toBeCloseTo(1, 12)
    expect(rotated[2]).toBeCloseTo(0, 12)
  })

  it('Ry(90°) 把 +Z 转到 +X（倾转把推力从向上转到向前）', () => {
    const rotated = mat3Apply(eulerDegToMat3([0, 90, 0]), [0, 0, 1])
    expect(rotated[0]).toBeCloseTo(1, 12)
    expect(rotated[2]).toBeCloseTo(0, 12)
  })

  it('顺序不可交换：[90,90,0] 与 [0,90,90] 结果不同', () => {
    // 取 (0,1,0)（翼面展向轴）：它同时被 Rx 与 Rz 影响，才能暴露顺序差异。
    // 用 (1,0,0) 做探针是退化的——Rx 不动 +X，两种顺序都得到同一个向量。
    const first = mat3Apply(eulerDegToMat3([90, 90, 0]), [0, 1, 0])
    const second = mat3Apply(eulerDegToMat3([0, 90, 90]), [0, 1, 0])
    const distance = Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
    expect(distance).toBeGreaterThan(0.5)
    // 明确两种顺序的结果：Rz·Ry·Rx 先转 X 再转 Y 最后转 Z
    expect(first[0]).toBeCloseTo(1, 9) // Rz(0)·Ry(90)·Rx(90)·(0,1,0) = +X
    expect(second[0]).toBeCloseTo(-1, 9) // Rz(90)·Ry(90)·Rx(0)·(0,1,0) = −X
  })

  it('transformPoint = R·p + t', () => {
    const point = transformPoint([1, 0, 0], [0, 0, 90], [10, 20, 30])
    expect(point[0]).toBeCloseTo(10, 12)
    expect(point[1]).toBeCloseTo(21, 12)
    expect(point[2]).toBeCloseTo(30, 12)
  })
})

describe('任意轴旋转与工具函数', () => {
  it('绕 +Z 轴 90°：+X → +Y', () => {
    const rotated = rotateAboutAxis([1, 0, 0], [0, 0, 0], [0, 0, 1], 90)
    expect(rotated[0]).toBeCloseTo(0, 12)
    expect(rotated[1]).toBeCloseTo(1, 12)
  })

  it('绕非原点枢轴旋转保持枢轴不动', () => {
    const pivot: [number, number, number] = [1, 0, 0]
    const rotated = rotateAboutAxis([2, 0, 0], pivot, [0, 0, 1], 90)
    expect(rotated[0]).toBeCloseTo(1, 12)
    expect(rotated[1]).toBeCloseTo(1, 12)
    const pivoted = rotateAboutAxis(pivot, pivot, [0, 0, 1], 90)
    expect(pivoted[0]).toBeCloseTo(1, 12)
    expect(pivoted[1]).toBeCloseTo(0, 12)
  })

  it('归一化角度落在 (−180,180]', () => {
    expect(normalizeDeg(190)).toBeCloseTo(-170, 12)
    expect(normalizeDeg(-190)).toBeCloseTo(170, 12)
    expect(normalizeDeg(360)).toBeCloseTo(0, 12)
  })

  it('度弧度互换与常量一致', () => {
    expect(radToDeg(Math.PI)).toBeCloseTo(180, 12)
    expect(degToRad(180)).toBeCloseTo(Math.PI, 12)
    const roundTrip = rotateAboutZ([1, 0, 0], degToRad(90))
    expect(Math.abs(roundTrip[0])).toBeLessThan(EPS)
    expect(roundTrip[1]).toBeCloseTo(1, 12)
  })
})
