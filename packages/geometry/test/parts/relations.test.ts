/**
 * 对称 / 阵列 / 共轴 / 倾转 + 缩放校验用例（对应 02 §8 的 AC-07 / AC-13 / AC-15 / AC-16 的几何侧）。
 *
 * 重点：镜像必须**仍是纯旋转**（`R' = M·R·M`，行列式 +1），否则左右对称布局会悄悄互换，
 * 而视觉上"看起来对"——这是 01 D14 与 02 E2 都点名过的坑。
 */

import { describe, expect, it } from 'vitest'
import {
  circularArrayPoses,
  coaxialPoses,
  expandRelation,
  invertSpinDir,
  isParamShared,
  linearArrayPoses,
  mat3Det,
  mat3FromEulerDeg,
  mirrorPose,
  poseDistance,
  tiltPose,
  validateScale,
  type PoseLike,
  type RelationLike
} from '../../src/index.js'

describe('镜像', () => {
  it('位置取反 X，姿态仍是纯旋转（行列式 = +1）', () => {
    const mirrored = mirrorPose({ position: [100, 50, 30], rotationDeg: [10, 20, 30] })
    expect(mirrored.position).toEqual([-100, 50, 30])
    const determinant = mat3Det(mat3FromEulerDeg(mirrored.rotationDeg))
    expect(determinant).toBeCloseTo(1, 9)
  })

  it('镜像两次回到原位（对称是对合的）', () => {
    const original: PoseLike = { position: [120, -40, 25], rotationDeg: [15, -5, 40] }
    const twice = mirrorPose(mirrorPose(original))
    expect(twice.position[0]).toBeCloseTo(original.position[0], 9)
    expect(twice.position[1]).toBeCloseTo(original.position[1], 9)
    expect(twice.position[2]).toBeCloseTo(original.position[2], 9)
  })

  it('纯平移部件的镜像姿态不变；绕 Z 旋转的部件镜像后绕 Z 反向', () => {
    const translation = mirrorPose({ position: [10, 0, 0], rotationDeg: [0, 0, 0] })
    expect(translation.rotationDeg[0]).toBeCloseTo(0, 9)
    expect(translation.rotationDeg[1]).toBeCloseTo(0, 9)
    expect(translation.rotationDeg[2]).toBeCloseTo(0, 9)

    const yawed = mirrorPose({ position: [10, 0, 0], rotationDeg: [0, 0, 30] })
    expect(Math.abs(yawed.rotationDeg[2])).toBeCloseTo(30, 6)
    expect(Math.sign(yawed.rotationDeg[0])).toBeCloseTo(0, 6)
  })
})

