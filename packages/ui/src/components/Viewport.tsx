/**
 * 三维视口（选择 / Gizmo 拖动 / 轨道相机 / 拾取 / 视向立方）。
 *
 * 与命令系统的边界（03 §5.4 自查）：
 * - 拖动只走 `store.startDrag → updateDrag → commitDrag/cancelDrag`，**不逐帧 commit**；
 * - 拖动中视口渲染的是 store 里那份**候选文档**（`candidate`），视口不自造位姿；
 * - 相机、选择、隐藏都是会话状态，不进设计历史。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { buildScene, selectionCenter, worldTransforms } from '../scene/sceneModel'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { hitAxisCube, renderViewport } from '../render/canvas'
import { pickAt } from '../scene/pick'
import {
  beginGizmoDrag,
  dragHudText,
  dragRotateDeg,
  dragScaleFactor,
  dragTranslateMm,
  hitGizmo,
  isMeaningfulDrag,
  rotateFrames,
  scaleFrames,
  translateFrames,
  type AxisId,
  type DragBegin,
  type FrameTarget,
} from '../interaction/transform'
import { scaleFramesOnAxis, semanticScalePatches } from '../interaction/scale'
import { isolateSingleComponentFrames } from '../interaction/isolation'
import { setFrameCommands, setParamCommands } from '../commands/builders'
import { IDENTITY_TRANSFORM, scale, type Transform } from '../math/vec'
import type { DocumentLike } from '../ports'

interface Size {
  width: number
  height: number
}

type Gesture =
  | { kind: 'orbit'; lastX: number; lastY: number }
  | { kind: 'pan'; lastX: number; lastY: number }
  | {
      kind: 'gizmo'
      begin: DragBegin
      mode: 'translate' | 'rotate' | 'scale'
      axis: AxisId
      targets: FrameTarget[]
      meaningful: boolean
      label: string
    }

export function Viewport(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const [size, setSize] = useState<Size>({ width: 640, height: 480 })
  const [hoverGizmo, setHoverGizmo] = useState<AxisId | null>(null)
  const [hudPoint, setHudPoint] = useState<{ x: number; y: number } | null>(null)

  const doc = snap.candidate ?? snap.document
  const scene = useMemo(
    () => buildScene(doc, { hiddenIds: snap.hiddenIds, isolatedIds: snap.isolatedIds, lod: snap.drag ? 'preview' : 'final' }),
    [doc, snap.hiddenIds, snap.isolatedIds, snap.drag],
  )
  const gizmoCenter = useMemo(() => (snap.selection.length > 0 ? selectionCenter(scene, snap.selection) : null), [scene, snap.selection])
  const primaryRotation = useMemo(() => {
    const primary = snap.selection[snap.selection.length - 1]
    const part = primary ? scene.byId[primary] : undefined
    return part?.transform.r
  }, [scene, snap.selection])

  // ── 尺寸与设备像素比 ──
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = (): void => {
      const rect = el.getBoundingClientRect()
      const next = { width: Math.max(Math.round(rect.width), 1), height: Math.max(Math.round(rect.height), 1) }
      setSize(next)
      store.setViewportSize(next.width, next.height)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [store])

  // ── 绘制 ──
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const pxWidth = Math.round(size.width * dpr)
    const pxHeight = Math.round(size.height * dpr)
    if (canvas.width !== pxWidth) canvas.width = pxWidth
    if (canvas.height !== pxHeight) canvas.height = pxHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    renderViewport(ctx, {
      view: { width: size.width, height: size.height, dpr },
      camera: snap.camera,
      scene,
      selection: snap.selection,
      hoverId: snap.hoverId,
      wireframe: snap.view.wireframe,
      transparent: snap.view.transparent,
      showGround: snap.view.showGround,
      gizmo:
        gizmoCenter && snap.selection.length > 0
          ? {
              center: gizmoCenter,
              mode: snap.transformMode,
              space: snap.transformSpace,
              activeAxis: snap.drag?.axis ?? hoverGizmo,
              localRotation: snap.transformSpace === 'local' ? primaryRotation : undefined,
            }
          : null,
    })
  }, [scene, size, snap.camera, snap.selection, snap.hoverId, snap.view, snap.transformMode, snap.transformSpace, snap.drag, gizmoCenter, hoverGizmo, primaryRotation])

  const pointerPos = useCallback((event: ReactPointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }, [])

  const targetsForSelection = useCallback(
    (document: DocumentLike): FrameTarget[] => {
      const transforms = worldTransforms(document)
      const out: FrameTarget[] = []
      for (const id of snap.selection) {
        const comp = document.components[id]
        if (!comp) continue
        const parent: Transform = comp.parentId && transforms[comp.parentId] ? (transforms[comp.parentId] as Transform) : IDENTITY_TRANSFORM
        out.push({ component: comp, parentWorld: parent })
      }
      return out
    },
    [snap.selection],
  )

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const pos = pointerPos(event)
      const view = { width: size.width, height: size.height }
      // 视向立方优先（它压在视口右上角）
      const cube = hitAxisCube(view, pos.x, pos.y)
      if (cube) {
        store.applyStandardView(cube)
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)

      if (event.button === 1 || (event.button === 0 && (event.shiftKey || event.altKey) && snap.selection.length === 0)) {
        gestureRef.current = { kind: 'pan', lastX: pos.x, lastY: pos.y }
        return
      }
      if (event.button !== 0) return

      // 1) Gizmo 手柄
      if (gizmoCenter && snap.selection.length > 0) {
        const hit = hitGizmo(
          snap.transformMode,
          snap.transformSpace,
          snap.camera,
          view,
          gizmoCenter,
          pos.x,
          pos.y,
          snap.transformSpace === 'local' ? primaryRotation : undefined,
        )
        if (hit) {
          const begin = beginGizmoDrag({
            mode: snap.transformMode,
            space: snap.transformSpace,
            axis: hit.axis,
            camera: snap.camera,
            view,
            center: gizmoCenter,
            sx: pos.x,
            sy: pos.y,
            localRotation: snap.transformSpace === 'local' ? primaryRotation : undefined,
          })
          const targets = targetsForSelection(snap.document)
          gestureRef.current = {
            kind: 'gizmo',
            begin,
            mode: snap.transformMode,
            axis: hit.axis,
            targets,
            meaningful: false,
            label: `${labelForMode(snap.transformMode)} ${hit.axis.toUpperCase()}`,
          }
          store.startDrag(`${labelForMode(snap.transformMode)} ${snap.selection.length} 个部件`, snap.transformMode, hit.axis)
          setHudPoint(pos)
          return
        }
      }

      // 2) 拾取部件
      const hit = pickAt(scene, snap.camera, view, pos.x, pos.y, { hiddenIds: snap.hiddenIds })
      if (hit) {
        if (event.shiftKey || event.ctrlKey || event.metaKey) store.toggleSelect(hit.componentId)
        else store.select([hit.componentId])
        return
      }
      // 3) 空白：取消选择并开始轨道旋转
      store.clearSelection()
      gestureRef.current = { kind: 'orbit', lastX: pos.x, lastY: pos.y }
    },
    [gizmoCenter, pointerPos, primaryRotation, scene, size.height, size.width, snap.camera, snap.document, snap.hiddenIds, snap.selection, snap.transformMode, snap.transformSpace, store, targetsForSelection],
  )

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const pos = pointerPos(event)
      const view = { width: size.width, height: size.height }
      const gesture = gestureRef.current
      if (!gesture) {
        // 悬停：先试 gizmo，再试部件（只在需要高亮时更新，减少重渲染）
        if (gizmoCenter && snap.selection.length > 0) {
          const hit = hitGizmo(
            snap.transformMode,
            snap.transformSpace,
            snap.camera,
            view,
            gizmoCenter,
            pos.x,
            pos.y,
            snap.transformSpace === 'local' ? primaryRotation : undefined,
          )
          setHoverGizmo(hit ? hit.axis : null)
        }
        const picked = pickAt(scene, snap.camera, view, pos.x, pos.y, { hiddenIds: snap.hiddenIds })
        store.setHover(picked ? picked.componentId : null)
        return
      }
      if (gesture.kind === 'orbit') {
        store.orbit(pos.x - gesture.lastX, pos.y - gesture.lastY)
        gesture.lastX = pos.x
        gesture.lastY = pos.y
        return
      }
      if (gesture.kind === 'pan') {
        store.pan(view, pos.x - gesture.lastX, pos.y - gesture.lastY)
        gesture.lastX = pos.x
        gesture.lastY = pos.y
        return
      }

      // Gizmo 拖动：先算增量 → 生成绝对位姿命令 → 交给内核在 shadow document 上执行
      setHudPoint(pos)
      const snapMm = snap.snapEnabled ? snap.snapStepMm : 0
      const snapDeg = snap.snapEnabled ? snap.snapStepDeg : 0
      if (!gesture.meaningful && !isMeaningfulDrag(gesture.begin, snap.camera, view, pos.x, pos.y)) return
      gesture.meaningful = true

      if (gesture.mode === 'translate') {
        const mm = dragTranslateMm(gesture.begin, snap.camera, view, pos.x, pos.y, snapMm)
        const worldDelta = scale(gesture.begin.axisDir, mm)
        const patches = isolateSingleComponentFrames(snap.document, translateFrames(gesture.targets, worldDelta), snap.transformScope)
        store.updateDrag(setFrameCommands(patches), dragHudText('translate', gesture.axis, mm))
        return
      }
      if (gesture.mode === 'rotate') {
        const deg = dragRotateDeg(gesture.begin, snap.camera, view, pos.x, pos.y, snapDeg)
        const patches = isolateSingleComponentFrames(snap.document, rotateFrames(gesture.targets, gesture.begin.center, gesture.begin.axisDir, deg, snap.transformSpace), snap.transformScope)
        store.updateDrag(setFrameCommands(patches), dragHudText('rotate', gesture.axis, deg))
        return
      }
      const factor = dragScaleFactor(gesture.begin, snap.camera, view, pos.x, pos.y)
      const uniform = event.ctrlKey || event.metaKey
      const paramPatches = semanticScalePatches(gesture.targets, factor, uniform ? null : gesture.axis)
      const hud = uniform
        ? dragHudText('scale', gesture.axis, factor)
        : `${gesture.axis.toUpperCase()} ${(factor * 100).toFixed(0)}%`
      if (paramPatches.length > 0) {
        store.updateDrag(setParamCommands(paramPatches), hud)
      } else {
        const patches = uniform
          ? scaleFrames(gesture.targets, factor)
          : scaleFramesOnAxis(gesture.targets, factor, gesture.axis)
        store.updateDrag(setFrameCommands(patches), hud)
      }
    },
    [gizmoCenter, pointerPos, primaryRotation, scene, size.height, size.width, snap.camera, snap.document, snap.hiddenIds, snap.selection, snap.snapEnabled, snap.snapStepDeg, snap.snapStepMm, snap.transformMode, snap.transformScope, snap.transformSpace, store],
  )

  const endGesture = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const gesture = gestureRef.current
      gestureRef.current = null
      setHudPoint(null)
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      if (!gesture || gesture.kind !== 'gizmo') return
      if (gesture.meaningful) store.commitDrag(gesture.label)
      else store.cancelDrag()
    },
    [store],
  )

  const onWheel = useCallback(
    (event: ReactWheelEvent<HTMLCanvasElement>) => {
      event.preventDefault()
      store.zoom(event.deltaY)
    },
    [store],
  )

  const hud = snap.drag?.hudText

  return (
    <div ref={containerRef} style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, minHeight: 0, background: COLORS.bg }}>
      <canvas
        ref={canvasRef}
        style={{ display: 'block', width: size.width, height: size.height, touchAction: 'none', cursor: snap.drag ? 'grabbing' : hoverGizmo ? 'pointer' : 'default' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        onPointerLeave={() => store.setHover(null)}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div style={{ position: 'absolute', left: SPACE.md, top: SPACE.sm, font: FONT.aux, color: COLORS.textFaint, pointerEvents: 'none' }}>
        {snap.transformMode === 'translate' ? '移动' : snap.transformMode === 'rotate' ? '旋转' : '缩放'} ·{' '}
        {snap.transformSpace === 'world' ? '世界' : '局部'} · {snap.snapEnabled ? `吸附 ${snap.snapStepMm}mm / ${snap.snapStepDeg}°` : '吸附关'}
      </div>
      {snap.selection.length === 0 ? (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: SPACE.lg, textAlign: 'center', font: FONT.aux, color: COLORS.textFaint, pointerEvents: 'none' }}>
          空白处拖动旋转视角 · Shift 拖动平移 · 滚轮缩放
        </div>
      ) : null}
      {hud && hudPoint ? (
        <div
          style={{
            position: 'absolute',
            left: Math.min(hudPoint.x + 14, size.width - 120),
            top: Math.min(hudPoint.y + 14, size.height - 28),
            padding: `2px ${SPACE.md}px`,
            background: COLORS.panel,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 4,
            font: FONT.numeric,
            color: COLORS.text,
            pointerEvents: 'none',
          }}
        >
          {hud}
        </div>
      ) : null}
      <div style={{ position: 'absolute', right: SPACE.md, bottom: SPACE.sm, font: FONT.aux, color: COLORS.textFaint, pointerEvents: 'none' }}>
        {snap.selection.length > 0 ? `已选 ${snap.selection.length}` : '未选择'} · 版本 {snap.revision}
      </div>
    </div>
  )
}

function labelForMode(mode: 'translate' | 'rotate' | 'scale'): string {
  if (mode === 'translate') return '移动'
  if (mode === 'rotate') return '旋转'
  return '缩放'
}
