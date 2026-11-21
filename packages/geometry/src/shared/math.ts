/**
 * 基础数学：向量、矩阵、欧拉角。
 *
 * 契约（01-核心契约 D3 / D14，02-部件几何 R1）：
 * - 长度单位恒为 `mm`，角度单位恒为 `deg`。
 * - 坐标系恒为右手 Z-up：`+X 前 / +Y 右 / +Z 上`。
 * - 欧拉角 `rotationDeg: [rx, ry, rz]`，旋转矩阵 `R = Rz·Ry·Rx`
 *   （等价说法：内旋 Z-Y-X ＝ 外旋 X-Y-Z ＝ 先绕 X、再绕 Y、最后绕 Z）。
 *
 * 本文件**不含任何单位换算常量、不含任何 Z-up↔Y-up 轴交换矩阵**（AC-17 护栏）：
 * 所有生成器只在设计坐标系内工作，换算的唯一实现点在 05 的 `src/exchange/unitAxes.ts`。
 */

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]
export type Vec4 = [number, number, number, number]

/** 行主序 3×3 矩阵：`rows[行][列]`。 */
export type Mat3 = [Vec3, Vec3, Vec3]
/** 行主序 4×4 矩阵：`rows[行][列]`。 */
export type Mat4 = [Vec4, Vec4, Vec4, Vec4]

/** 轴向包围盒 `[minX, minY, minZ, maxX, maxY, maxZ]`（mm）。 */
export type AabbMm = [number, number, number, number, number, number]

/** 位置 + 欧拉角，等价于 `ComponentFrame` 的几何子集（不含 scale）。 */
export interface FramePose {
  position: Vec3
  rotationDeg: Vec3
  scale?: Vec3
}

export const EPS = 1e-9
/** 长度容差（mm）。 */
export const EPS_LENGTH_MM = 1e-6
/** 缩放分量下界/上界（01 §5.7 的 `[1e-3, 1e3]`）。 */
export const SCALE_MIN = 1e-3
export const SCALE_MAX = 1e3

export const DEG_TO_RAD = Math.PI / 180
export const RAD_TO_DEG = 180 / Math.PI

export function v3(x: number, y: number, z: number): Vec3 {
  return [x, y, z]
}

export function cloneV3(a: Vec3): Vec3 {
  return [a[0], a[1], a[2]]
}

export function addV3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function subV3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function mulV3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

export function mulV3Pair(a: Vec3, b: Vec3): Vec3 {
  return [a[0] * b[0], a[1] * b[1], a[2] * b[2]]
}

export function negV3(a: Vec3): Vec3 {
  return [-a[0], -a[1], -a[2]]
}

export function dotV3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function crossV3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ]
}

export function lengthV3(a: Vec3): number {
  return Math.sqrt(dotV3(a, a))
}

export function distanceV3(a: Vec3, b: Vec3): number {
  return lengthV3(subV3(a, b))
}

/** 归一化；零向量返回 `null`（调用方必须显式处理，不允许静默给 `[0,0,1]`）。 */
export function normalizeV3(a: Vec3): Vec3 | null {
  const len = lengthV3(a)
  if (!Number.isFinite(len) || len <= EPS_LENGTH_MM) return null
  return [a[0] / len, a[1] / len, a[2] / len]
}

/** 归一化并按 `fallback` 兜底；仅用于"已知非零"的场景，几何锚点方向请用 `normalizeV3`。 */
export function normalizeV3Or(a: Vec3, fallback: Vec3): Vec3 {
  return normalizeV3(a) ?? fallback
}

export function lerpV3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

export function isFiniteVec3(a: Vec3): boolean {
  return Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2])
}

export function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo
  return x < lo ? lo : x > hi ? hi : x
}

export function nearlyEqual(a: number, b: number, eps = 1e-9): boolean {
  return Math.abs(a - b) <= eps
}

export function nearlyEqualV3(a: Vec3, b: Vec3, eps = 1e-9): boolean {
  return nearlyEqual(a[0], b[0], eps) && nearlyEqual(a[1], b[1], eps) && nearlyEqual(a[2], b[2], eps)
}

export function toRadians(deg: number): number {
  return deg * DEG_TO_RAD
}

export function toDegrees(rad: number): number {
  return rad * RAD_TO_DEG
}

// ───────────────────────────── 3×3 矩阵 ─────────────────────────────

export const MAT3_IDENTITY: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1]
]

