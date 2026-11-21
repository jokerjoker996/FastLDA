/**
 * 三维数学基元（纯函数、无依赖、可在 node 里直跑）。
 *
 * 约定**只在这里定义一次**（01 决策 D3 / D14）：
 * - 内部单位：长度 mm、角度 deg；右手系、Z-up、+X 前 / +Y 右 / +Z 上。
 * - 欧拉角 `[rx, ry, rz]` 的旋转矩阵为 **R = Rz·Ry·Rx**（内旋 Z-Y-X）。
 *   写成 R = Rx·Ry·Rz 会得到不同结果，这是"两处实现各自都对、拼起来就镜像"的典型来源。
 * - 矩阵用 9 元 **行主序** 数组 `[m00,m01,m02, m10,m11,m12, m20,m21,m22]`。
 */

import type { FrameLike, Vec3 } from '../ports'

export const DEG = Math.PI / 180
export const RAD = 180 / Math.PI
/** 几何比较用的下限；小于它就当 0，避免出现 -0 与 1e-17 这类噪声写进文档。 */
export const EPS = 1e-9

export type Mat3 = readonly [number, number, number, number, number, number, number, number, number]

export function v3(x = 0, y = 0, z = 0): Vec3 {
  return [x, y, z]
}

export function cloneVec(a: Vec3): Vec3 {
  return [a[0], a[1], a[2]]
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

export function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2])
}

export function distance(a: Vec3, b: Vec3): number {
  return length(sub(a, b))
}

/** 零长度向量返回 [0,0,0]（不返回 NaN：NaN 会让包围盒与取景整条链失效）。 */
export function normalize(a: Vec3): Vec3 {
  const l = length(a)
  return l < EPS ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l]
}

export function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

export function isFiniteVec(a: Vec3): boolean {
  return Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2])
}

/** 把数值按步长与精度收敛，避免 0.30000000000000004 被写进文档与参数框。 */
export function snapValue(value: number, step: number): number {
  if (!Number.isFinite(value)) return value
  if (!Number.isFinite(step) || step <= 0) return value
  const snapped = Math.round(value / step) * step
  // 步长本身可能带小数：收敛到 6 位小数即可抹掉浮点噪声。
  return Math.round(snapped * 1e6) / 1e6
}

export function clamp(v: number, min: number, max: number): number {
  if (v < min) return min
  if (v > max) return max
  return v
}

export function deg2rad(d: number): number {
  return d * DEG
}

export function rad2deg(r: number): number {
  return r * RAD
}

// ───────────────────────────── 3×3 矩阵 ─────────────────────────────

export const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

/** 行主序乘法：返回 A·B（先应用 B，再应用 A）。 */
export function matMul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array<number>(9).fill(0)
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      let sum = 0
      for (let k = 0; k < 3; k += 1) {
        sum += (a[i * 3 + k] as number) * (b[k * 3 + j] as number)
      }
      r[i * 3 + j] = sum
    }
  }
  return r as unknown as Mat3
}

export function matTranspose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]] as unknown as Mat3
}

export function matMulVec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ]
}

/** 绕单位轴旋转 `deg` 度（右手定则）。 */
export function matFromAxisAngle(axis: Vec3, deg: number): Mat3 {
  const a = normalize(axis)
  if (length(a) < EPS) return IDENTITY3
  const [x, y, z] = a
  const c = Math.cos(deg2rad(deg))
  const s = Math.sin(deg2rad(deg))
  const t = 1 - c
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ] as unknown as Mat3
}

