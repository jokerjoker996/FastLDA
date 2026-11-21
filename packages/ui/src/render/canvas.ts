/**
 * 视口绘制（Canvas 2D 画家算法）。
 *
 * 技术取舍（**必须写清楚，否则后人会误判为"忘了用 three"**）：
 * 首版的三维视口用 Canvas 2D + 手写投影实现，而不是 three.js / R3F，原因是：
 * 1. 概念几何的显示数据本来就来自 `params`（长方体/桨盘/翼面），不需要 PBR、骨骼、LOD；
 * 2. 纯函数投影 + 多边形排序可以在 **node / happy-dom 里跑单元测试**，WebGL 不能；
 * 3. `three` 的 `TransformControls` 生命周期（按下预览/释放提交/Esc 复位）需要自建薄适配层，
 *    而该适配层同样是三维矩阵数学——这部分无论如何都要自己写并测试。
 * 迁移路径：`scene/camera.ts` 与 `scene/pick.ts` 的投影/拾取 API 与渲染器无关，
 * 将来换 three 只需替换本文件与 `Viewport.tsx` 的绘制层。
 *
 * 坐标：世界 mm、Z-up；屏幕 CSS 像素、左上原点。
 */

import type { Vec3 } from '../ports'
import { COLORS, FONT, PART_COLORS } from '../styles/tokens'
import { cameraBasis, projectPoint, type OrbitCamera, type ViewportSize } from '../scene/camera'
import { axisDirections, gizmoLengthMm, type AxisId, type GizmoMode, type GizmoSpace } from '../interaction/transform'
import type { SceneModel, ScenePart } from '../scene/sceneModel'
import { add, dot, normalize, scale, type Mat3 } from '../math/vec'

export interface GizmoRender {
  center: Vec3
  mode: GizmoMode
  space: GizmoSpace
  /** 高亮轴（悬停或拖动中）。 */
  activeAxis: AxisId | null
  localRotation?: Mat3
}

export interface RenderInput {
  view: ViewportSize
  camera: OrbitCamera
  scene: SceneModel
  selection: readonly string[]
  hoverId: string | null
  wireframe: boolean
  transparent: boolean
  showGround: boolean
  gizmo: GizmoRender | null
  /** AI 预览高亮（未接受前）。 */
  previewIds?: readonly string[]
}

const LIGHT: Vec3 = normalize([0.45, 0.62, 0.64])

interface FaceItem {
  points: { x: number; y: number }[]
  depth: number
  fill: string
  stroke: string | null
  lineWidth: number
}

export function renderViewport(ctx: CanvasRenderingContext2D, input: RenderInput): void {
  const { view, camera, scene } = input
  ctx.save()
  ctx.clearRect(0, 0, view.width, view.height)
  ctx.fillStyle = COLORS.bg
  ctx.fillRect(0, 0, view.width, view.height)
  const basis = cameraBasis(camera)

  if (input.showGround) drawGround(ctx, input, basis)
  drawOriginTriad(ctx, input, basis)

  const selected = new Set(input.selection)
  const preview = new Set(input.previewIds ?? [])
  const items: FaceItem[] = []

  for (const part of scene.parts) {
    if (!part.visible) continue
    const isSelected = selected.has(part.id)
    const isHover = input.hoverId === part.id
    const isPreview = preview.has(part.id)
    const baseColor = isPreview ? COLORS.ai : PART_COLORS[part.kind] ?? PART_COLORS['generic'] ?? '#7d8794'

    if (input.wireframe) {
      for (const face of part.faces) {
        const projected = projectPolygon(face.points, camera, view, basis)
        if (!projected) continue
        items.push({
          points: projected.points,
          depth: projected.depth,
          fill: 'transparent',
          stroke: isSelected ? COLORS.accent : baseColor,
          lineWidth: isSelected ? 1.6 : 0.8,
        })
      }
    } else {
      for (const face of part.faces) {
        const projected = projectPolygon(face.points, camera, view, basis)
        if (!projected) continue
        const light = Math.abs(dot(face.normal, LIGHT))
        const shade = 0.45 + 0.55 * light
        const fill = shadeColor(baseColor, shade)
        items.push({
          points: projected.points,
          depth: projected.depth,
          fill,
          stroke: isSelected ? COLORS.accent : isHover ? COLORS.borderStrong : null,
          lineWidth: isSelected ? 1.8 : 1,
        })
      }
    }

    // 选中/悬停：加描边轮廓（不依赖颜色区分，S-6）
    if ((isSelected || isHover) && part.outline.length > 1) {
      const stroke = isSelected ? COLORS.accent : COLORS.textDim
      ctx.save()
      ctx.strokeStyle = stroke
      ctx.lineWidth = isSelected ? 2 : 1.2
      ctx.beginPath()
      let started = false
      for (const p of part.outline) {
        const pr = projectPoint(camera, view, p, basis)
        if (!pr.visible) {
          started = false
          continue
        }
        if (!started) {
          ctx.moveTo(pr.x, pr.y)
          started = true
        } else {
          ctx.lineTo(pr.x, pr.y)
        }
      }
      ctx.stroke()
      ctx.restore()
    }
  }

  items.sort((a, b) => b.depth - a.depth)
  for (const item of items) {
    ctx.beginPath()
    const first = item.points[0]
    if (!first) continue
    ctx.moveTo(first.x, first.y)
    for (let i = 1; i < item.points.length; i += 1) {
      const p = item.points[i]
      if (p) ctx.lineTo(p.x, p.y)
    }
    ctx.closePath()
    if (item.fill !== 'transparent') {
      ctx.globalAlpha = input.transparent && item.stroke === null ? 0.55 : 1
      ctx.fillStyle = item.fill
      ctx.fill()
      ctx.globalAlpha = 1
    }
    if (item.stroke) {
      ctx.strokeStyle = item.stroke
      ctx.lineWidth = item.lineWidth
      ctx.stroke()
    }
  }

  if (input.gizmo) drawGizmo(ctx, input, basis)
  drawAxisCube(ctx, input)
  ctx.restore()
}

