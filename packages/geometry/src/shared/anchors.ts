/**
 * 安装点 / 锚点。
 *
 * 契约要点（02 R4 + 01 D6）：
 * - 锚点是**语义与吸附目标**，不是位置求解器：部件实际位置只由 `frame` 决定，
 *   "对齐到锚点"是一次操作（提交时把算出的 `frame` 写进文档）。
 * - 结构统一为 `{ position, direction, role }`：`position` 与 `direction` 缺一不可
 *   （旋翼/电机/涵道必须带 `direction`，机臂必须带两端锚点）。
 * - **安装点不得用包围盒中心代替**：缺失锚点 → 部件标"未绑定"，不得静默通过。
 *
 * 与 01 `PartAsset.anchors` 的关系：01 草案为 `Record<string, Vec3>`；本包按 02 §5.1
 * 表 5-1 输出**对象形式**（超集，向后兼容 Vec3），并提供 `anchorPositions()` 把
 * 同一份数据降级成 `Record<string, Vec3>` 供仍用旧形状的消费方使用。
 */

import type { FramePose, Vec3 } from './math.js'
import { EPS_LENGTH_MM, normalizeV3, transformDirection, transformPoint } from './math.js'
import type { GeometryIssue } from './issues.js'
import { issue } from './issues.js'

export type AnchorRole =
  | 'parent_mount'
  | 'rotation_axis'
  | 'disc_plane_normal'
  | 'child_mount'
  | 'exit_normal'
  | 'deck_normal'
  | 'span'
  | 'chord'
  | 'attachment_normal'
  | 'nose'
  | 'tail'

export interface Anchor {
  /** 部件局部坐标系下的位置，mm。 */
  position: Vec3
  /** 单位方向：语义见各模板的锚点表（02 表 6-2）。 */
  direction: Vec3
  role: AnchorRole
}

export interface AnchorWorld {
  position: Vec3
  direction: Vec3
  role: AnchorRole
}

export type AnchorSet = Record<string, Anchor>

export function anchor(position: Vec3, direction: Vec3, role: AnchorRole): Anchor {
  return { position, direction, role }
}

/** 把对象形式降级为 01 草案的 `Record<string, Vec3>`（只丢方向，不丢位置）。 */
export function anchorPositions(anchors: AnchorSet): Record<string, Vec3> {
  const out: Record<string, Vec3> = {}
  for (const [name, value] of Object.entries(anchors)) {
    out[name] = [value.position[0], value.position[1], value.position[2]]
  }
  return out
}

/**
 * 宽松归一化：接受三种历史形状
 * 1. `{position, direction, role}`（本包正式形状）；
 * 2. `{position, direction}`（缺 role，按名字补）；
 * 3. `[x, y, z]`（01 草案形状，方向回退为 `+Z` 并记一条 warning 由上层决定）。
 */
export interface RawAnchorLike {
  position?: Vec3 | number[]
  direction?: Vec3 | number[]
  role?: string
  [key: string]: unknown
}

export function normalizeAnchor(raw: unknown, fallbackRole: AnchorRole = 'parent_mount'): Anchor | null {
  if (Array.isArray(raw)) {
    const vec = toVec3(raw)
    if (!vec) return null
    return { position: vec, direction: [0, 0, 1], role: fallbackRole }
  }
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    const position = toVec3(record['position'])
    if (!position) return null
    const direction = toVec3(record['direction']) ?? [0, 0, 1]
    const role = typeof record['role'] === 'string' ? (record['role'] as AnchorRole) : fallbackRole
    return { position, direction, role }
  }
  return null
}

export function toVec3(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length < 3) return null
  const x = raw[0]
  const y = raw[1]
  const z = raw[2]
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  return [x, y, z]
}

export interface RequiredAnchorSpec {
  name: string
  role: AnchorRole
  /** `true` 时缺该锚点即视为"未绑定"（error）；`false` 只给 warning。 */
  strict: boolean
}

