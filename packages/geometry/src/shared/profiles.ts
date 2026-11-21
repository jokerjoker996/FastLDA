/**
 * 二维截面族（放样用的闭合轮廓）。
 *
 * 约定：返回的轮廓是**闭合多边形**（首尾不重复），坐标归一化到 `u ∈ [-1, 1]`、`v ∈ [-1, 1]`，
 * 由调用方按"半宽 / 半高"缩放。这样同一族轮廓既能用于机身截面（宽高比不同），
 * 也能用于机臂截面与桨叶截面（弦长/厚度比不同），不需要为每类部件各写一套。
 *
 * 截面族取值对齐 02 §6.2 第 3 条（圆、椭圆、圆角矩形、矩形、翼型类）。
 */

import type { Vec2 } from './math.js'
import { clamp, EPS } from './math.js'

export type ProfileFamily = 'circle' | 'ellipse' | 'roundedRect' | 'rect' | 'airfoil'

export interface ProfileOptions {
  /** 圆/椭圆/圆角矩形每角的细分数（周向点数由族决定）。 */
  segments?: number
  /** `roundedRect` 的圆角半径占比，`0 = 直角`，`1 = 最圆`。 */
  cornerRadiusRatio?: number
  /** `airfoil` 的相对厚度 `t/c`。 */
  thicknessRatio?: number
  /** `airfoil` 单面点数。 */
  pointsPerSurface?: number
}

export const DEFAULT_PROFILE_SEGMENTS = 24

/** 圆在归一化空间即为单位圆；椭圆由调用方用不同半宽/半高缩放得到。 */
export function circleLoop(segments: number): Vec2[] {
  const n = Math.max(3, Math.round(segments))
  const loop: Vec2[] = []
  for (let i = 0; i < n; i += 1) {
    const angle = (2 * Math.PI * i) / n
    loop.push([Math.cos(angle), Math.sin(angle)])
  }
  return loop
}

export function rectLoop(): Vec2[] {
  return [
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1]
  ]
}

/** 圆角矩形：4 个角各 `k` 段圆弧，转角半径=`cornerRadiusRatio`（归一化单位）。 */
export function roundedRectLoop(cornerRadiusRatio: number, cornerSegments: number): Vec2[] {
  // 上限 0.98 而不是 1：`r = 1` 会让四个圆心重合、四段圆弧退化，产生重复点与零面积三角形。
  const r = clamp(cornerRadiusRatio, 0, 0.98)
  const k = Math.max(1, Math.round(cornerSegments))
  if (r <= EPS) return rectLoop()
  // 内接正方形半边 = 1 - r；圆心落在 ±(1-r) 上。
  const c = 1 - r
  const centers: Vec2[] = [
    [c, -c],
    [c, c],
    [-c, c],
    [-c, -c]
  ]
  const startAngles = [-Math.PI / 2, 0, Math.PI / 2, Math.PI]
  const loop: Vec2[] = []
  for (let corner = 0; corner < 4; corner += 1) {
    const center = centers[corner] as Vec2
    const a0 = startAngles[corner] ?? 0
    for (let i = 0; i <= k; i += 1) {
      const angle = a0 + (Math.PI / 2) * (i / k)
      loop.push([center[0] + r * Math.cos(angle), center[1] + r * Math.sin(angle)])
    }
  }
  return dedupeLoop(loop)
}

/**
 * NACA 四位厚度分布形成的对称闭合翼型轮廓（闭合多边形，前后缘均落在 v=0）。
 * 只表达**厚度**，不含弯度；真实翼型坐标由 07 的翼型库提供，本函数仅用于
 * 桨叶与"翼型类"截面的外形近似（02 §2.4 C5：不引入 UIUC 数据文件）。
 */
export function airfoilLoop(thicknessRatio: number, pointsPerSurface: number): Vec2[] {
  const t = clamp(thicknessRatio, 0.01, 0.6)
  const n = Math.max(4, Math.round(pointsPerSurface))
  const xs: number[] = []
  for (let i = 0; i < n; i += 1) {
    // 余弦分布：前缘密、后缘疏。
    xs.push((1 - Math.cos((Math.PI * i) / (n - 1))) / 2)
  }
  const halfThickness = (x: number): number => {
    const s = Math.sqrt(Math.max(x, 0))
    return (
      5 *
      t *
      (0.2969 * s - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1015 * x * x * x * x)
    )
  }
  const loop: Vec2[] = []
  // 上表面：x 0 → 1
  for (const x of xs) {
    loop.push([2 * x - 1, halfThickness(x)])
  }
  // 下表面：x 从 (n-2) 回到 1（跳过两端重复点）
  for (let i = n - 2; i >= 1; i -= 1) {
    const x = x0At(xs, i)
    loop.push([2 * x - 1, -halfThickness(x)])
  }
  return dedupeLoop(loop)
}