/** `R = Rz(rz)·Ry(ry)·Rx(rx)`；参数顺序与文档字段一致（[rx,ry,rz]）。 */
export function matFromEuler(rotationDeg: Vec3): Mat3 {
  const [rx, ry, rz] = rotationDeg.map(deg2rad) as [number, number, number]
  const cx = Math.cos(rx)
  const sx = Math.sin(rx)
  const cy = Math.cos(ry)
  const sy = Math.sin(ry)
  const cz = Math.cos(rz)
  const sz = Math.sin(rz)
  return [
    cz * cy,
    cz * sy * sx - sz * cx,
    cz * sy * cx + sz * sx,
    sz * cy,
    sz * sy * sx + cz * cx,
    sz * sy * cx - cz * sx,
    -sy,
    cy * sx,
    cy * cx,
  ] as unknown as Mat3
}

/** `matFromEuler` 的逆；万向锁（|sin ry| = 1）时置 rx = 0 并按 2×2 子式求 rz。 */
export function eulerFromMat(m: Mat3): Vec3 {
  const m20 = clamp(m[6], -1, 1)
  const ry = Math.asin(-m20)
  const cosRy = Math.cos(ry)
  if (Math.abs(cosRy) < 1e-6) {
    // β = ±90°：R01/R11 只剩 (α ∓ γ) 的组合，取 α = 0 保证结果连续可预测。
    const rz = m20 <= -1 + 1e-9 ? -Math.atan2(m[1], m[4]) : Math.atan2(-m[1], m[4])
    return [0, rad2deg(ry), rad2deg(rz)]
  }
  const rx = Math.atan2(m[7], m[8])
  const rz = Math.atan2(m[3], m[0])
  return [rad2deg(rx), rad2deg(ry), rad2deg(rz)]
}

/** 正交化：拖动累积后矩阵会漂移，提交前必须收敛回正交基。 */
export function matOrthonormalize(m: Mat3): Mat3 {
  const c0 = normalize([m[0], m[3], m[6]])
  let c1 = [m[1], m[4], m[7]] as Vec3
  c1 = normalize(sub(c1, scale(c0, dot(c0, c1))))
  const c2 = cross(c0, c1)
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]] as unknown as Mat3
}

// ───────────────────────────── 仿射变换（旋转 + 均匀缩放 + 平移） ─────────────────────────────

/**
 * `frame.scale` 只允许等比（01 不变量 I15），因此仿射只需要一个标量缩放 `s`。
 * 若将来允许非等比，`Transform.s` 改成 Vec3 即可，调用点不必改。
 */
export interface Transform {
  r: Mat3
  t: Vec3
  s: number
}

export const IDENTITY_TRANSFORM: Transform = { r: IDENTITY3, t: [0, 0, 0], s: 1 }

export function transformFromFrame(frame: FrameLike): Transform {
  const sc = frame.scale
  const s =
    sc && Number.isFinite(sc[0]) && Math.abs(sc[0]) > EPS && Math.abs(sc[0] - sc[1]) < 1e-6 && Math.abs(sc[0] - sc[2]) < 1e-6
      ? Math.abs(sc[0])
      : 1
  return { r: matFromEuler(frame.rotationDeg), t: cloneVec(frame.position), s }
}

/** 组合：返回「先 b 后 a」的变换，即 world = a∘b。 */
export function composeTransform(a: Transform, b: Transform): Transform {
  return {
    r: matMul(a.r, b.r),
    t: add(scale(matMulVec(a.r, b.t), a.s), a.t),
    s: a.s * b.s,
  }
}

export function invertTransform(a: Transform): Transform {
  const rt = matTranspose(a.r)
  const invS = Math.abs(a.s) < EPS ? 1 : 1 / a.s
  return { r: rt, t: scale(matMulVec(rt, a.t), -invS), s: invS }
}

export function transformPoint(a: Transform, p: Vec3): Vec3 {
  return add(scale(matMulVec(a.r, p), a.s), a.t)
}

/** 方向向量（忽略平移）。 */
export function transformDirection(a: Transform, d: Vec3): Vec3 {
  return matMulVec(a.r, d)
}

// ───────────────────────────── 射线 ─────────────────────────────

export interface Ray {
  origin: Vec3
  /** 单位方向。 */
  dir: Vec3
}

