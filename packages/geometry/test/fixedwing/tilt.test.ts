/**
 * 倾转与站位安装用例（07 §5.1.4 / §7.3 E3 / AC-04）。
 *
 * 核心不变量：切换倾转角时，组内成员**刚性旋转**——两两距离不变、
 * 成员自身 `frame`/`params` 不被写入。
 */

import { describe, expect, it } from 'vitest'
import {
  checkTiltRigidity,
  clampTiltAngle,
  computeTiltedMemberFrame,
  computeTiltedMemberFrames,
  frameMat3,
  mat3ToEulerDeg,
  tiltAngleOfState,
  tiltRotation,
  tiltUnitZ,
  wingChordAt,
  wingStationFrame,
  withTiltAngle,
} from '../../src/fixedwing/tilt'
import { DEFAULT_TILT_RULE } from '../../src/fixedwing/types'
import type { FrameLocal } from '../../src/fixedwing/types'
import type { WingTemplateParams } from '../../src/wing/types'

const DEG = Math.PI / 180
const IDENTITY_PARENT: FrameLocal = { position: [0, 0, 0], rotationDeg: [0, 0, 0] }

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

describe('倾转旋转的符号与限位', () => {
  it('绕 +Y 正转 90°：局部 +Z（悬停推力向上）→ +X（巡航推力向前）', () => {
    const { matrix } = tiltRotation(DEFAULT_TILT_RULE, 90)
    const thrust = [matrix[0][2], matrix[1][2], matrix[2][2]]
    expect(thrust[0]).toBeCloseTo(1, 9)
    expect(thrust[1]).toBeCloseTo(0, 9)
    expect(thrust[2]).toBeCloseTo(0, 9)
  })

  it('tiltUnitZ 在 0° / 90° 分别给出 +Z / +X', () => {
    const hover = tiltUnitZ(IDENTITY_PARENT, DEFAULT_TILT_RULE, 0)
    expect(hover[2]).toBeCloseTo(1, 9)
    const cruise = tiltUnitZ(IDENTITY_PARENT, DEFAULT_TILT_RULE, 90)
    expect(cruise[0]).toBeCloseTo(1, 9)
  })

  it('命名状态：hover 0°、cruise 90°；未知状态回退当前角', () => {
    expect(tiltAngleOfState(DEFAULT_TILT_RULE, 'hover')).toBe(0)
    expect(tiltAngleOfState(DEFAULT_TILT_RULE, 'cruise')).toBe(90)
    expect(tiltAngleOfState(DEFAULT_TILT_RULE, 'nope')).toBe(DEFAULT_TILT_RULE.tiltAngleDeg)
  })

  it('限位夹紧且不修改入参', () => {
    expect(clampTiltAngle(DEFAULT_TILT_RULE, 120)).toBe(90)
    expect(clampTiltAngle(DEFAULT_TILT_RULE, -20)).toBe(0)
    const updated = withTiltAngle(DEFAULT_TILT_RULE, 45)
    expect(updated.tiltAngleDeg).toBe(45)
    expect(DEFAULT_TILT_RULE.tiltAngleDeg).toBe(0)
  })
})

