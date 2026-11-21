/**
 * 拾取：相机射线 × 部件 OBB（细筛）。
 *
 * 与绘制共用同一份 `SceneModel` 与同一份投影（`screenRay`），所以"点到的"必然是"看到的"。
 * 坐标系换算全部在本地空间做：把射线用 OBB 的旋转转置转进部件本地，再用 slab 法，
 * 这样带旋转的机臂/机翼也能正确命中（用世界 AABB 会把细长机臂的命中区放大到不真实）。
 */

import type { ComponentId, Vec3 } from '../ports'
import { add, normalize, dot, scale, sub, type Mat3, type Ray } from '../math/vec'
import type { OrbitCamera, ViewportSize } from '../scene/camera'
import { projectPoint, screenRay } from '../scene/camera'
import type { SceneModel, SceneObb } from '../scene/sceneModel'

export interface PickHit {
  componentId: ComponentId
  /** 沿射线的距离（mm）。 */
  distance: number
  /** 命中点世界坐标（mm）。 */
  worldPoint: Vec3
  /** 屏幕 CSS 像素（左上原点）。 */
  screen: { x: number; y: number }
}

function rayObb(ray: Ray, obb: SceneObb): number | null {
  const localOrigin = sub(ray.origin, obb.center)
  // 转置（正交基的逆）把世界向量转进 OBB 本地。
  const r = obb.r
  const toLocal = (p: Vec3): Vec3 => [
    r[0] * p[0] + r[3] * p[1] + r[6] * p[2],
    r[1] * p[0] + r[4] * p[1] + r[7] * p[2],
    r[2] * p[0] + r[5] * p[1] + r[8] * p[2],
  ]
  const o = toLocal(localOrigin)
  const d = toLocal(normalize(ray.dir))

  let tmin = -Infinity
  let tmax = Infinity
  for (let i = 0; i < 3; i += 1) {
    const oi = o[i] as number
    const di = d[i] as number
    const hi = Math.max(obb.half[i] as number, 1e-3)
    if (Math.abs(di) < 1e-9) {
      if (Math.abs(oi) > hi) return null
      continue
    }
    const inv = 1 / di
    let t1 = (-hi - oi) * inv
    let t2 = (hi - oi) * inv
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
    }
    if (t1 > tmin) tmin = t1
    if (t2 < tmax) tmax = t2
    if (tmin > tmax) return null
  }
  if (tmax < 0) return null
  return tmin >= 0 ? tmin : 0
}

export interface PickOptions {
  /** 忽略这些部件（已隐藏：`H` 只是视图状态，但不可见就不该被点中）。 */
  hiddenIds?: readonly string[]
  /** 只在给定集合内拾取（AI 裁剪上下文时用）。 */
  within?: readonly ComponentId[]
  /** 相交顺序而不是最近优先（框选被遮挡件时用，首版未启用 UI）。 */
  through?: boolean
}

/** 命中最近部件；未命中返回 null（**不猜**最近件：03 §5.10 实现要点 5）。 */
export function pickAt(
  scene: SceneModel,
  camera: OrbitCamera,
  view: ViewportSize,
  sx: number,
  sy: number,
  opts: PickOptions = {},
): PickHit | null {
  const hits = pickAll(scene, camera, view, sx, sy, opts)
  return hits[0] ?? null
}

export function pickAll(
  scene: SceneModel,
  camera: OrbitCamera,
  view: ViewportSize,
  sx: number,
  sy: number,
  opts: PickOptions = {},
): PickHit[] {
  const hidden = new Set(opts.hiddenIds ?? [])
  const within = opts.within ? new Set(opts.within) : null
  const ray = screenRay(camera, view, sx, sy)
  const hits: PickHit[] = []
  for (const part of scene.parts) {
    if (!part.visible || hidden.has(part.id)) continue
    if (within && !within.has(part.id)) continue
    const t = rayObb(ray, part.obb)
    if (t === null) continue
    hits.push({
      componentId: part.id,
      distance: t,
      worldPoint: add(ray.origin, scale(ray.dir, t)),
      screen: { x: sx, y: sy },
    })
  }
  hits.sort((a, b) => a.distance - b.distance)
  return opts.through ? hits : hits.slice(0, 1)
}

/** AI 圈选标记的矩形解析（03 §5.10 第 2 层）：返回去重、按距离升序、最多 8 个件号。 */
export function pickInRect(
  scene: SceneModel,
  camera: OrbitCamera,
  view: ViewportSize,
  rect: { x0: number; y0: number; x1: number; y1: number },
  opts: PickOptions = {},
): ComponentId[] {
  const x0 = Math.min(rect.x0, rect.x1)
  const x1 = Math.max(rect.x0, rect.x1)
  const y0 = Math.min(rect.y0, rect.y1)
  const y1 = Math.max(rect.y0, rect.y1)
  const found: { id: ComponentId; d: number }[] = []
  const hidden = new Set(opts.hiddenIds ?? [])
  for (const part of scene.parts) {
    if (!part.visible || hidden.has(part.id)) continue
    const pr = projectForPick(camera, view, part.center)
    if (!pr) continue
    if (pr.x < x0 || pr.x > x1 || pr.y < y0 || pr.y > y1) continue
    found.push({ id: part.id, d: pr.depth })
  }
  found.sort((a, b) => a.d - b.d)
  return found.slice(0, 8).map((f) => f.id)
}

function projectForPick(camera: OrbitCamera, view: ViewportSize, p: Vec3): { x: number; y: number; depth: number } | null {
  const pr = projectPoint(camera, view, p)
  return pr.visible ? { x: pr.x, y: pr.y, depth: pr.depth } : null
}

/** 世界点是否落在部件 OBB 内（安装点吸附的粗判，P1 用得到）。 */
export function containsPoint(obb: SceneObb, p: Vec3): boolean {
  const local = sub(p, obb.center)
  const r = obb.r
  const lx = r[0] * local[0] + r[3] * local[1] + r[6] * local[2]
  const ly = r[1] * local[0] + r[4] * local[1] + r[7] * local[2]
  const lz = r[2] * local[0] + r[5] * local[1] + r[8] * local[2]
  return (
    Math.abs(lx) <= (obb.half[0] as number) &&
    Math.abs(ly) <= (obb.half[1] as number) &&
    Math.abs(lz) <= (obb.half[2] as number)
  )
}

/** 两个 OBB 中心连线的投影距离（检查结果定位用）。 */
export function obbDistance(a: SceneObb, b: SceneObb): number {
  const d = sub(a.center, b.center)
  const dd = Math.sqrt(dot(d, d))
  return Math.max(0, dd - Math.max(a.half[0], a.half[1], a.half[2]) - Math.max(b.half[0], b.half[1], b.half[2]))
}

export type { Mat3 }
