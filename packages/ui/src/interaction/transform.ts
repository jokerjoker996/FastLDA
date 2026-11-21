/**
 * Gizmo 与拖动会话（纯数学 + 纯命令构造，可在 node 里直跑）。
 *
 * 事务口径（01 §5.6.2 / 决策 D13，03 §5.3）：
 * - 按下 → `beginGizmoDrag`（只记手势起点，不改文档）；
 * - 每帧 → `frameCommandsForDrag` 生成 `component.set_frame` / `set_param`，交给
 *   `DragHandle.update(commands)`，由内核在 **shadow document** 上执行并返回候选文档；
 *   视口渲染候选文档，**绝不在这里改任何位姿**。
 * - 释放 → `commitOnce()`；`Esc` → `cancel()`。
 *
 * 提交一律写**绝对位姿**（frame 全量），不写增量：反复拖动不会累积浮点漂移（03 §9.1）。
 */

import type { ComponentId, ComponentLike, FrameLike, Vec3 } from '../ports'
import {
  add,
  clamp,
  eulerFromMat,
  invertTransform,
  closestPointOnAxis,
  cross,
  distance,
  dot,
  length,
  matFromAxisAngle,
  matMul,
  matMulVec,
  matOrthonormalize,
  matTranspose,
  normalize,
  rad2deg,
  rayPlaneT,
  scale,
  snapValue,
  sub,
  transformFromFrame,
  transformPoint,
  v3,
  type Mat3,
  type Transform,
} from '../math/vec'
import { mmPerPixel, projectPoint, screenRay, type OrbitCamera, type ViewportSize } from '../scene/camera'
import type { SceneModel } from '../scene/sceneModel'

export type GizmoMode = 'translate' | 'rotate' | 'scale'
export type GizmoSpace = 'world' | 'local'
export type AxisId = 'x' | 'y' | 'z'

export const AXIS_ORDER: readonly AxisId[] = ['x', 'y', 'z']

const UNIT: Record<AxisId, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }

/** Gizmo 的屏幕尺寸（像素）→ 世界长度（mm）。恒定手感，不随缩放变大变小。 */
export function gizmoLengthMm(camera: OrbitCamera, view: ViewportSize, center: Vec3): number {
  return Math.max(mmPerPixel(camera, view, center) * 96, 1e-3)
}

/** 三个轴的世界方向：world 空间用单位轴；local 空间用该部件自身旋转的列。 */
export function axisDirections(space: GizmoSpace, localRotation?: Mat3): Record<AxisId, Vec3> {
  if (space === 'world' || !localRotation) {
    return { x: UNIT.x, y: UNIT.y, z: UNIT.z }
  }
  return {
    x: normalize([localRotation[0], localRotation[3], localRotation[6]]),
    y: normalize([localRotation[1], localRotation[4], localRotation[7]]),
    z: normalize([localRotation[2], localRotation[5], localRotation[8]]),
  }
}

export interface GizmoHit {
  axis: AxisId
  /** 屏幕距离（像素），用于多轴接近时的优先级。 */
  screenDistancePx: number
}

function pointSegmentDistancePx(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax
  const vy = by - ay
  const len2 = vx * vx + vy * vy
  if (len2 < 1e-9) return Math.hypot(px - ax, py - ay)
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / len2, 0, 1)
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t))
}

/**
 * 命中 Gizmo 手柄：平移/缩放按屏幕线段距离，旋转按环上采样点距离。
 * 返回 null 表示没点到手柄（此时视口应做选择或轨道旋转）。
 */