/** 校验锚点集合：缺项、方向退化都要报出来，且区分严格/非严格。 */
export function validateAnchors(
  anchors: AnchorSet,
  required: readonly RequiredAnchorSpec[],
  locatorPrefix = 'anchors'
): GeometryIssue[] {
  const issues: GeometryIssue[] = []
  for (const spec of required) {
    const found = anchors[spec.name]
    if (!found) {
      issues.push(
        issue(
          'ANCHOR_MISSING',
          spec.strict ? 'error' : 'warning',
          `${locatorPrefix}/${spec.name}`,
          `缺少必需锚点 \`${spec.name}\`（role=${spec.role}）：部件应标为"未绑定"而不是静默通过`
        )
      )
      continue
    }
    if (!normalizeV3(found.direction) || lengthOf(found.direction) <= EPS_LENGTH_MM) {
      issues.push(
        issue(
          'ANCHOR_DIRECTION_DEGENERATE',
          'error',
          `${locatorPrefix}/${spec.name}/direction`,
          `锚点 \`${spec.name}\` 的方向是零向量，无法表达转轴/贴附法向`
        )
      )
    }
  }
  return issues
}

function lengthOf(v: Vec3): number {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
}

/** 把锚点变换到父级/世界坐标系（用于"对齐到锚点"命令与 05 的检查）。 */
export function anchorToWorld(anchorValue: Anchor, pose: FramePose): AnchorWorld {
  return {
    position: transformPoint(pose, anchorValue.position),
    direction: transformDirection(pose, anchorValue.direction),
    role: anchorValue.role
  }
}

/**
 * "对齐到锚点"的核心算式：求一个 `frame`，使本部件的 `ownAnchor.position` 落到
 * 父级锚点位置上，且 `ownAnchor.direction` 与父级锚点方向共线同向。
 *
 * 注意：这不是持续约束（01 D6），只是一次性把结果写成 `frame`。
 * 返回的 pose 是**相对父级**的，调用方直接写进 `Component.frame`。
 */
export function poseAligningAnchors(
  ownAnchor: Anchor,
  parentAnchorWorld: AnchorWorld
): { position: Vec3; rotationDeg: Vec3; rotationError: number } {
  const ownDir = normalizeV3(ownAnchor.direction) ?? [0, 0, 1]
  const parentDir = normalizeV3(parentAnchorWorld.direction) ?? [0, 0, 1]
  const rotation = mat3FromTo(ownDir, parentDir)
  const rotatedOwnPosition = mat3Apply(rotation, ownAnchor.position)
  const position: Vec3 = [
    parentAnchorWorld.position[0] - rotatedOwnPosition[0],
    parentAnchorWorld.position[1] - rotatedOwnPosition[1],
    parentAnchorWorld.position[2] - rotatedOwnPosition[2]
  ]
  const rotationDeg = eulerFromMat3Safe(rotation)
  const alignedDir = mat3Apply(rotation, ownDir)
  const rotationError = Math.acos(Math.max(-1, Math.min(1, dot(alignedDir, parentDir))))
  return { position, rotationDeg, rotationError }
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function mat3Apply(m: readonly [Vec3, Vec3, Vec3], v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]
  ]
}

// 局部实现，避免 anchors.ts 反向依赖过多数学符号。
function mat3FromTo(from: Vec3, to: Vec3): [Vec3, Vec3, Vec3] {
  const a = normalizeV3(from) ?? [0, 0, 1]
  const b = normalizeV3(to) ?? [0, 0, 1]
  const d = Math.max(-1, Math.min(1, dot(a, b)))
  if (d > 1 - 1e-12) {
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ]
  }
  let axis: Vec3
  let angle: number
  if (d < -1 + 1e-12) {
    const helper: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const cross: Vec3 = [
      a[1] * helper[2] - a[2] * helper[1],
      a[2] * helper[0] - a[0] * helper[2],
      a[0] * helper[1] - a[1] * helper[0]
    ]
    axis = normalizeV3(cross) ?? [0, 0, 1]
    angle = Math.PI
  } else {
    const cross: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    axis = normalizeV3(cross) ?? [0, 0, 1]
    angle = Math.acos(d)
  }
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const t = 1 - c
  const [x, y, z] = axis
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c]
  ]
}

function eulerFromMat3Safe(m: readonly [Vec3, Vec3, Vec3]): Vec3 {
  const sb = Math.max(-1, Math.min(1, -m[2][0]))
  const beta = Math.asin(sb)
  const cb = Math.cos(beta)
  const toDeg = (rad: number): number => (rad * 180) / Math.PI
  if (Math.abs(cb) < 1e-8) {
    const sign = sb >= 0 ? 1 : -1
    return [0, toDeg(beta), toDeg(Math.atan2(sign * m[0][1], m[1][1]))]
  }
  return [toDeg(Math.atan2(m[2][1], m[2][2])), toDeg(beta), toDeg(Math.atan2(m[1][0], m[0][0]))]
}
