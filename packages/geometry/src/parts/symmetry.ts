/**
 * 布局关系：对称（mirror）与阵列（array）、共轴（coaxial）、倾转（tilt）的**纯几何**部分。
 *
 * 契约（01 D8 + §5.3 `Relation`、02 §5.5 `apply_layout_rule`）：
 * - 布局关系以**规则**保存，**不展开成多个独立副本**；这里只做"给定规则算出每个成员的
 *   `frame`"这一件纯函数活，不写文档、不改参数（写文档由 core 的命令负责）。
 * - 参数共享由 `linkPolicy` 表达（`instance` = 共享，`independent` = 不共享）；
 *   本文件只把结果与"哪些参数需要同步"一并给出，便于 core 一步写完。
 * - 镜像用 `R' = M·R·M`（`M = diag(-1,1,1)`）：`det(M·R·M) = det(R) = 1`，
 *   因此**仍是纯旋转、不含镜像**，不需要额外的 handedness 标记（这正是 AC-13 担心的坑）。
 */

import type { Mat3, Vec3 } from '../shared/math.js'
import {
  EPS_LENGTH_MM,
  addV3,
  eulerDegFromMat3,
  mat3FromAxisAngle,
  mat3FromEulerDeg,
  mat3Mul,
  mat3MulV3,
  mulV3,
  normalizeV3Or,
  subV3,
  toRadians
} from '../shared/math.js'
import type { GeometryIssue } from '../shared/issues.js'
import { issue } from '../shared/issues.js'

export interface PoseLike {
  position: Vec3
  rotationDeg: Vec3
  scale?: Vec3
}

export type MirrorPlane = 'yz'

export interface MirrorRuleLike {
  plane: MirrorPlane
  toleranceMm?: number
}

export type CircularArrayRuleLike = {
  layoutMode: 'circular'
  count: number
  radiusMm: number
  startAngleDeg: number
  center: Vec3
  axis: 'x' | 'y' | 'z'
  rotateMembers: boolean
}

export type LinearArrayRuleLike = {
  layoutMode: 'linear'
  count: number
  direction: Vec3
  spacingMm: number
  rotateMembers: false
}

export type ArrayRuleLike = CircularArrayRuleLike | LinearArrayRuleLike

export interface CoaxialRuleLike {
  spacingMm: number
  diametersMm?: [number, number]
  /**
   * 两个成员的旋向（下/上）。
   * 01 §5.3 写的是 `spinDirs?: ['cw','ccw']`，其语义是"两个分量各自取 cw 或 ccw"，
   * 不是"下必 cw、上必 ccw"；因此这里按 `[SpinDirValue, SpinDirValue]` 声明，
   * 既保留了"恰好两项"的约束，又允许 `['ccw','cw']` 这种合法的反桨组合。
   */
  spinDirs?: [SpinDirValue, SpinDirValue]
  stackAxis: 'z'
}

/** 旋向取值闭集。 */
export type SpinDirValue = 'cw' | 'ccw'

export interface TiltRuleLike {
  tiltAxis: Vec3
  pivotLocal: Vec3
  tiltAngleDeg: number
  neutralDeg: number
  minDeg: number
  maxDeg: number
  states?: { name: string; deg: number }[]
}

export type RelationKindLike = 'mirror' | 'array' | 'coaxial' | 'tilt'

export interface RelationLike {
  id: string
  kind: RelationKindLike
  memberIds: string[]
  rule: MirrorRuleLike | ArrayRuleLike | CoaxialRuleLike | TiltRuleLike
  linkPolicy: 'instance' | 'independent'
  detachedParams?: Record<string, string[]>
  plane?: MirrorPlane
}

export interface ExpandResult {
  /** 成员 id → 由规则算出的 `frame`（成员 0 即种子本身时也返回其原值）。 */
  poses: Record<string, PoseLike>
  /** 需要随规则一起写入的参数覆盖（例如共轴两侧旋向相反）。 */
  paramOverrides: Record<string, Record<string, string | number>>
  issues: GeometryIssue[]
}

// ───────────────────────────── 对称 ─────────────────────────────

/** 左右对称的镜像矩阵 `M = diag(−1, 1, 1)`（`plane='yz'`，法向为 X）。 */
const MIRROR_X: Mat3 = [
  [-1, 0, 0],
  [0, 1, 0],
  [0, 0, 1]
]

/** 左右对称（`plane='yz'`，法向为 X）。位置取反 X，姿态用 `R' = M·R·M`。 */
export function mirrorPose(pose: PoseLike, plane: MirrorPlane = 'yz'): PoseLike {
  if (plane !== 'yz') {
    // 首版只支持左右对称（01 §5.3 `Relation.plane?: 'yz'`）。
    return { position: [pose.position[0], pose.position[1], pose.position[2]], rotationDeg: [...pose.rotationDeg] }
  }
  const rotation = mat3FromEulerDeg(pose.rotationDeg)
  // det(M·R·M) = det(M)·det(R)·det(M) = det(R) = +1 → 结果仍是纯旋转，不含镜像。
  const mirrored = mat3Mul(mat3Mul(MIRROR_X, rotation), MIRROR_X)
  const out: PoseLike = {
    position: [-pose.position[0], pose.position[1], pose.position[2]],
    rotationDeg: eulerDegFromMat3(mirrored)
  }
  if (pose.scale) out.scale = [pose.scale[0], pose.scale[1], pose.scale[2]]
  return out
}