export function rayPoint(ray: Ray, t: number): Vec3 {
  return add(ray.origin, scale(ray.dir, t))
}

/**
 * 射线与无限直线（过点 `o`、方向 `a`）的**最近点参数 `t`**：最近点 = `o + t·a`（mm，a 为单位向量）。
 * 用于三轴拖动：把指针射线投影到被拖动的轴上，指针离轴太远也不会跳变。
 *
 * 推导（Ericson《Real-Time Collision Detection》线-线最短距离，段 1 = 射线、段 2 = 轴）：
 * ```
 * r = ray.origin − o            // 注意是「射线原点 − 轴上参考点」，方向与 w0 相反
 * t = ( a·r − (d·a)(d·r) ) / ( 1 − (d·a)² )
 * ```
 * **常见错误**是把 `r` 取成 `o − ray.origin`（符号反了）：交点本身对称，所以"两个数都为 0"
 * 的退化用例照样通过，但沿轴的正方向会整体取反——拖动方向反过来、`F` 取景定位到反侧，
 * 而单元测试若只断言"非零/整数"就发现不了（本仓库 vitest 正是用一条 y=500 的用例抓到的）。
 *
 * 返回 null 表示射线与直线近似平行（退化，调用方应回退到屏幕空间求差）。
 */
export function closestPointOnAxis(ray: Ray, o: Vec3, a: Vec3): number | null {
  const d = normalize(ray.dir)
  const axis = normalize(a)
  const dotAD = dot(axis, d)
  const denom = 1 - dotAD * dotAD
  if (Math.abs(denom) < 1e-6) return null
  const r = sub(ray.origin, o)
  return (dot(r, axis) - dot(r, d) * dotAD) / denom
}

/** 射线与平面求交（平面：过 p0、法线 n）。返回沿射线的 t，平行时 null。 */
export function rayPlaneT(ray: Ray, p0: Vec3, n: Vec3): number | null {
  const nn = normalize(n)
  const denom = dot(ray.dir, nn)
  if (Math.abs(denom) < 1e-8) return null
  const t = dot(sub(p0, ray.origin), nn) / denom
  return t
}

/** 射线与轴对齐包围盒求交（slab 法）；返回进入距离（盒内返回 0），未命中 null。 */
export function rayAabb(ray: Ray, center: Vec3, half: Vec3): number | null {
  let tmin = -Infinity
  let tmax = Infinity
  for (let i = 0; i < 3; i += 1) {
    const o = ray.origin[i] as number
    const d = ray.dir[i] as number
    const c = center[i] as number
    const h = Math.abs(half[i] as number)
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(o - c) > h) return null
      continue
    }
    const inv = 1 / d
    let t1 = (c - h - o) * inv
    let t2 = (c + h - o) * inv
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
    }
    tmin = Math.max(tmin, t1)
    tmax = Math.min(tmax, t2)
    if (tmin > tmax) return null
  }
  if (tmax < 0) return null
  return tmin >= 0 ? tmin : 0
}

// ───────────────────────────── 包围盒 ─────────────────────────────

export interface Aabb {
  min: Vec3
  max: Vec3
}

export function emptyAabb(): Aabb {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
}

export function expandAabb(box: Aabb, p: Vec3): Aabb {
  return {
    min: [Math.min(box.min[0], p[0]), Math.min(box.min[1], p[1]), Math.min(box.min[2], p[2])],
    max: [Math.max(box.max[0], p[0]), Math.max(box.max[1], p[1]), Math.max(box.max[2], p[2])],
  }
}

export function aabbIsEmpty(box: Aabb): boolean {
  return !(box.min[0] <= box.max[0] && box.min[1] <= box.max[1] && box.min[2] <= box.max[2])
}

export function aabbCenter(box: Aabb): Vec3 {
  return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
}

export function aabbRadius(box: Aabb): number {
  if (aabbIsEmpty(box)) return 0
  return length(sub(box.max, box.min)) / 2
}