describe('成员刚性旋转（E3 判据）', () => {
  const members: Record<string, FrameLocal> = {
    wing: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    rotorA: { position: [0, 1200, 120], rotationDeg: [0, 0, 0] },
    rotorB: { position: [0, 2600, 120], rotationDeg: [0, 0, 0] },
  }

  it('两两距离在状态切换后不变（刚性）', () => {
    const result = checkTiltRigidity(IDENTITY_PARENT, DEFAULT_TILT_RULE, members, 0, 90)
    expect(result.ok).toBe(true)
    expect(result.maxDeviation).toBeLessThan(1e-6)
  })

  it('成员自身 frame 不被写入（参数快照前后一致）', () => {
    const snapshot = JSON.parse(JSON.stringify(members)) as Record<string, FrameLocal>
    computeTiltedMemberFrames(IDENTITY_PARENT, DEFAULT_TILT_RULE, members, 70)
    expect(members).toEqual(snapshot)
  })

  it('绕倾转父级枢轴旋转：枢轴上的点不动', () => {
    const rule = { ...DEFAULT_TILT_RULE, pivotLocal: [0, 0, 150] as [number, number, number] }
    const frame = computeTiltedMemberFrame(IDENTITY_PARENT, rule, {
      position: [0, 0, 150],
      rotationDeg: [0, 0, 0],
    }, 90)
    expect(frame.position[0]).toBeCloseTo(0, 9)
    expect(frame.position[1]).toBeCloseTo(0, 9)
    expect(frame.position[2]).toBeCloseTo(150, 9)
  })

  it('成员位置按右手定则旋转（+Y 轴 90°：+X → −Z）', () => {
    const frame = computeTiltedMemberFrame(IDENTITY_PARENT, DEFAULT_TILT_RULE, {
      position: [1, 0, 0],
      rotationDeg: [0, 0, 0],
    }, 90)
    expect(frame.position[0]).toBeCloseTo(0, 9)
    expect(frame.position[2]).toBeCloseTo(-1, 9)
  })

  it('倾转父级自身的 frame 参与叠加', () => {
    const parent: FrameLocal = { position: [100, 0, 0], rotationDeg: [0, 0, 90] }
    const frame = computeTiltedMemberFrame(parent, DEFAULT_TILT_RULE, {
      position: [1, 0, 0],
      rotationDeg: [0, 0, 0],
    }, 90)
    // 成员先绕 Y 转 90 → (0,0,−1)，再被父级 Rz(90) 旋转 → (0,0,−1)（绕 Z 不变），最后平移
    expect(frame.position[0]).toBeCloseTo(100, 9)
    expect(frame.position[1]).toBeCloseTo(0, 9)
    expect(frame.position[2]).toBeCloseTo(-1, 9)
  })
})

describe('欧拉角分解（与 Rz·Ry·Rx 一致）', () => {
  it('矩阵 → 欧拉 → 矩阵 往返一致', () => {
    const rotation = [10, 20, 30] as [number, number, number]
    const matrix = frameMat3({ position: [0, 0, 0], rotationDeg: rotation })
    const back = mat3ToEulerDeg(matrix)
    const remade = frameMat3({ position: [0, 0, 0], rotationDeg: back })
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        expect(remade[row][col]).toBeCloseTo(matrix[row][col], 8)
      }
    }
  })
})

describe('机翼展向站位安装（07 §5.4）', () => {
  it('无上反等弦翼：位置 = 前缘 + 弦向偏移', () => {
    const frame = wingStationFrame(template(), { stationMm: 1500, chordFraction: 0.5 })
    expect(frame.position[0]).toBeCloseTo(-400, 6)
    expect(frame.position[1]).toBeCloseTo(1500, 6)
    expect(frame.position[2]).toBeCloseTo(0, 6)
    expect(frame.rotationDeg[0]).toBeCloseTo(0, 6)
  })

  it('上反翼：站位处高度与截面倾角随之变化', () => {
    const frame = wingStationFrame(template({ dihedralDeg: 5 }), {
      stationMm: 1500,
      chordFraction: 0.25,
    })
    expect(frame.position[2]).toBeCloseTo(1500 * Math.tan(5 * DEG), 4)
    expect(frame.rotationDeg[0]).toBeCloseTo(5, 6)
  })

  it('弦向位置被夹紧到 [0,1]', () => {
    const rear = wingStationFrame(template(), { stationMm: 1000, chordFraction: 3 })
    expect(rear.position[0]).toBeCloseTo(-800, 6)
    const front = wingStationFrame(template(), { stationMm: 1000, chordFraction: -2 })
    expect(front.position[0]).toBeCloseTo(0, 6)
  })

  it('站位超出展长时夹紧到梢部', () => {
    const frame = wingStationFrame(template(), { stationMm: 9000, chordFraction: 0.25 })
    expect(frame.position[1]).toBeCloseTo(3000, 6)
  })

  it('法向偏移沿截面法向（上反后不再纯 +Z）', () => {
    const frame = wingStationFrame(template({ dihedralDeg: 5 }), {
      stationMm: 3000,
      chordFraction: 0,
      normalOffsetMm: 100,
    })
    expect(frame.position[2]).toBeCloseTo(3000 * Math.tan(5 * DEG) + 100 * Math.cos(5 * DEG), 3)
    expect(frame.position[1]).toBeCloseTo(3000 - 100 * Math.sin(5 * DEG), 3)
  })

  it('wingChordAt 线性插值弦长', () => {
    expect(wingChordAt(template({ tipChord: 400 }), 1500)).toBeCloseTo(600, 6)
    expect(wingChordAt(template({ tipChord: 400 }), 0)).toBeCloseTo(800, 6)
    expect(wingChordAt(template({ tipChord: 400 }), 3000)).toBeCloseTo(400, 6)
  })
})
