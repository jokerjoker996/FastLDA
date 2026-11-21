/**
 * 场景派生 + Gizmo 拖动数学：参数→几何、世界/父级坐标换算、吸附、拾取。
 * 对应 03 的 A-03 / A-04 / A-06 / A-27（影响面由命令层给，这里只验证位姿与命令载荷）。
 */

import { describe, expect, it } from 'vitest'
import { makeDocument } from './fixtures/fakeBus'
import { buildScene, selectionCenter, selectionRadius, worldTransforms } from '../src/scene/sceneModel'
import { pickAt } from '../src/scene/pick'
import { DEFAULT_CAMERA, fitView, projectPoint } from '../src/scene/camera'
import {
  beginGizmoDrag,
  dragHudText,
  dragRotateDeg,
  dragTranslateMm,
  gizmoLengthMm,
  hitGizmo,
  rotateFrames,
  scaleFrames,
  scaleParamOf,
  scaleParamPatches,
  translateFrames,
  type FrameTarget,
} from '../src/interaction/transform'
import { IDENTITY_TRANSFORM, length, transformPoint, type Transform } from '../src/math/vec'

const VIEW = { width: 900, height: 620 }
const doc = makeDocument()
const scene = buildScene(doc)

function targetsFor(ids: string[]): FrameTarget[] {
  const transforms = worldTransforms(doc)
  const out: FrameTarget[] = []
  for (const id of ids) {
    const component = doc.components[id]
    if (!component) continue
    const parentId = component.parentId
    const parentWorld: Transform = parentId && transforms[parentId] ? (transforms[parentId] as Transform) : IDENTITY_TRANSFORM
    out.push({ component, parentWorld })
  }
  return out
}

describe('场景派生（参数 → 几何）', () => {
  it('旋翼直径直接决定桨盘尺寸（单一参数真相）', () => {
    const part = scene.byId['rot_1']
    expect(part).toBeDefined()
    expect(part?.kind).toBe('rotor')
    expect(part?.radius).toBeGreaterThanOrEqual(127)
    expect(part?.faces.length).toBeGreaterThan(1)
  })

  it('世界变换按父级链合成：arm_2 转了 90°，旋翼位置随之旋转', () => {
    const transforms = worldTransforms(doc)
    const rot1 = transformPoint(transforms['rot_1'] as Transform, [0, 0, 0])
    const rot2 = transformPoint(transforms['rot_2'] as Transform, [0, 0, 0])
    expect(rot1[0]).toBeCloseTo(300, 6)
    expect(rot1[1]).toBeCloseTo(0, 6)
    expect(rot1[2]).toBeCloseTo(20, 6)
    expect(rot2[0]).toBeCloseTo(0, 6)
    expect(rot2[1]).toBeCloseTo(300, 6)
    expect(rot2[2]).toBeCloseTo(20, 6)
  })

  it('隐藏只是视口不可见（几何仍然存在，导出默认包含）', () => {
    const hidden = buildScene(doc, { hiddenIds: ['arm_2'] })
    expect(hidden.byId['arm_2']?.visible).toBe(false)
    expect(hidden.byId['arm_2']?.faces.length).toBeGreaterThan(0)
    expect(hidden.byId['rot_1']?.visible).toBe(true)
  })

  it('多选时 gizmo 中心取选择集包围中心', () => {
    const center = selectionCenter(scene, ['rot_1', 'rot_2'])
    expect(center).not.toBeNull()
    if (!center) return
    // rot_1 = (300,0,20)，rot_2 = (0,300,20)，桨盘半径 127 → 中心在两者之间
    expect(center[0]).toBeGreaterThan(100)
    expect(center[1]).toBeGreaterThan(100)
    expect(selectionRadius(scene, ['rot_1', 'rot_2'])).toBeGreaterThan(100)
  })
})

