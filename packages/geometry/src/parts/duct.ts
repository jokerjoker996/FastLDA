/**
 * 涵道 / 护圈：闭合回转体（`Lathe`）。
 *
 * 契约（01 §5.4 + 02 §5.4/§5.6、AC-06/AC-19）：
 * - 局部原点 = **内腔中心**（内径圆心、轴向中位），`originPolicy='duct_center'`。
 * - 参数：`innerDiameter`（**是内径，不是半径**）、`height`、`wallThickness`、`lipRadius`；
 *   扩展键 `lipType`（`round|sharp`）、`exitContraction`（出口收缩比例 0..0.5）。
 * - `tipClearance` **不做参数**：它是派生量 `(innerDiameter − rotorDiameter)/2`，
 *   而 `rotorDiameter` 属于旋翼部件、不属于涵道，所以不能存在涵道自己的 params 里
 *   （否则就是两份真相）。程序侧请读 `measure().innerRadiusMm` 与旋翼的 `tipPathRadiusMm`
 *   自行求差；`derived.innerRadiusMm` 为同一值的便利副本。
 * - `innerRadiusMm` 取**桨盘轴向跨度内的最小内壁半径**（有收缩时取出口处），
 *   并有 `DUCT_PROFILE_TAPERED` 提示，避免 05 用 `innerDiameter/2` 与实测值混用。
 */

import type { Vec2 } from '../shared/math.js'
import { EPS_LENGTH_MM, clamp } from '../shared/math.js'
import type { ParamSchema } from '../shared/params.js'
import { readNumber, readString } from '../shared/params.js'
import type { PartBuildContext, PartBuildResult, PartDefinition } from '../parts/definition.js'
import { ductAnchors, requiredAnchorsFor } from '../parts/mounts.js'
import { latheClosed } from '../shared/mesh.js'
import { revolveSegmentsForLod } from '../shared/lod.js'

export const DUCT_TEMPLATE_ID = 'fastlda.duct'
export const DUCT_GENERATOR_VERSION = '1.0.0'

export type DuctLipType = 'round' | 'sharp'

export const ductSchema: ParamSchema = {
  spinAxis: { type: 'vec3', mode: 'regenerate', default: [0, 0, 1], label: '涵道局部轴向', note: '与核心新建部件一致，固定局部 +Z；朝向由 frame.rotationDeg 设置' },
  innerDiameter: {
    type: 'length',
    mode: 'regenerate',
    default: 320,
    min: 20,
    max: 4000,
    step: 5,
    unit: 'mm',
    label: '内径（不是半径）'
  },
  height: {
    type: 'length',
    mode: 'regenerate',
    default: 120,
    min: 5,
    max: 2000,
    step: 5,
    unit: 'mm',
    label: '涵道高度'
  },
  wallThickness: {
    type: 'length',
    mode: 'regenerate',
    default: 8,
    min: 0.5,
    max: 200,
    step: 0.5,
    unit: 'mm',
    label: '壁厚'
  },
  lipRadius: {
    type: 'length',
    mode: 'regenerate',
    default: 4,
    min: 0,
    max: 100,
    step: 0.5,
    unit: 'mm',
    label: '唇口圆角半径（扩展键）'
  },
  lipType: {
    type: 'enum',
    mode: 'enum',
    default: 'round',
    values: ['round', 'sharp'],
    label: '唇口形式（扩展键）'
  },
  exitContraction: {
    type: 'number',
    mode: 'regenerate',
    default: 0,
    min: 0,
    max: 0.5,
    step: 0.01,
    unit: 'ratio',
    label: '出口收缩比例（扩展键）',
    note: '0 = 直筒；>0 时出口内径 = innerDiameter×(1−该值)，并输出 DUCT_PROFILE_TAPERED'
  }
}

export interface DuctProfileResult {
  profile: Vec2[]
  /** 桨盘轴向跨度内的最小内壁半径（保守值），mm。 */
  innerRadiusMm: number
  innerRadiusExitMm: number
  outerRadiusMm: number
  tapered: boolean
}