export function mat3FromRows(r0: Vec3, r1: Vec3, r2: Vec3): Mat3 {
  return [[r0[0], r0[1], r0[2]], [r1[0], r1[1], r1[2]], [r2[0], r2[1], r2[2]]]
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const c00 = a[0][0] * b[0][0] + a[0][1] * b[1][0] + a[0][2] * b[2][0]
  const c01 = a[0][0] * b[0][1] + a[0][1] * b[1][1] + a[0][2] * b[2][1]
  const c02 = a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2] * b[2][2]
  const c10 = a[1][0] * b[0][0] + a[1][1] * b[1][0] + a[1][2] * b[2][0]
  const c11 = a[1][0] * b[0][1] + a[1][1] * b[1][1] + a[1][2] * b[2][1]
  const c12 = a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2] * b[2][2]
  const c20 = a[2][0] * b[0][0] + a[2][1] * b[1][0] + a[2][2] * b[2][0]
  const c21 = a[2][0] * b[0][1] + a[2][1] * b[1][1] + a[2][2] * b[2][1]
  const c22 = a[2][0] * b[0][2] + a[2][1] * b[1][2] + a[2][2] * b[2][2]
  return [
    [c00, c01, c02],
    [c10, c11, c12],
    [c20, c21, c22]
  ]
}

export function mat3MulV3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]
  ]
}

export function mat3Transpose(m: Mat3): Mat3 {
  return mat3FromRows([m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]])
}

export function mat3Det(m: Mat3): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  )
}

export function mat3FromAxisAngle(axis: Vec3, angleRad: number): Mat3 {
  const n = normalizeV3Or(axis, [0, 0, 1])
  const c = Math.cos(angleRad)
  const s = Math.sin(angleRad)
  const t = 1 - c
  const x = n[0]
  const y = n[1]
  const z = n[2]
  return mat3FromRows(
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c]
  )
}

export function mat3FromScaledBasis(u: Vec3, v: Vec3, w: Vec3): Mat3 {
  // 列向量为基：返回 R 使 R·(1,0,0)=u 等。
  return mat3FromRows([u[0], v[0], w[0]], [u[1], v[1], w[1]], [u[2], v[2], w[2]])
}

// ───────────────────────────── 欧拉角 Rz·Ry·Rx ─────────────────────────────

/**
 * `R = Rz(rz)·Ry(ry)·Rx(rx)`。
 *
 * 展开（行主序）：
 * ```
 * [ cg*cb, cg*sb*sa - sg*ca, cg*sb*ca + sg*sa ]
 * [ sg*cb, sg*sb*sa + cg*ca, sg*sb*ca - cg*sa ]
 * [ -sb,   cb*sa,            cb*ca            ]
 * ```
 * 其中 `sa=sin(rx), ca=cos(rx), sb=sin(ry), cb=cos(ry), sg=sin(rz), cg=cos(rz)`。
 */
export function mat3FromEulerDeg(rotationDeg: Vec3): Mat3 {
  const [rx, ry, rz] = rotationDeg
  const a = toRadians(rx)
  const b = toRadians(ry)
  const g = toRadians(rz)
  const sa = Math.sin(a)
  const ca = Math.cos(a)
  const sb = Math.sin(b)
  const cb = Math.cos(b)
  const sg = Math.sin(g)
  const cg = Math.cos(g)
  return mat3FromRows(
    [cg * cb, cg * sb * sa - sg * ca, cg * sb * ca + sg * sa],
    [sg * cb, sg * sb * sa + cg * ca, sg * sb * ca - cg * sa],
    [-sb, cb * sa, cb * ca]
  )
}

/** `mat3FromEulerDeg` 的逆；β 取主值 `[-90°, 90°]`，万向锁时 `rx` 归零并写到 `rz`。 */
export function eulerDegFromMat3(m: Mat3): Vec3 {
  const sb = clamp(-m[2][0], -1, 1)
  const beta = Math.asin(sb)
  const cb = Math.cos(beta)
  if (Math.abs(cb) < 1e-8) {
    // 万向锁：ry = ±90°，令 rx = 0，全部转角归到 rz。
    const sign = sb >= 0 ? 1 : -1
    const gamma = Math.atan2(sign * m[0][1], m[1][1])
    return [0, toDegrees(beta), toDegrees(gamma)]
  }
  const alpha = Math.atan2(m[2][1], m[2][2])
  const gamma = Math.atan2(m[1][0], m[0][0])
  return [toDegrees(alpha), toDegrees(beta), toDegrees(gamma)]
}

// ───────────────────────────── 刚体变换 ─────────────────────────────