export function hitGizmo(
  mode: GizmoMode,
  space: GizmoSpace,
  camera: OrbitCamera,
  view: ViewportSize,
  center: Vec3,
  sx: number,
  sy: number,
  localRotation?: Mat3,
  tolerancePx = 10,
): GizmoHit | null {
  const dirs = axisDirections(space, localRotation)
  const lenMm = gizmoLengthMm(camera, view, center)
  const c0 = projectPoint(camera, view, center)
  if (!c0.visible) return null
  let best: GizmoHit | null = null
  for (const axis of AXIS_ORDER) {
    const dir = dirs[axis]
    let d = Number.POSITIVE_INFINITY
    if (mode === 'rotate') {
      // 绕该轴的圆环：在垂直于轴的平面上采样 32 点，取屏幕最近距离。
      const helper: Vec3 = Math.abs(dir[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]
      const u = normalize(cross(dir, helper))
      const v = normalize(cross(dir, u))
      const r = lenMm * 0.85
      let prev: { x: number; y: number } | null = null
      for (let i = 0; i <= 32; i += 1) {
        const a = (i / 32) * Math.PI * 2
        const p = add(center, add(scale(u, Math.cos(a) * r), scale(v, Math.sin(a) * r)))
        const pr = projectPoint(camera, view, p)
        if (!pr.visible) {
          prev = null
          continue
        }
        if (prev) d = Math.min(d, pointSegmentDistancePx(sx, sy, prev.x, prev.y, pr.x, pr.y))
        prev = { x: pr.x, y: pr.y }
      }
    } else {
      const tip = projectPoint(camera, view, add(center, scale(dir, lenMm)))
      if (!tip.visible) continue
      d = pointSegmentDistancePx(sx, sy, c0.x, c0.y, tip.x, tip.y)
    }
    if (d <= tolerancePx && (!best || d < best.screenDistancePx)) {
      best = { axis, screenDistancePx: d }
    }
  }
  return best
}

// ───────────────────────────── 拖动会话 ─────────────────────────────

export interface DragBegin {
  mode: GizmoMode
  space: GizmoSpace
  axis: AxisId
  /** gizmo 原点（世界 mm）。 */
  center: Vec3
  /** 被拖轴的世界单位方向。 */
  axisDir: Vec3
  pointer: { x: number; y: number }
  /** 平移：按下瞬间沿轴的参数（`closestPointOnAxis`）。 */
  startT: number | null
  /** 旋转：按下瞬间在环平面里的角度（deg）。 */
  startAngleDeg: number | null
  /** 缩放：按下瞬间指针到 gizmo 中心的屏幕距离（px）。 */
  startRadiusPx: number
}

export function beginGizmoDrag(args: {
  mode: GizmoMode
  space: GizmoSpace
  axis: AxisId
  camera: OrbitCamera
  view: ViewportSize
  center: Vec3
  sx: number
  sy: number
  localRotation?: Mat3
}): DragBegin {
  const dirs = axisDirections(args.space, args.localRotation)
  const axisDir = dirs[args.axis]
  const ray = screenRay(args.camera, args.view, args.sx, args.sy)
  const startT = closestPointOnAxis(ray, args.center, axisDir)
  const angle = angleOnRing(ray.origin, ray.dir, args.center, axisDir)
  const c0 = projectPoint(args.camera, args.view, args.center)
  const startRadiusPx = c0.visible ? Math.hypot(args.sx - c0.x, args.sy - c0.y) : 1
  return {
    mode: args.mode,
    space: args.space,
    axis: args.axis,
    center: args.center,
    axisDir,
    pointer: { x: args.sx, y: args.sy },
    startT,
    startAngleDeg: angle,
    startRadiusPx: Math.max(startRadiusPx, 1),
  }
}

function ringBasis(axisDir: Vec3): { u: Vec3; v: Vec3 } {
  const helper: Vec3 = Math.abs(axisDir[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]
  const u = normalize(cross(axisDir, helper))
  const v = normalize(cross(axisDir, u))
  return { u, v }
}

function angleOnRing(origin: Vec3, dir: Vec3, center: Vec3, axisDir: Vec3): number | null {
  const ray = { origin, dir }
  const t = rayPlaneT(ray, center, axisDir)
  if (t === null) return null
  const hit = add(ray.origin, scale(ray.dir, t))
  const { u, v } = ringBasis(axisDir)
  const rel = sub(hit, center)
  return rad2deg(Math.atan2(dot(rel, v), dot(rel, u)))
}

/** 平移距离（mm，沿被拖轴）。轴与视线近似平行时退化到屏幕空间，避免数值爆炸。 */
export function dragTranslateMm(
  begin: DragBegin,
  camera: OrbitCamera,
  view: ViewportSize,
  sx: number,
  sy: number,
  snapMm = 0,
): number {
  const ray = screenRay(camera, view, sx, sy)
  const t = closestPointOnAxis(ray, begin.center, begin.axisDir)
  let delta: number
  if (t !== null && begin.startT !== null) {
    delta = t - begin.startT
  } else {
    // 退化路径：把轴投影到屏幕，用像素位移 × 每像素毫米数换算。
    const c0 = projectPoint(camera, view, begin.center)
    const c1 = projectPoint(camera, view, add(begin.center, scale(begin.axisDir, 1)))
    const scale1 = c0.visible && c1.visible ? Math.hypot(c1.x - c0.x, c1.y - c0.y) : 0
    const mmp = mmPerPixel(camera, view, begin.center)
    const px = sx - begin.pointer.x
    const py = sy - begin.pointer.y
    delta = scale1 > 1e-6 ? (px * ((c1.x - c0.x) / scale1) + py * ((c1.y - c0.y) / scale1)) / scale1 : px * mmp
  }
  return snapMm > 0 ? snapValue(delta, snapMm) : Math.round(delta * 1e4) / 1e4
}

/** 旋转角（deg，右手定则绕被拖轴；世界系）。 */
export function dragRotateDeg(
  begin: DragBegin,
  camera: OrbitCamera,
  view: ViewportSize,
  sx: number,
  sy: number,
  snapDeg = 0,
): number {
  const ray = screenRay(camera, view, sx, sy)
  const angle = angleOnRing(ray.origin, ray.dir, begin.center, begin.axisDir)
  if (angle === null || begin.startAngleDeg === null) {
    return 0
  }
  let delta = angle - begin.startAngleDeg
  while (delta > 180) delta -= 360
  while (delta < -180) delta += 360
  return snapDeg > 0 ? snapValue(delta, snapDeg) : Math.round(delta * 1e4) / 1e4
}

/** 等比缩放倍率（以按下时的指针半径为准）。 */
export function dragScaleFactor(
  begin: DragBegin,
  camera: OrbitCamera,
  view: ViewportSize,
  sx: number,
  sy: number,
  snapStep = 0,
): number {
  const c0 = projectPoint(camera, view, begin.center)
  const radius = c0.visible ? Math.hypot(sx - c0.x, sy - c0.y) : begin.startRadiusPx
  let factor = radius / begin.startRadiusPx
  if (!Number.isFinite(factor) || factor <= 0) factor = 1
  if (snapStep > 0) factor = snapValue(factor, snapStep)
  return clamp(factor, 0.05, 20)
}

// ───────────────────────────── 拖动 → 绝对位姿 ─────────────────────────────

export interface FrameTarget {
  component: ComponentLike
  /** 父级世界变换；顶层部件为 identity。 */
  parentWorld: Transform
}

export interface FramePatch {
  componentId: ComponentId
  frame: FrameLike
}

function roundVec(v: Vec3, digits = 4): Vec3 {
  const f = 10 ** digits
  return [Math.round(v[0] * f) / f, Math.round(v[1] * f) / f, Math.round(v[2] * f) / f]
}

function eulerFromRotation(m: Mat3): Vec3 {
  const e = eulerFromMat(matOrthonormalize(m))
  return roundVec([e[0], e[1], e[2]], 4)
}

/**
 * 世界平移 → 每个目标的新 frame（绝对位姿）。
 * `frame.position` 是**父级相对**坐标，所以世界位移必须经父级逆变换回父级系。
 */
export function translateFrames(targets: readonly FrameTarget[], worldDelta: Vec3): FramePatch[] {
  return targets.map(({ component, parentWorld }) => {
    const inv = invertTransform(parentWorld)
    const localDelta = scale(matMulVec(inv.r, worldDelta), inv.s)
    return {
      componentId: component.id,
      frame: {
        ...component.frame,
        position: roundVec(add(component.frame.position, localDelta)),
      },
    }
  })
}

/**
 * 旋转 → 每个目标的新 frame。
 * - `world`：绕 gizmo 中心旋转，位置也随之绕点旋转（多选整体旋转的手感）；
 * - `local`：各部件绕**自身**对应轴旋转，位置不变。
 */
export function rotateFrames(
  targets: readonly FrameTarget[],
  center: Vec3,
  axisDir: Vec3,
  deg: number,
  space: GizmoSpace,
): FramePatch[] {
  const deltaR = matFromAxisAngle(axisDir, deg)
  return targets.map(({ component, parentWorld }) => {
    const local = transformFromFrame(component.frame)
    const worldR = matMul(parentWorld.r, local.r)
    const worldPos = transformPoint(parentWorld, component.frame.position)
    if (space === 'world') {
      const newWorldR = matMul(deltaR, worldR)
      const rel = sub(worldPos, center)
      const newWorldPos = add(center, matMulVec(deltaR, rel))
      const inv = invertTransform(parentWorld)
      const newLocalPos = scale(matMulVec(inv.r, sub(newWorldPos, parentWorld.t)), inv.s)
      return {
        componentId: component.id,
        frame: {
          ...component.frame,
          position: roundVec(newLocalPos),
          rotationDeg: eulerFromRotation(matMul(matTranspose(parentWorld.r), newWorldR)),
        },
      }
    }
    // 局部旋转：delta 在部件自身坐标系里，右乘。
    const localAxis = normalize(matMulVec(matTranspose(local.r), axisDir))
    const localDelta = matFromAxisAngle(localAxis, deg)
    const newLocalR = matMul(local.r, localDelta)
    return {
      componentId: component.id,
      frame: {
        ...component.frame,
        rotationDeg: eulerFromRotation(newLocalR),
      },
    }
  })
}

/**
 * 等比缩放 → 新 frame（只写 `frame.scale`，三分量恒相等）。
 * **只允许无参数化模型的导入资产走这条路**（01 不变量 I15/I16）；
 * 参数化部件必须走 `scaleParamTargets` 映射到语义参数。
 */
export function scaleFrames(targets: readonly FrameTarget[], factor: number): FramePatch[] {
  const f = clamp(factor, 0.05, 20)
  return targets.map(({ component }) => {
    const base = component.frame.scale?.[0] ?? 1
    const s = Math.round(base * f * 1e6) / 1e6
    return {
      componentId: component.id,
      frame: { ...component.frame, scale: [s, s, s] },
    }
  })
}

/**
 * 缩放 Gizmo 对**参数化部件**的落点（01 §5.6.5(a)）：把倍率翻译成该族的主尺寸参数。
 * 返回空数组表示该部件没有可缩放参数，调用方应改用 `scaleFrames`（无参数化资产）
 * 或直接禁用（未知类型保守处理）。
 */
export function scaleParamOf(component: ComponentLike): string | null {
  const params = component.params ?? {}
  const has = (key: string): boolean => typeof params[key] === 'number'
  switch (component.type) {
    case 'rot':
    case 'prop':
      return has('diameter') ? 'diameter' : null
    case 'duct':
      return has('innerDiameter') ? 'innerDiameter' : has('diameter') ? 'diameter' : null
    case 'arm':
      return has('diameter') ? 'diameter' : has('length') ? 'length' : null
    case 'body':
      return has('length') ? 'length' : null
    case 'wing': {
      const mode = params['wingMode']
      if (mode === 'sections') return null
      return has('span') ? 'span' : null
    }
    default:
      return null
  }
}

export interface ParamPatch {
  componentId: ComponentId
  param: string
  value: number
}

/** 缩放倍率 → 语义参数的绝对值（保留 3 位小数，避免写进文档的浮点噪声）。 */
export function scaleParamPatches(
  targets: readonly { component: ComponentLike }[],
  factor: number,
  limits?: (component: ComponentLike, param: string) => { min?: number; max?: number } | undefined,
): ParamPatch[] {
  const out: ParamPatch[] = []
  for (const { component } of targets) {
    const param = scaleParamOf(component)
    if (!param) continue
    const current = component.params[param]
    if (typeof current !== 'number' || !Number.isFinite(current)) continue
    const next = current * clamp(factor, 0.05, 20)
    const lim = limits?.(component, param)
    const value = Math.round(clamp(next, lim?.min ?? 1e-6, lim?.max ?? 1e9) * 1000) / 1000
    out.push({ componentId: component.id, param, value })
  }
  return out
}

// ───────────────────────────── 拖动数值浮层 ─────────────────────────────

/** 拖动中的数值浮层文案（**不常驻**，只在手势内显示，03 §1.2）。 */
export function dragHudText(
  mode: GizmoMode,
  axis: AxisId,
  value: number,
  unitOverride?: string,
): string {
  const axisLabel = axis.toUpperCase()
  if (mode === 'translate') return `${axisLabel} ${Math.round(value)} mm`
  if (mode === 'rotate') return `${axisLabel} ${Math.round(value * 10) / 10}°`
  return `等比 ${(value * 100).toFixed(0)}%${unitOverride ? ` ${unitOverride}` : ''}`
}

/** 手势是否已经"动过"（用于区分单击与拖动，避免一次点击也压一条历史）。 */
export function isMeaningfulDrag(begin: DragBegin, camera: OrbitCamera, view: ViewportSize, sx: number, sy: number): boolean {
  const px = Math.hypot(sx - begin.pointer.x, sy - begin.pointer.y)
  if (px < 3) return false
  const mmp = mmPerPixel(camera, view, begin.center)
  return px * mmp > 0.5
}

export interface GizmoSceneSummary {
  /** 选择集中心（gizmo 原点）。 */
  center: Vec3
  /** 选择集半径，用于自适应手柄长度下限。 */
  radius: number
}

/** 多选时 gizmo 挂在选择集中点（与 03 验收 A-03 一致）。 */
export function gizmoSummary(scene: SceneModel, ids: readonly ComponentId[]): GizmoSceneSummary | null {
  const parts = ids.map((id) => scene.byId[id]).filter((p): p is NonNullable<typeof p> => Boolean(p))
  if (parts.length === 0) return null
  let center: Vec3 = v3(0, 0, 0)
  for (const p of parts) center = add(center, p.center)
  center = scale(center, 1 / parts.length)
  const radius = Math.max(...parts.map((p) => distance(p.center, center)), 1)
  return { center, radius }
}
