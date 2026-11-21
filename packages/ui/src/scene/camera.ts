/**
 * 轨道相机与投影（纯函数 + 一个无状态相机对象）。
 *
 * 与 03 §7 SP-5 的对应：`fitView` 就是 `F` 适应视图的实现，包围球留白约 10%。
 * 视口与拾取必须共用同一份投影，否则"看到的"和"点中的"会错位。
 */

import type { Vec3 } from '../ports'
import {
  add,
  clamp,
  cross,
  distance,
  dot,
  deg2rad,
  length,
  normalize,
  scale,
  sub,
  v3,
  type Aabb,
  aabbCenter,
  aabbIsEmpty,
  aabbRadius,
  rayAabb,
} from '../math/vec'

export interface ViewportSize {
  width: number
  height: number
  /** 设备像素比；只影响截图与线宽，不影响拾取。 */
  dpr?: number
}

export interface OrbitCamera {
  target: Vec3
  /** 相机到 target 的距离（mm）。 */
  distance: number
  yawDeg: number
  pitchDeg: number
  fovDeg: number
  projection: 'persp' | 'ortho'
}

export const DEFAULT_CAMERA: OrbitCamera = {
  target: [200, 0, 120],
  distance: 2200,
  yawDeg: 42,
  pitchDeg: 24,
  fovDeg: 45,
  projection: 'persp',
}

export interface CameraBasis {
  position: Vec3
  forward: Vec3
  right: Vec3
  up: Vec3
}

const PITCH_LIMIT = 89.5

export function clampCamera(cam: OrbitCamera): OrbitCamera {
  return {
    ...cam,
    pitchDeg: clamp(cam.pitchDeg, -PITCH_LIMIT, PITCH_LIMIT),
    distance: clamp(cam.distance, 10, 5_000_000),
    fovDeg: clamp(cam.fovDeg, 10, 100),
  }
}

export function cameraBasis(cam: OrbitCamera): CameraBasis {
  const c = clampCamera(cam)
  const yaw = deg2rad(c.yawDeg)
  const pitch = deg2rad(c.pitchDeg)
  // 相机相对 target 的方向（Z-up 球坐标）：pitch=0 时水平环视。
  const dir: Vec3 = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)]
  const position = add(c.target, scale(dir, c.distance))
  const forward = normalize(scale(dir, -1))
  const worldUp: Vec3 = [0, 0, 1]
  let right = normalize(cross(forward, worldUp))
  if (length(right) < 1e-6) {
    // 正俯视/正仰视：forward 与 worldUp 共线，改用 +X 作为临时右向。
    right = [1, 0, 0]
  }
  const up = normalize(cross(right, forward))
  return { position, forward, right, up }
}

export interface ScreenPoint {
  x: number
  y: number
  /** 相机空间深度（mm，正数表示在相机前方）。 */
  depth: number
}

export interface Projected {
  x: number
  y: number
  depth: number
  /** false = 在相机背后，调用方必须整段丢弃而不是画到屏幕上。 */
  visible: boolean
}

/** 焦距（像素）：使用竖直视场角，保证窗口高度变化时纵向比例稳定。 */
export function focalPx(cam: OrbitCamera, view: ViewportSize): number {
  return view.height / 2 / Math.tan(deg2rad(cam.fovDeg) / 2)
}

export function projectPoint(cam: OrbitCamera, view: ViewportSize, p: Vec3, basis?: CameraBasis): Projected {
  const b = basis ?? cameraBasis(cam)
  const rel = sub(p, b.position)
  const xc = dot(rel, b.right)
  const yc = dot(rel, b.up)
  const zc = dot(rel, b.forward)
  const focal = focalPx(cam, view)
  if (cam.projection === 'ortho') {
    return {
      x: view.width / 2 + (xc / Math.max(focal, 1e-6)) * focal,
      y: view.height / 2 - (yc / Math.max(focal, 1e-6)) * focal,
      depth: zc,
      visible: true,
    }
  }
  if (zc <= 1e-3) {
    return { x: 0, y: 0, depth: zc, visible: false }
  }
  return {
    x: view.width / 2 + (xc / zc) * focal,
    y: view.height / 2 - (yc / zc) * focal,
    depth: zc,
    visible: true,
  }
}

/** 屏幕（CSS 像素，左上原点）→ 世界射线；用于拾取与拖动。 */
export function screenRay(cam: OrbitCamera, view: ViewportSize, sx: number, sy: number): { origin: Vec3; dir: Vec3 } {
  const b = cameraBasis(cam)
  const focal = focalPx(cam, view)
  const nx = (sx - view.width / 2) / focal
  const ny = (view.height / 2 - sy) / focal
  const dir = normalize(add(b.forward, add(scale(b.right, nx), scale(b.up, ny))))
  return { origin: b.position, dir }
}