/** 生成闭合回转轮廓。`z` 从 `-h/2`（出口）到 `+h/2`（进口）。 */
export function ductProfile(input: {
  innerDiameterMm: number
  heightMm: number
  wallThicknessMm: number
  lipRadiusMm: number
  lipType: DuctLipType
  exitContraction: number
}): DuctProfileResult {
  const innerRadiusInlet = Math.max(input.innerDiameterMm / 2, EPS_LENGTH_MM)
  const wall = Math.max(input.wallThicknessMm, EPS_LENGTH_MM)
  const outerRadius = innerRadiusInlet + wall
  const halfHeight = Math.max(input.heightMm / 2, EPS_LENGTH_MM)
  const contraction = clamp(input.exitContraction, 0, 0.5)
  const innerRadiusExit = Math.max(innerRadiusInlet * (1 - contraction), EPS_LENGTH_MM)
  const tapered = contraction > 1e-6

  const profile: Vec2[] = []
  // 1) 出口内壁 → 进口内壁（直筒时是一条竖线，有收缩时是斜线）
  profile.push([innerRadiusExit, -halfHeight])
  profile.push([innerRadiusInlet, halfHeight])

  // 2) 唇口：进口端从内壁跨到外壁。round 时用半圆隆起，sharp 时直接一条平线。
  const lipRadius = input.lipType === 'sharp' ? 0 : clamp(input.lipRadiusMm, 0, wall / 2)
  if (lipRadius > EPS_LENGTH_MM) {
    const steps = 8
    for (let i = 1; i < steps; i += 1) {
      // u 从 0（内壁）到 1（外壁），r 线性过渡，z 按半圆隆起 lipRadius。
      const u = i / steps
      const r = innerRadiusInlet + (outerRadius - innerRadiusInlet) * u
      const z = halfHeight + lipRadius * Math.sin(Math.PI * u)
      profile.push([r, z])
    }
  }
  // 3) 进口外壁 → 出口外壁 → 出口端面回到内壁
  profile.push([outerRadius, halfHeight])
  profile.push([outerRadius, -halfHeight])

  return {
    profile,
    innerRadiusMm: Math.min(innerRadiusInlet, innerRadiusExit),
    innerRadiusExitMm: innerRadiusExit,
    outerRadiusMm: outerRadius,
    tapered
  }
}

export function buildDuct(ctx: PartBuildContext): PartBuildResult {
  const innerDiameterMm = Math.max(readNumber(ctx.params, 'innerDiameter', 320), EPS_LENGTH_MM)
  const heightMm = Math.max(readNumber(ctx.params, 'height', 120), EPS_LENGTH_MM)
  const wallThicknessMm = Math.max(readNumber(ctx.params, 'wallThickness', 8), EPS_LENGTH_MM)
  const lipRadiusMm = Math.max(readNumber(ctx.params, 'lipRadius', 4), 0)
  const lipType: DuctLipType = readString(ctx.params, 'lipType', 'round') === 'sharp' ? 'sharp' : 'round'
  const exitContraction = clamp(readNumber(ctx.params, 'exitContraction', 0), 0, 0.5)

  const result = ductProfile({
    innerDiameterMm,
    heightMm,
    wallThicknessMm,
    lipRadiusMm,
    lipType,
    exitContraction
  })

  const mesh = latheClosed(result.profile, revolveSegmentsForLod(ctx.lod, 64, 20))
  const notes: string[] = ['涵道为回转体；支撑筋、中心体与出口特殊形状在首版范围外']
  if (result.tapered) {
    notes.push(
      `DUCT_PROFILE_TAPERED：出口收缩 ${Math.round(exitContraction * 100)}%，桨盘处内壁半径按保守值 ${result.innerRadiusMm.toFixed(2)} mm 报告`
    )
  }

  return {
    bodies: [{ name: 'duct', mesh, closed: true }],
    anchors: ductAnchors(heightMm / 2),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: result.innerRadiusMm,
    derived: {
      innerDiameterMm,
      innerRadiusMm: result.innerRadiusMm,
      innerRadiusExitMm: result.innerRadiusExitMm,
      outerRadiusMm: result.outerRadiusMm,
      heightMm,
      exitContraction,
      tapered: result.tapered
    },
    notes
  }
}

export const ductDefinition: PartDefinition = {
  templateId: DUCT_TEMPLATE_ID,
  displayName: '涵道 / 护圈（回转体）',
  category: 'duct',
  types: ['duct'],
  generatorVersion: DUCT_GENERATOR_VERSION,
  originPolicy: 'duct_center',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'solid',
  schema: ductSchema,
  requiredAnchors: requiredAnchorsFor(DUCT_TEMPLATE_ID),
  build: buildDuct
}