describe('拾取', () => {
  // 俯视相机：从上方看，旋翼（z=20）必然在机臂（z=0）之上，命中稳定可复现。
  const topCam = { ...fitView(DEFAULT_CAMERA, VIEW, scene.bounds), pitchDeg: 89.5, yawDeg: -90 }

  it('点在旋翼屏幕位置上命中该旋翼（投影与拾取共用一份数学）', () => {
    const part = scene.byId['rot_1']
    expect(part).toBeDefined()
    if (!part) return
    const pr = projectPoint(topCam, VIEW, part.center)
    expect(pr.visible).toBe(true)
    const hit = pickAt(scene, topCam, VIEW, pr.x, pr.y, { hiddenIds: [] })
    expect(hit?.componentId).toBe('rot_1')
  })

  it('空白处不猜最近件（返回 null）', () => {
    const hit = pickAt(scene, topCam, VIEW, 2, 2, { hiddenIds: [] })
    expect(hit).toBeNull()
  })

  it('隐藏的部件不可被点选', () => {
    const part = scene.byId['rot_1']
    if (!part) return
    const pr = projectPoint(topCam, VIEW, part.center)
    const hit = pickAt(scene, topCam, VIEW, pr.x, pr.y, { hiddenIds: ['rot_1'] })
    expect(hit?.componentId).not.toBe('rot_1')
  })
})

describe('拖动 → 绝对位姿命令', () => {
  it('世界位移换算到父级坐标（父级带旋转时不会错轴）', () => {
    const targets = targetsFor(['rot_2'])
    const patches = translateFrames(targets, [100, 0, 0])
    // 父级 arm_2 绕 Z 转 90°：世界 +X 在父级系里是 −Y
    expect(patches[0]?.frame.position[0]).toBeCloseTo(300, 6)
    expect(patches[0]?.frame.position[1]).toBeCloseTo(-100, 6)
  })

  it('世界旋转让位置也绕 gizmo 中心旋转', () => {
    const targets = targetsFor(['rot_1'])
    const patches = rotateFrames(targets, [0, 0, 0], [0, 0, 1], 90, 'world')
    const pos = patches[0]?.frame.position
    expect(pos?.[0]).toBeCloseTo(0, 4)
    expect(pos?.[1]).toBeCloseTo(300, 4)
    expect(pos?.[2]).toBeCloseTo(20, 4)
    expect(patches[0]?.frame.rotationDeg[2]).toBeCloseTo(90, 4)
  })

  it('局部旋转只改姿态、不改位置', () => {
    const targets = targetsFor(['rot_1'])
    const patches = rotateFrames(targets, [0, 0, 0], [0, 0, 1], 45, 'local')
    expect(patches[0]?.frame.position[0]).toBeCloseTo(300, 6)
    expect(patches[0]?.frame.rotationDeg[2]).toBeCloseTo(45, 4)
  })

  it('等比缩放写 frame.scale 且三分量相等（非等比在数学层也不产生）', () => {
    const targets = targetsFor(['rot_1'])
    const patches = scaleFrames(targets, 1.5)
    expect(patches[0]?.frame.scale).toEqual([1.5, 1.5, 1.5])
  })

  it('缩放 Gizmo 对参数化部件改语义参数，而不是 object.scale', () => {
    const rot = doc.components['rot_1']
    const wing = {
      ...(doc.components['rot_1'] as NonNullable<typeof rot>),
      type: 'wing',
      params: { wingMode: 'template', span: 2000 },
    }
    const duct = { ...(doc.components['rot_1'] as NonNullable<typeof rot>), type: 'duct', params: { innerDiameter: 300 } }
    const motor = { ...(doc.components['rot_1'] as NonNullable<typeof rot>), type: 'motor', params: {} }
    expect(rot && scaleParamOf(rot)).toBe('diameter')
    expect(scaleParamOf(wing)).toBe('span')
    expect(scaleParamOf(duct)).toBe('innerDiameter')
    expect(scaleParamOf(motor)).toBeNull()
    const patches = scaleParamPatches([{ component: rot as NonNullable<typeof rot> }], 2)
    expect(patches[0]?.param).toBe('diameter')
    expect(patches[0]?.value).toBeCloseTo(508, 3)
  })
})