/** 世界点 → 屏幕像素（不可见时返回 null，调用方据此跳过该图元）。 */
export function toScreen(cam: OrbitCamera, view: ViewportSize, p: Vec3, basis?: CameraBasis): ScreenPoint | null {
  const pr = projectPoint(cam, view, p, basis)
  if (!pr.visible) return null
  return { x: pr.x, y: pr.y, depth: pr.depth }
}

/** 屏幕上一像素对应的世界长度（用于把拖动手势换算成 mm）。 */
export function mmPerPixel(cam: OrbitCamera, view: ViewportSize, worldPoint: Vec3): number {
  const b = cameraBasis(cam)
  const pr = projectPoint(cam, view, worldPoint, b)
  const depth = Math.max(pr.depth, 1e-3)
  if (cam.projection === 'ortho') {
    return cam.distance / Math.max(view.height, 1)
  }
  return (2 * Math.tan(deg2rad(cam.fovDeg) / 2) * depth) / Math.max(view.height, 1)
}

export function orbitBy(cam: OrbitCamera, dxPx: number, dyPx: number): OrbitCamera {
  return clampCamera({
    ...cam,
    yawDeg: cam.yawDeg - dxPx * 0.35,
    pitchDeg: cam.pitchDeg + dyPx * 0.35,
  })
}

export function panBy(cam: OrbitCamera, view: ViewportSize, dxPx: number, dyPx: number): OrbitCamera {
  const b = cameraBasis(cam)
  const mmp = mmPerPixel(cam, view, cam.target)
  const delta = add(scale(b.right, -dxPx * mmp), scale(b.up, dyPx * mmp))
  return clampCamera({ ...cam, target: add(cam.target, delta) })
}

export function zoomBy(cam: OrbitCamera, wheelDelta: number): OrbitCamera {
  const factor = Math.exp(wheelDelta * 0.0015)
  return clampCamera({ ...cam, distance: cam.distance * factor })
}

/** 标准视图（视向立方与 1/3/7/5 快捷键共用；相机不入历史）。 */
export type StandardView = 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom' | 'iso'

export function standardView(cam: OrbitCamera, view: StandardView): OrbitCamera {
  switch (view) {
    case 'front':
      return clampCamera({ ...cam, yawDeg: 180, pitchDeg: 0 })
    case 'back':
      return clampCamera({ ...cam, yawDeg: 0, pitchDeg: 0 })
    case 'right':
      return clampCamera({ ...cam, yawDeg: 90, pitchDeg: 0 })
    case 'left':
      return clampCamera({ ...cam, yawDeg: -90, pitchDeg: 0 })
    case 'top':
      return clampCamera({ ...cam, yawDeg: -90, pitchDeg: 89.5 })
    case 'bottom':
      return clampCamera({ ...cam, yawDeg: -90, pitchDeg: -89.5 })
    case 'iso':
    default:
      return clampCamera({ ...cam, yawDeg: 42, pitchDeg: 24 })
  }
}

/**
 * 适应视图（`F`）：有选择→适应选择，无选择→适应整机；包围球留白 10%。
 * 取景只改相机（会话状态），**不入设计历史**（03 §5.4 #15）。
 */
export function fitView(cam: OrbitCamera, view: ViewportSize, box: Aabb): OrbitCamera {
  if (aabbIsEmpty(box)) return cam
  const center = aabbCenter(box)
  const radius = Math.max(aabbRadius(box), 1)
  const fov = deg2rad(clamp(cam.fovDeg, 10, 100))
  const vFov = fov
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(view.width, 1) / Math.max(view.height, 1))
  const limiting = Math.min(vFov, hFov)
  const distance = (radius * 1.1) / Math.max(Math.sin(limiting / 2), 1e-3)
  return clampCamera({ ...cam, target: center, distance })
}

/** 可见性判定：把包围球投到屏幕上，完全在视口外就跳过（视口外不浪费绘制）。 */
export function sphereOnScreen(cam: OrbitCamera, view: ViewportSize, center: Vec3, radius: number): boolean {
  const pr = projectPoint(cam, view, center)
  if (!pr.visible) {
    // 相机可能在球体内部：只要球心在背后但距离小于半径，仍可能有可见部分。
    const toCenter = distance(cam.target, center)
    return toCenter < radius
  }
  const mmp = mmPerPixel(cam, view, center)
  const rPx = radius / Math.max(mmp, 1e-6)
  return pr.x + rPx >= 0 && pr.x - rPx <= view.width && pr.y + rPx >= 0 && pr.y - rPx <= view.height
}

/** 拾取包围盒：相机射线与部件 OBB 的粗筛（细筛在 scene/pick.ts）。 */
export function pickAabb(cam: OrbitCamera, view: ViewportSize, sx: number, sy: number, box: Aabb): number | null {
  const ray = screenRay(cam, view, sx, sy)
  const c = aabbCenter(box)
  const half = v3(
    Math.max((box.max[0] - box.min[0]) / 2, 1e-3),
    Math.max((box.max[1] - box.min[1]) / 2, 1e-3),
    Math.max((box.max[2] - box.min[2]) / 2, 1e-3),
  )
  return rayAabb(ray, c, half)
}
