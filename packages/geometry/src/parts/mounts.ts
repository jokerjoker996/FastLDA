/**
 * 安装点（锚点）规格与构造函数。
 *
 * 两部分：
 * 1. **声明**：每个模板**必须**产出哪些锚点（02 表 6-2）。缺项 → `ANCHOR_MISSING`，
 *    部件被标为"未绑定"，**不得静默通过**（安装点不能用包围盒中心代替）。
 * 2. **构造**：把各模板的"锚点位置随参数变化"的规则集中在这里，
 *    这样"改参数后锚点是否跟着动"只有一处实现，便于 AC-01/AC-04 断言。
 */

import type { Vec3 } from '../shared/math.js'
import type { AnchorSet, RequiredAnchorSpec } from '../shared/anchors.js'
import { anchor } from '../shared/anchors.js'

/** 每个模板的必填锚点（`strict=true` 表示缺失即 error）。 */
export const TEMPLATE_REQUIRED_ANCHORS: Readonly<Record<string, readonly RequiredAnchorSpec[]>> = {
  'fastlda.rot.prop': [
    { name: 'mount', role: 'parent_mount', strict: true },
    { name: 'shaft', role: 'rotation_axis', strict: true },
    { name: 'disk', role: 'disc_plane_normal', strict: true }
  ],
  'fastlda.rot.disk': [
    { name: 'mount', role: 'parent_mount', strict: true },
    { name: 'shaft', role: 'rotation_axis', strict: true },
    { name: 'disk', role: 'disc_plane_normal', strict: true }
  ],
  'fastlda.duct': [
    { name: 'mount', role: 'parent_mount', strict: true },
    { name: 'exit', role: 'exit_normal', strict: true }
  ],
  'fastlda.arm': [
    { name: 'root', role: 'parent_mount', strict: true },
    { name: 'tip', role: 'child_mount', strict: true }
  ],
  'fastlda.body': [
    { name: 'nose', role: 'nose', strict: true },
    { name: 'tail', role: 'tail', strict: true },
    { name: 'deck', role: 'deck_normal', strict: true }
  ],
  'fastlda.motor': [
    { name: 'mount', role: 'parent_mount', strict: true },
    { name: 'shaft', role: 'rotation_axis', strict: true }
  ],
  'fastlda.hub': [
    { name: 'mount', role: 'parent_mount', strict: true },
    { name: 'shaft', role: 'rotation_axis', strict: true }
  ],
  'fastlda.envelope': [{ name: 'mount', role: 'parent_mount', strict: true }],
  'fastlda.frame_ring': [{ name: 'mount', role: 'attachment_normal', strict: true }],
  'fastlda.canopy': [{ name: 'mount', role: 'parent_mount', strict: true }]
}

/** 未登记的模板（例如 07 的翼面）只要求 `rootLE`；由 07 自行覆盖时以此为准。 */
export const FALLBACK_REQUIRED_ANCHORS: readonly RequiredAnchorSpec[] = [
  { name: 'mount', role: 'parent_mount', strict: false }
]

export function requiredAnchorsFor(templateId: string): readonly RequiredAnchorSpec[] {
  return TEMPLATE_REQUIRED_ANCHORS[templateId] ?? FALLBACK_REQUIRED_ANCHORS
}

export function requiredAnchorNamesFor(templateId: string): string[] {
  return requiredAnchorsFor(templateId).filter((spec) => spec.strict).map((spec) => spec.name)
}

// ───────────────────────────── 旋转类 ─────────────────────────────

/** 旋翼/螺旋桨：原点 = 桨毂中心；`shaft.direction` = 推力正向（+Z）。 */
export function rotorAnchors(): AnchorSet {
  return {
    mount: anchor([0, 0, 0], [0, 0, -1], 'parent_mount'),
    shaft: anchor([0, 0, 0], [0, 0, 1], 'rotation_axis'),
    disk: anchor([0, 0, 0], [0, 0, 1], 'disc_plane_normal')
  }
}

/** 电机：原点 = 安装面中心；轴沿 +Z 伸出。 */
export function motorAnchors(statorHeightMm: number, shaftLengthMm: number): AnchorSet {
  return {
    mount: anchor([0, 0, 0], [0, 0, -1], 'parent_mount'),
    shaft: anchor([0, 0, statorHeightMm + shaftLengthMm], [0, 0, 1], 'rotation_axis')
  }
}

/** 桨毂：原点 = 桨毂底面中心。 */
export function hubAnchors(hubHeightMm: number): AnchorSet {
  return {
    mount: anchor([0, 0, 0], [0, 0, -1], 'parent_mount'),
    shaft: anchor([0, 0, hubHeightMm], [0, 0, 1], 'rotation_axis')
  }
}

export function spinAxisOf(anchors: AnchorSet): Vec3 | null {
  const shaft = anchors['shaft']
  return shaft ? [shaft.direction[0], shaft.direction[1], shaft.direction[2]] : null
}

// ───────────────────────────── 机臂 ─────────────────────────────

/**
 * 机臂：原点 = **根端截面中心**；`tip.direction` = 根部指向末端的轴向。
 * AC-04：`tip` 沿轴外移 150 mm 时，`tip` 锚点必须同步位移 150 mm（由参数直接算出，不靠包围盒）。
 */
export function armAnchors(rootPosition: Vec3, tipPosition: Vec3, axisDirection: Vec3): AnchorSet {
  return {
    root: anchor([0, 0, 0], [axisDirection[0], axisDirection[1], axisDirection[2]], 'parent_mount'),
    tip: anchor(
      [tipPosition[0], tipPosition[1], tipPosition[2]],
      [axisDirection[0], axisDirection[1], axisDirection[2]],
      'child_mount'
    )
  }
}

// ───────────────────────────── 机身 ─────────────────────────────

/**
 * 机身：原点 = 机身坐标基准点（首版取**机头顶点**，02 表 6-2 的"建议"，待 01 定稿）。
 * `deck.direction` = 上表面外法向（供座舱/载荷挂接）。
 */
export function bodyAnchors(lengthMm: number, deckX: number, deckZ: number): AnchorSet {
  return {
    nose: anchor([0, 0, 0], [1, 0, 0], 'nose'),
    tail: anchor([lengthMm, 0, 0], [-1, 0, 0], 'tail'),
    deck: anchor([deckX, 0, deckZ], [0, 0, 1], 'deck_normal')
  }
}

// ───────────────────────────── 涵道 ─────────────────────────────

/** 涵道：原点 = 内腔中心（内径圆心、轴向中位）；`exit` 在轴向出口。 */
export function ductAnchors(halfHeightMm: number): AnchorSet {
  return {
    mount: anchor([0, 0, 0], [0, 0, -1], 'parent_mount'),
    exit: anchor([0, 0, -halfHeightMm], [0, 0, -1], 'exit_normal')
  }
}

// ───────────────────────────── 通用 ─────────────────────────────

/** 包络块/座舱罩/环形网架：只需要一个贴附面锚点。 */
export function mountOnlyAnchors(position: Vec3, direction: Vec3 = [0, 0, -1]): AnchorSet {
  return {
    mount: anchor([position[0], position[1], position[2]], [direction[0], direction[1], direction[2]], 'parent_mount')
  }
}