// ───────────────────────────── 阵列 ─────────────────────────────

function axisVector(axis: 'x' | 'y' | 'z'): Vec3 {
  if (axis === 'x') return [1, 0, 0]
  if (axis === 'y') return [0, 1, 0]
  return [0, 0, 1]
}

/** 环形阵列：绕 `axis` 在 `center` 处均布 `count` 个，半径 `radiusMm`。 */
export function circularArrayPoses(seed: PoseLike, rule: CircularArrayRuleLike): PoseLike[] {
  const count = Math.max(1, Math.round(rule.count))
  const out: PoseLike[] = []
  const axis = axisVector(rule.axis)
  for (let k = 0; k < count; k += 1) {
    const angleDeg = rule.startAngleDeg + (360 / count) * k
    const rotation = mat3FromAxisAngle(axis, toRadians(angleDeg))
    // 基准方向：+X（axis=z 时）之外的轴用 axis 自身作为旋转轴，半径在垂直平面内。
    const baseRadial: Vec3 = rule.axis === 'z' ? [rule.radiusMm, 0, 0] : rule.axis === 'y' ? [rule.radiusMm, 0, 0] : [0, rule.radiusMm, 0]
    const rotatedRadial = mat3MulV3(rotation, baseRadial)
    const position = addV3(rule.center, rotatedRadial)
    const rotationDeg = rule.rotateMembers
      ? eulerDegFromMat3(mat3Mul(rotation, mat3FromEulerDeg(seed.rotationDeg)))
      : ([...seed.rotationDeg] as Vec3)
    out.push({ position, rotationDeg })
  }
  return out
}

/** 线性阵列：沿 `direction` 以 `spacingMm` 递增。 */
export function linearArrayPoses(seed: PoseLike, rule: LinearArrayRuleLike): PoseLike[] {
  const count = Math.max(1, Math.round(rule.count))
  const direction = normalizeV3Or(rule.direction, [1, 0, 0])
  const out: PoseLike[] = []
  for (let k = 0; k < count; k += 1) {
    const offset = mulV3(direction, rule.spacingMm * k)
    out.push({
      position: addV3(seed.position, offset),
      rotationDeg: [seed.rotationDeg[0], seed.rotationDeg[1], seed.rotationDeg[2]]
    })
  }
  return out
}

// ───────────────────────────── 共轴 ─────────────────────────────

/** 共轴：恰 2 个成员，沿 `stackAxis='z'` 相距 `spacingMm`，旋向相反。 */
export function coaxialPoses(seed: PoseLike, rule: CoaxialRuleLike): PoseLike[] {
  const spacing = rule.spacingMm
  return [
    {
      position: [seed.position[0], seed.position[1], seed.position[2]],
      rotationDeg: [seed.rotationDeg[0], seed.rotationDeg[1], seed.rotationDeg[2]]
    },
    {
      position: [seed.position[0], seed.position[1], seed.position[2] + spacing],
      rotationDeg: [seed.rotationDeg[0], seed.rotationDeg[1], seed.rotationDeg[2]]
    }
  ]
}

// ───────────────────────────── 倾转 ─────────────────────────────

/**
 * 倾转：绕 `tiltAxis` 在 `pivotLocal` 处转 `angleDeg`（默认取规则里的 `tiltAngleDeg`）。
 * `angleDeg` 可由界面传入（会话层的 `tiltState`），但**设计姿态**只认 `rule.tiltAngleDeg`。
 */
export function tiltPose(pose: PoseLike, rule: TiltRuleLike, angleDeg?: number): PoseLike {
  const angle = angleDeg ?? rule.tiltAngleDeg
  const rotation = mat3FromAxisAngle(rule.tiltAxis, toRadians(angle))
  const relative = subV3(pose.position, rule.pivotLocal)
  const rotated = mat3MulV3(rotation, relative)
  return {
    position: addV3(rule.pivotLocal, rotated),
    rotationDeg: eulerDegFromMat3(mat3Mul(rotation, mat3FromEulerDeg(pose.rotationDeg)))
  }
}

// ───────────────────────────── 统一展开 ─────────────────────────────

/**
 * 按规则展开关系成员的 `frame`。
 *
 * 语义约定（与 core 的命令保持一致）：
 * - `memberIds[0]` 是**种子**，其 `frame` 由调用方给出（`seedPose`），不参与重算；
 * - 其余成员的位置由规则算出，规则**不依赖成员当前 frame**（否则撤销重放不稳定）。
 */