describe('Gizmo 命中与手势数值', () => {
  const center: [number, number, number] = [300, 0, 20]

  it('点在 X 轴手柄上命中 X 轴', () => {
    const cam = DEFAULT_CAMERA
    const len = gizmoLengthMm(cam, VIEW, center)
    const tip = projectPoint(cam, VIEW, [center[0] + len * 0.6, center[1], center[2]])
    expect(tip.visible).toBe(true)
    const hit = hitGizmo('translate', 'world', cam, VIEW, center, tip.x, tip.y, undefined, 12)
    expect(hit?.axis).toBe('x')
  })

  it('离手柄很远的点不命中', () => {
    const hit = hitGizmo('translate', 'world', DEFAULT_CAMERA, VIEW, center, 4, 4, undefined, 12)
    expect(hit).toBeNull()
  })

  it('平移带吸附时结果为步长整数倍', () => {
    const cam = DEFAULT_CAMERA
    const begin = beginGizmoDrag({ mode: 'translate', space: 'world', axis: 'x', camera: cam, view: VIEW, center, sx: 400, sy: 300 })
    const mm = dragTranslateMm(begin, cam, VIEW, 460, 300, 1)
    expect(Number.isFinite(mm)).toBe(true)
    expect(Math.abs(mm - Math.round(mm))).toBeLessThan(1e-9)
    expect(mm).not.toBe(0)
  })

  it('旋转角带吸附后为整度', () => {
    const cam = DEFAULT_CAMERA
    const begin = beginGizmoDrag({ mode: 'rotate', space: 'world', axis: 'z', camera: cam, view: VIEW, center, sx: 420, sy: 300 })
    const deg = dragRotateDeg(begin, cam, VIEW, 520, 360, 1)
    expect(Math.abs(deg - Math.round(deg))).toBeLessThan(1e-9)
  })

  it('数值浮层文案只在小数点后保留必要精度', () => {
    expect(dragHudText('translate', 'z', 61.7)).toBe('Z 62 mm')
    expect(dragHudText('rotate', 'x', 14.26)).toBe('X 14.3°')
    expect(dragHudText('scale', 'x', 1.5)).toBe('等比 150%')
    expect(length([3, 4, 0])).toBe(5)
  })

  /**
   * 方向性回归（对应 `closestPointOnAxis` 曾把参考向量取反的缺陷）：
   * 把指针沿「该轴在屏幕上的 +方向」拖动时，位移必须是**正的**。
   * 只断言"非零/整数"抓不到符号错误——上一轮 vitest 就是这么漏过去的。
   */
  it('沿轴的屏幕 +方向拖动时，位移为正（符号回归）', () => {
    const cam = DEFAULT_CAMERA
    const begin = beginGizmoDrag({ mode: 'translate', space: 'world', axis: 'x', camera: cam, view: VIEW, center, sx: 400, sy: 300 })
    const c0 = projectPoint(cam, VIEW, center)
    const c1 = projectPoint(cam, VIEW, [center[0] + 1, center[1], center[2]])
    expect(c0.visible && c1.visible).toBe(true)
    const dx = c1.x - c0.x
    const dy = c1.y - c0.y
    const norm = Math.hypot(dx, dy)
    expect(norm).toBeGreaterThan(0)

    const step = 40
    const near = dragTranslateMm(begin, cam, VIEW, 400 + (dx / norm) * step, 300 + (dy / norm) * step)
    const far = dragTranslateMm(begin, cam, VIEW, 400 + (dx / norm) * step * 2, 300 + (dy / norm) * step * 2)
    expect(near).toBeGreaterThan(0)
    expect(far).toBeGreaterThan(near)
  })
})