function projectPolygon(
  points: readonly Vec3[],
  camera: OrbitCamera,
  view: ViewportSize,
  basis: ReturnType<typeof cameraBasis>,
): { points: { x: number; y: number }[]; depth: number } | null {
  const out: { x: number; y: number }[] = []
  let depth = 0
  for (const p of points) {
    const pr = projectPoint(camera, view, p, basis)
    if (!pr.visible) return null
    out.push({ x: pr.x, y: pr.y })
    depth += pr.depth
  }
  if (out.length < 3) return null
  return { points: out, depth: depth / out.length }
}

function shadeColor(hex: string, factor: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m || !m[1]) return hex
  const n = parseInt(m[1], 16)
  const r = Math.min(255, Math.round(((n >> 16) & 255) * factor))
  const g = Math.min(255, Math.round(((n >> 8) & 255) * factor))
  const b = Math.min(255, Math.round((n & 255) * factor))
  return `rgb(${r},${g},${b})`
}

function drawGround(ctx: CanvasRenderingContext2D, input: RenderInput, basis: ReturnType<typeof cameraBasis>): void {
  const { camera, view } = input
  const extent = Math.max(camera.distance * 1.2, 500)
  const rawStep = extent / 12
  const pow = 10 ** Math.floor(Math.log10(Math.max(rawStep, 1)))
  const step = Math.max(pow * (rawStep / pow > 5 ? 5 : rawStep / pow > 2 ? 2 : 1), 5)
  const half = Math.ceil(extent / step) * step
  ctx.save()
  ctx.lineWidth = 1
  for (let i = -half; i <= half; i += step) {
    const isAxis = Math.abs(i) < 1e-6
    ctx.strokeStyle = isAxis ? COLORS.borderStrong : COLORS.border
    drawWorldLine(ctx, camera, view, basis, [i, -half, 0], [i, half, 0])
    drawWorldLine(ctx, camera, view, basis, [-half, i, 0], [half, i, 0])
  }
  ctx.restore()
}

function drawWorldLine(
  ctx: CanvasRenderingContext2D,
  camera: OrbitCamera,
  view: ViewportSize,
  basis: ReturnType<typeof cameraBasis>,
  a: Vec3,
  b: Vec3,
): void {
  const pa = projectPoint(camera, view, a, basis)
  const pb = projectPoint(camera, view, b, basis)
  if (!pa.visible || !pb.visible) return
  ctx.beginPath()
  ctx.moveTo(pa.x, pa.y)
  ctx.lineTo(pb.x, pb.y)
  ctx.stroke()
}

function drawOriginTriad(ctx: CanvasRenderingContext2D, input: RenderInput, basis: ReturnType<typeof cameraBasis>): void {
  const { camera, view } = input
  const len = gizmoLengthMm(camera, view, [0, 0, 0]) * 0.9
  ctx.save()
  ctx.lineWidth = 1.4
  const triad: [Vec3, string][] = [
    [[len, 0, 0], '#c8695f'],
    [[0, len, 0], '#5fa96b'],
    [[0, 0, len], '#5f8fc8'],
  ]
  for (const [dir, color] of triad) {
    const pa = projectPoint(camera, view, [0, 0, 0], basis)
    const pb = projectPoint(camera, view, dir, basis)
    if (!pa.visible || !pb.visible) continue
    ctx.strokeStyle = color
    ctx.beginPath()
    ctx.moveTo(pa.x, pa.y)
    ctx.lineTo(pb.x, pb.y)
    ctx.stroke()
  }
  ctx.restore()
}