describe('阵列', () => {
  it('环形阵列：count=4、radius=300 时四个点都在半径 300 上且角度均布', () => {
    const poses = circularArrayPoses(
      { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      {
        layoutMode: 'circular',
        count: 4,
        radiusMm: 300,
        startAngleDeg: 45,
        center: [0, 0, 0],
        axis: 'z',
        rotateMembers: true
      }
    )
    expect(poses.length).toBe(4)
    for (const pose of poses) {
      expect(Math.hypot(pose.position[0], pose.position[1])).toBeCloseTo(300, 6)
    }
    expect(poses[0]?.position[0]).toBeCloseTo(300 * Math.cos(Math.PI / 4), 6)
    expect(poses[0]?.position[1]).toBeCloseTo(300 * Math.sin(Math.PI / 4), 6)
    // 相邻成员相差 90°
    const a0 = Math.atan2(poses[0]?.position[1] ?? 0, poses[0]?.position[0] ?? 0)
    const a1 = Math.atan2(poses[1]?.position[1] ?? 0, poses[1]?.position[0] ?? 0)
    expect(((a1 - a0) * 180) / Math.PI).toBeCloseTo(90, 6)
  })

  it('线性阵列沿方向按间距递增', () => {
    const poses = linearArrayPoses(
      { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      { layoutMode: 'linear', count: 3, direction: [0, 1, 0], spacingMm: 120, rotateMembers: false }
    )
    expect(poses.map((p) => p.position[1])).toEqual([0, 120, 240])
  })
})

describe('共轴', () => {
  it('两件沿 Z 相距 spacingMm，旋向相反', () => {
    const poses = coaxialPoses({ position: [0, 0, 0], rotationDeg: [0, 0, 0] }, { spacingMm: 200, stackAxis: 'z' })
    expect(poses.length).toBe(2)
    expect(poses[1]?.position[2]).toBeCloseTo(200, 9)
    expect(invertSpinDir('ccw')).toBe('cw')
    expect(invertSpinDir('cw')).toBe('ccw')
  })
})

describe('倾转', () => {
  it('绕 Z 轴转 90°：位置绕枢轴旋转，姿态角累加', () => {
    const pose = tiltPose(
      { position: [100, 0, 0], rotationDeg: [0, 0, 0] },
      { tiltAxis: [0, 0, 1], pivotLocal: [0, 0, 0], tiltAngleDeg: 90, neutralDeg: 0, minDeg: -20, maxDeg: 100 }
    )
    expect(pose.position[0]).toBeCloseTo(0, 6)
    expect(pose.position[1]).toBeCloseTo(100, 6)
    expect(Math.abs(pose.rotationDeg[2])).toBeCloseTo(90, 6)
  })
})

describe('关系展开', () => {
  it('mirror 关系的第二个成员 = 种子的镜像', () => {
    const relation: RelationLike = {
      id: 'rel_1',
      kind: 'mirror',
      memberIds: ['arm_1', 'arm_2'],
      rule: { plane: 'yz' },
      linkPolicy: 'instance'
    }
    const result = expandRelation(relation, { position: [400, 0, 0], rotationDeg: [0, 0, 0] })
    expect(result.issues).toEqual([])
    expect(result.poses['arm_2']?.position).toEqual([-400, 0, 0])
    expect(poseDistance(result.poses['arm_1']!, result.poses['arm_2']!)).toBeCloseTo(800, 6)
  })

  it('共轴关系把旋向写成相反（参数覆盖随规则一起返回）', () => {
    const relation: RelationLike = {
      id: 'rel_2',
      kind: 'coaxial',
      memberIds: ['rot_low', 'rot_up'],
      rule: { spacingMm: 250, stackAxis: 'z' },
      linkPolicy: 'instance'
    }
    const result = expandRelation(relation, { position: [0, 0, 0], rotationDeg: [0, 0, 0] })
    expect(result.paramOverrides['rot_low']?.['spinDir']).toBe('ccw')
    expect(result.paramOverrides['rot_up']?.['spinDir']).toBe('cw')
  })

  it('不支持的镜像平面被显式拒绝，而不是默默按 yz 处理', () => {
    const relation = {
      id: 'rel_3',
      kind: 'mirror' as const,
      memberIds: ['a', 'b'],
      rule: { plane: 'xz' as never },
      linkPolicy: 'instance' as const
    }
    const result = expandRelation(relation, { position: [1, 2, 3], rotationDeg: [0, 0, 0] })
    expect(result.issues.map((i) => i.code)).toContain('MIRROR_PLANE_UNSUPPORTED')
  })

  it('阵列成员数与 count 不一致时给出警告', () => {
    const relation: RelationLike = {
      id: 'rel_4',
      kind: 'array',
      memberIds: ['a', 'b', 'c', 'd'],
      rule: { layoutMode: 'linear', count: 2, direction: [1, 0, 0], spacingMm: 100, rotateMembers: false },
      linkPolicy: 'instance'
    }
    const result = expandRelation(relation, { position: [0, 0, 0], rotationDeg: [0, 0, 0] })
    expect(result.issues.map((i) => i.code)).toContain('ARRAY_COUNT_INVALID')
  })

  it('参数共享策略：instance 共享，independent 不共享，detachedParams 可豁免', () => {
    const base: RelationLike = {
      id: 'rel_5',
      kind: 'mirror',
      memberIds: ['a', 'b'],
      rule: { plane: 'yz' },
      linkPolicy: 'instance',
      detachedParams: { b: ['diameter'] }
    }
    expect(isParamShared(base, 'a', 'diameter')).toBe(true)
    expect(isParamShared(base, 'b', 'diameter')).toBe(false)
    expect(isParamShared({ ...base, linkPolicy: 'independent' }, 'a', 'diameter')).toBe(false)
  })
})

describe('AC-07 非等比缩放拒绝（02 §5.7）', () => {
  it('旋翼非等比缩放 → NON_UNIFORM_SCALE_FORBIDDEN', () => {
    const issues = validateScale('rot', [2, 1, 1])
    expect(issues.map((i) => i.code)).toContain('NON_UNIFORM_SCALE_FORBIDDEN')
    expect(issues[0]?.severity).toBe('error')
  })

  it('机臂非等比缩放 → NON_UNIFORM_SCALE_USE_PARAMETERS 并给出应改的参数', () => {
    const issues = validateScale('arm', [1, 2, 1])
    expect(issues.map((i) => i.code)).toContain('NON_UNIFORM_SCALE_USE_PARAMETERS')
    expect(issues[0]?.detail).toContain('tip')
  })

  it('导入资产只允许等比 → SCALE_NON_UNIFORM_ASSET', () => {
    const issues = validateScale('body', [2, 1, 1], { hasAssetOverride: true })
    expect(issues.map((i) => i.code)).toContain('SCALE_NON_UNIFORM_ASSET')
  })

  it('0/负数/NaN/超范围分别给不同错误码', () => {
    expect(validateScale('rot', [0, 0, 0]).map((i) => i.code)).toContain('SCALE_NON_POSITIVE')
    expect(validateScale('rot', [Number.NaN, 1, 1]).map((i) => i.code)).toContain('SCALE_NON_POSITIVE')
    expect(validateScale('rot', [2000, 2000, 2000]).map((i) => i.code)).toContain('SCALE_OUT_OF_RANGE')
  })

  it('等比缩放不报错，但**参数化部件**必须给 W_SCHEMA_FRAME_SCALE 警告（I16）', () => {
    // 规格变更（与 05 的守卫对齐，2026-11-20）：等比缩放**不再静默通过**。
    // 理由不是风格：05 的世界盒/锚点自检有意忽略 frame.scale，而几何按 params 精确重建；
    // 参数化部件带 scale 会让两边尺寸矛盾 → CHK-BBOX-00 / CHK-ORIGIN-00 误报成"数据错"。
    const issues = validateScale('rot', [1.5, 1.5, 1.5])
    expect(issues.map((i) => i.code)).toEqual(['W_SCHEMA_FRAME_SCALE'])
    expect(issues[0]?.severity).toBe('warning')

    // 显式声明"参数化"时同样只给警告（不是错误，事务不被阻断）
    expect(validateScale('arm', [2, 2, 2], { parameterised: true }).map((i) => i.code)).toEqual([
      'W_SCHEMA_FRAME_SCALE'
    ])

    // scale = 1（或省略）是恒等变换，不产生任何噪声
    expect(validateScale('rot', [1, 1, 1])).toEqual([])
    expect(validateScale('rot', undefined)).toEqual([])
  })

  it('导入资产（非参数化）等比缩放不报警告；显式 parameterised=false 同理', () => {
    expect(validateScale('body', [1.5, 1.5, 1.5], { hasAssetOverride: true })).toEqual([])
    expect(validateScale('body', [1.5, 1.5, 1.5], { parameterised: false })).toEqual([])
  })
})