export function transformPoint(pose: FramePose, p: Vec3): Vec3 {
  const r = mat3MulV3(mat3FromEulerDeg(pose.rotationDeg), p)
  return [r[0] + pose.position[0], r[1] + pose.position[1], r[2] + pose.position[2]]
}

export function transformDirection(pose: FramePose, d: Vec3): Vec3 {
  return mat3MulV3(mat3FromEulerDeg(pose.rotationDeg), d)
}

export function poseFromMatrix(m: Mat3, position: Vec3): FramePose {
  return { position, rotationDeg: eulerDegFromMat3(m) }
}

/** 组合两个 pose：`child` 相对 `parent`，返回 child 在 parent 的父系中的 pose。 */
export function composePose(parent: FramePose, child: FramePose): FramePose {
  const rp = mat3FromEulerDeg(parent.rotationDeg)
  const rc = mat3FromEulerDeg(child.rotationDeg)
  const rotation = mat3Mul(rp, rc)
  const rotatedPos = mat3MulV3(rp, child.position)
  const position: Vec3 = [
    rotatedPos[0] + parent.position[0],
    rotatedPos[1] + parent.position[1],
    rotatedPos[2] + parent.position[2]
  ]
  return { position, rotationDeg: eulerDegFromMat3(rotation) }
}

export function invertPose(pose: FramePose): FramePose {
  const r = mat3Transpose(mat3FromEulerDeg(pose.rotationDeg))
  const negPos = negV3(pose.position)
  return { position: mat3MulV3(r, negPos), rotationDeg: eulerDegFromMat3(r) }
}

/**
 * 把 `from` 方向旋转到 `to` 方向的最小旋转矩阵。
 * 两向量反向时选一条与 `from` 垂直的轴转 180°，保证结果确定、可测试。
 */
export function mat3FromToDirection(from: Vec3, to: Vec3): Mat3 {
  const a = normalizeV3(from)
  const b = normalizeV3(to)
  if (!a || !b) return MAT3_IDENTITY
  const d = clamp(dotV3(a, b), -1, 1)
  if (d > 1 - 1e-12) return MAT3_IDENTITY
  if (d < -1 + 1e-12) {
    // 反向：取与 a 垂直的确定性轴。
    const helper: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const axis = normalizeV3Or(crossV3(a, helper), [0, 0, 1])
    return mat3FromAxisAngle(axis, Math.PI)
  }
  const axis = normalizeV3Or(crossV3(a, b), [0, 0, 1])
  const angle = Math.acos(d)
  return mat3FromAxisAngle(axis, angle)
}

// ───────────────────────────── AABB ─────────────────────────────

export function emptyAabb(): AabbMm {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
}

export function expandAabbByPoint(aabb: AabbMm, p: Vec3): AabbMm {
  return [
    Math.min(aabb[0], p[0]),
    Math.min(aabb[1], p[1]),
    Math.min(aabb[2], p[2]),
    Math.max(aabb[3], p[0]),
    Math.max(aabb[4], p[1]),
    Math.max(aabb[5], p[2])
  ]
}

export function aabbIsEmpty(aabb: AabbMm): boolean {
  return !(aabb[0] <= aabb[3] && aabb[1] <= aabb[4] && aabb[2] <= aabb[5])
}

export function aabbSize(aabb: AabbMm): Vec3 {
  return [aabb[3] - aabb[0], aabb[4] - aabb[1], aabb[5] - aabb[2]]
}

export function aabbCenter(aabb: AabbMm): Vec3 {
  return [(aabb[0] + aabb[3]) / 2, (aabb[1] + aabb[4]) / 2, (aabb[2] + aabb[5]) / 2]
}

/** 8 个角点（写入顺序固定，便于黄金用例比对）。 */
export function aabbCorners(aabb: AabbMm): Vec3[] {
  const corners: Vec3[] = []
  for (let i = 0; i < 8; i += 1) {
    corners.push([
      (i & 1) === 0 ? aabb[0] : aabb[3],
      (i & 2) === 0 ? aabb[1] : aabb[4],
      (i & 4) === 0 ? aabb[2] : aabb[5]
    ])
  }
  return corners
}

/** 把局部 AABB 经 pose 变换后的世界 AABB（保守但精确到角点，旋转下即为紧密框）。 */
export function transformAabb(aabb: AabbMm, pose: FramePose): AabbMm {
  let out = emptyAabb()
  for (const corner of aabbCorners(aabb)) {
    out = expandAabbByPoint(out, transformPoint(pose, corner))
  }
  return out
}

export function round(value: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(value * f) / f
}