function drawGizmo(ctx: CanvasRenderingContext2D, input: RenderInput, basis: ReturnType<typeof cameraBasis>): void {
  const gizmo = input.gizmo
  if (!gizmo) return
  const { camera, view } = input
  const dirs = axisDirections(gizmo.space, gizmo.localRotation)
  const len = gizmoLengthMm(camera, view, gizmo.center)
  const center = projectPoint(camera, view, gizmo.center, basis)
  if (!center.visible) return

  for (const axis of ['x', 'y', 'z'] as AxisId[]) {
    const dir = dirs[axis]
    const active = gizmo.activeAxis === axis
    const color = active ? COLORS.accent : COLORS.textDim
    ctx.save()
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = active ? 2.4 : 1.4
    if (gizmo.mode === 'rotate') {
      // 旋转环：垂直于轴的圆
      const helper: Vec3 = Math.abs(dir[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]
      const u = normalize(crossVec(dir, helper))
      const v = normalize(crossVec(dir, u))
      const r = len * 0.85
      ctx.beginPath()
      let started = false
      for (let i = 0; i <= 48; i += 1) {
        const a = (i / 48) * Math.PI * 2
        const p = add(gizmo.center, add(scale(u, Math.cos(a) * r), scale(v, Math.sin(a) * r)))
        const pr = projectPoint(camera, view, p, basis)
        if (!pr.visible) {
          started = false
          continue
        }
        if (!started) {
          ctx.moveTo(pr.x, pr.y)
          started = true
        } else ctx.lineTo(pr.x, pr.y)
      }
      ctx.stroke()
    } else {
      const tip = projectPoint(camera, view, add(gizmo.center, scale(dir, len)), basis)
      if (!tip.visible) {
        ctx.restore()
        continue
      }
      ctx.beginPath()
      ctx.moveTo(center.x, center.y)
      ctx.lineTo(tip.x, tip.y)
      ctx.stroke()
      if (gizmo.mode === 'translate') {
        ctx.beginPath()
        ctx.arc(tip.x, tip.y, active ? 5 : 4, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.beginPath()
        ctx.rect(tip.x - 4, tip.y - 4, 8, 8)
        ctx.stroke()
      }
      ctx.font = FONT.aux
      ctx.fillText(axis.toUpperCase(), tip.x + 6, tip.y - 6)
    }
    ctx.restore()
  }

  // 中心点
  ctx.beginPath()
  ctx.fillStyle = COLORS.text
  ctx.arc(center.x, center.y, 2.4, 0, Math.PI * 2)
  ctx.fill()
}

function crossVec(a: Vec3, b: Vec3): Vec3 {
  // 使用与 math/vec 相同的约定，避免在绘制层再引一份实现。
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** 右上角视向立方（前/右/顶/轴测）。命中判定在组件层按正方形区域做，这里只画。 */
function drawAxisCube(ctx: CanvasRenderingContext2D, input: RenderInput): void {
  const { camera, view } = input
  const size = 54
  const x = view.width - size - 12
  const y = 12
  ctx.save()
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.strokeStyle = COLORS.border
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.rect(x, y, size, size)
  ctx.fill()
  ctx.stroke()

  const origin = { x: x + size / 2, y: y + size / 2 }
  const r = size / 2 - 10
  const cam = cameraBasis(camera)
  const axes: [Vec3, string, string][] = [
    [[1, 0, 0], 'X', '#c8695f'],
    [[0, 1, 0], 'Y', '#5fa96b'],
    [[0, 0, 1], 'Z', '#5f8fc8'],
  ]
  for (const [dir, label, color] of axes) {
    const sx = dot(dir, cam.right)
    const sy = dot(dir, cam.up)
    const px = origin.x + sx * r
    const py = origin.y - sy * r
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(origin.x, origin.y)
    ctx.lineTo(px, py)
    ctx.stroke()
    ctx.font = FONT.aux
    ctx.fillText(label, px + (px >= origin.x ? 2 : -10), py + (py >= origin.y ? 10 : -2))
  }
  ctx.restore()
}

/** 视向立方命中区域（左上角原点 CSS 像素）；返回标准视图名。 */
export function hitAxisCube(view: ViewportSize, sx: number, sy: number): 'front' | 'right' | 'top' | 'iso' | null {
  const size = 54
  const x = view.width - size - 12
  const y = 12
  if (sx < x || sx > x + size || sy < y || sy > y + size) return null
  const cx = x + size / 2
  const cy = y + size / 2
  const dx = sx - cx
  const dy = sy - cy
  if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return 'top'
  if (dy > Math.abs(dx)) return 'front'
  if (dx > Math.abs(dy)) return 'right'
  return 'iso'
}

/** 导出用：把场景按当前相机画一遍（AI 视口采集只截 canvas，不截整窗，03 §5.10）。 */
export function renderForCapture(ctx: CanvasRenderingContext2D, input: RenderInput): void {
  renderViewport(ctx, { ...input, gizmo: null })
}

/** 快速命中测试用：部件在屏幕上的近似包围半径（像素）。 */
export function partScreenRadius(part: ScenePart, camera: OrbitCamera, view: ViewportSize): number {
  const c = projectPoint(camera, view, part.center)
  if (!c.visible) return 0
  const edge = projectPoint(camera, view, add(part.center, [part.radius, 0, 0]))
  if (!edge.visible) return 0
  return Math.abs(edge.x - c.x)
}