export function expandRelation(relation: RelationLike, seedPose: PoseLike): ExpandResult {
  const poses: Record<string, PoseLike> = {}
  const paramOverrides: Record<string, Record<string, string | number>> = {}
  const issues: GeometryIssue[] = []
  const members = relation.memberIds
  if (members.length === 0) {
    issues.push(issue('RELATION_MEMBER_MISSING', 'error', `relations/${relation.id}`, '关系没有成员'))
    return { poses, paramOverrides, issues }
  }
  const seedId = members[0] as string
  poses[seedId] = {
    position: [seedPose.position[0], seedPose.position[1], seedPose.position[2]],
    rotationDeg: [seedPose.rotationDeg[0], seedPose.rotationDeg[1], seedPose.rotationDeg[2]]
  }

  if (relation.kind === 'mirror') {
    const rule = relation.rule as MirrorRuleLike
    if (rule.plane !== 'yz') {
      issues.push(
        issue(
          'MIRROR_PLANE_UNSUPPORTED',
          'error',
          `relations/${relation.id}/rule/plane`,
          `首版只支持 plane='yz'（左右对称），收到 \`${String(rule.plane)}\``
        )
      )
      return { poses, paramOverrides, issues }
    }
    for (const memberId of members.slice(1)) {
      poses[memberId] = mirrorPose(seedPose, 'yz')
    }
    return { poses, paramOverrides, issues }
  }

  if (relation.kind === 'array') {
    const rule = relation.rule as ArrayRuleLike
    const count = Math.max(0, Math.round(rule.count))
    if (count < 2) {
      issues.push(
        issue('ARRAY_COUNT_INVALID', 'warning', `relations/${relation.id}/rule/count`, `阵列数量 ${rule.count} < 2，等价于单件`)
      )
    }
    const computed =
      rule.layoutMode === 'circular' ? circularArrayPoses(seedPose, rule) : linearArrayPoses(seedPose, rule)
    for (let i = 0; i < members.length; i += 1) {
      const memberId = members[i] as string
      const pose = computed[i]
      if (pose) poses[memberId] = pose
      else {
        issues.push(
          issue(
            'ARRAY_COUNT_INVALID',
            'warning',
            `relations/${relation.id}/memberIds[${i}]`,
            `阵列只算出 ${computed.length} 个位置，成员 ${memberId} 没有对应位置（count 与成员数不一致）`
          )
        )
      }
    }
    return { poses, paramOverrides, issues }
  }

  if (relation.kind === 'coaxial') {
    const rule = relation.rule as CoaxialRuleLike
    if (members.length !== 2) {
      issues.push(
        issue('RELATION_MEMBER_MISSING', 'error', `relations/${relation.id}`, `共轴关系必须恰好 2 个成员，收到 ${members.length}`)
      )
    }
    const computed = coaxialPoses(seedPose, rule)
    for (let i = 0; i < members.length; i += 1) {
      const memberId = members[i] as string
      const pose = computed[i]
      if (pose) poses[memberId] = pose
    }
    // 默认下桨 ccw、上桨 cw（反桨共轴的常见配置）；显式给出 spinDirs 时以规则为准。
    const defaultSpinDirs: [SpinDirValue, SpinDirValue] = ['ccw', 'cw']
    const spinDirs = rule.spinDirs ?? defaultSpinDirs
    if (members[0]) paramOverrides[members[0]] = { spinDir: spinDirs[0] }
    if (members[1]) paramOverrides[members[1]] = { spinDir: spinDirs[1] }
    return { poses, paramOverrides, issues }
  }

  // tilt
  const rule = relation.rule as TiltRuleLike
  const angle = Math.min(Math.max(rule.tiltAngleDeg, rule.minDeg), rule.maxDeg)
  for (const memberId of members) {
    poses[memberId] = memberId === seedId ? (poses[seedId] as PoseLike) : tiltPose(seedPose, rule, angle)
  }
  return { poses, paramOverrides, issues }
}

/** 某参数是否受关系共享（`instance` 且未在 `detachedParams` 白名单里）。 */
export function isParamShared(relation: RelationLike, memberId: string, param: string): boolean {
  if (relation.linkPolicy !== 'instance') return false
  const detached = relation.detachedParams?.[memberId]
  return !(detached && detached.includes(param))
}

/** 对称关系下需要同步、但**语义上要取反**的参数（旋向）。 */
export function mirroredParamOverrides(templateCategory: string): Record<string, string | number> {
  if (templateCategory === 'rot' || templateCategory === 'prop') return { spinDir: '__invert__' }
  return {}
}

export function invertSpinDir(value: string): string {
  return value === 'cw' ? 'ccw' : 'cw'
}

/** 两点距离（供 AC-04"机臂末端外移 150 mm"这类断言使用）。 */
export function poseDistance(a: PoseLike, b: PoseLike): number {
  const d = subV3(a.position, b.position)
  return Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2])
}

export const SYMMETRY_EPS_MM = EPS_LENGTH_MM