function x0At(xs: readonly number[], index: number): number {
  const value = xs[index]
  return typeof value === 'number' ? value : 1
}

export function profileLoop(family: ProfileFamily, options: ProfileOptions = {}): Vec2[] {
  const segments = Math.max(3, Math.round(options.segments ?? DEFAULT_PROFILE_SEGMENTS))
  switch (family) {
    case 'circle':
    case 'ellipse':
      return circleLoop(segments)
    case 'rect':
      return rectLoop()
    case 'roundedRect':
      return roundedRectLoop(options.cornerRadiusRatio ?? 0.35, Math.max(1, Math.round(segments / 6)))
    case 'airfoil':
      return airfoilLoop(options.thicknessRatio ?? 0.12, options.pointsPerSurface ?? Math.max(6, Math.round(segments / 2)))
    default:
      return circleLoop(segments)
  }
}

/** 去掉相邻重复点（含首尾环绕重复），保持绕向与点序。 */
export function dedupeLoop(loop: readonly Vec2[], epsilon = 1e-7): Vec2[] {
  const out: Vec2[] = []
  for (const point of loop) {
    const last = out.length > 0 ? (out[out.length - 1] as Vec2) : null
    if (last && Math.abs(last[0] - point[0]) <= epsilon && Math.abs(last[1] - point[1]) <= epsilon) {
      continue
    }
    out.push([point[0], point[1]])
  }
  while (out.length > 1) {
    const first = out[0] as Vec2
    const last = out[out.length - 1] as Vec2
    if (Math.abs(first[0] - last[0]) <= epsilon && Math.abs(first[1] - last[1]) <= epsilon) {
      out.pop()
    } else {
      break
    }
  }
  return out
}

/** 轮廓的二维面积（有向，逆时针为正）。 */
export function loopArea2d(loop: readonly Vec2[]): number {
  let sum = 0
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i] as Vec2
    const b = loop[(i + 1) % loop.length] as Vec2
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum / 2
}

/** 轮廓是否为逆时针（用于统一放样绕向）。 */
export function loopIsCcw(loop: readonly Vec2[]): boolean {
  return loopArea2d(loop) > 0
}

/**
 * 把闭合轮廓按周长等分重采样到固定点数。
 *
 * 为什么必须有它：放样的前提是**所有环点数相同**（02 §2.2 A2 对 LoftGeometry 的限制），
 * 而不同截面族的自然点数不同（圆 = segments，矩形 = 4，翼型 = 2n−2）。
 * 机身允许"圆 + 圆角矩形 + 翼型"混排，因此必须在生成环之前统一到同一分辨率，
 * 否则 `loftRings` 只能返回空网格（那是正确但没用的行为）。
 */
export function resampleLoop(loop: readonly Vec2[], points: number): Vec2[] {
  const n = Math.max(3, Math.round(points))
  const count = loop.length
  if (count < 3) return []
  if (count === n) return loop.map((p) => [p[0], p[1]] as Vec2)

  const closed = loop.concat([loop[0] as Vec2])
  const segmentLengths: number[] = []
  let total = 0
  for (let i = 0; i < closed.length - 1; i += 1) {
    const a = closed[i] as Vec2
    const b = closed[i + 1] as Vec2
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    segmentLengths.push(length)
    total += length
  }
  if (total <= EPS) return loop.map((p) => [p[0], p[1]] as Vec2)

  const out: Vec2[] = []
  let segmentIndex = 0
  let accumulated = 0
  for (let i = 0; i < n; i += 1) {
    const target = (total * i) / n
    while (segmentIndex < segmentLengths.length - 1 && accumulated + (segmentLengths[segmentIndex] ?? 0) < target) {
      accumulated += segmentLengths[segmentIndex] ?? 0
      segmentIndex += 1
    }
    const segLength = segmentLengths[segmentIndex] ?? 0
    const t = segLength <= EPS ? 0 : (target - accumulated) / segLength
    const a = closed[segmentIndex] as Vec2
    const b = closed[segmentIndex + 1] as Vec2
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
  }
  return out
}
