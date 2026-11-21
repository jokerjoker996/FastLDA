/**
 * 机臂：**两点定义**（根/末）+ 三种截面 + 锥度。
 *
 * 契约（01 §5.4 + 02 §5.6、表 6-2）：
 * - 参数键：`root: Vec3`、`tip: Vec3`、`section: 'round'|'rect'|'airfoil'`、`diameter`、`taper`；
 *   扩展键 `width`、`height`（`section='rect'|'airfoil'` 必填语义）。
 * - **取消 `length`**：长度由 `|tip − root|` 派生，避免"长度与两点不一致"的双真相。
 * - 局部原点 = **根端截面中心**（`originPolicy='root_end'`），因此只使用 `tip − root`
 *   这一相对量；`root` 的绝对值不影响几何（它在父级 `frame` 里，不属几何层）。
 * - `tip` 锚点随长度自动更新（AC-04）。
 */

import type { Vec2, Vec3 } from '../shared/math.js'
import { EPS_LENGTH_MM, normalizeV3Or, subV3 } from '../shared/math.js'
import type { ParamSchema } from '../shared/params.js'
import { readNumber, readString, readVec3 } from '../shared/params.js'
import type { PartBuildContext, PartBuildResult, PartDefinition } from '../parts/definition.js'
import { requiredAnchorsFor } from '../parts/mounts.js'
import { armAnchors } from '../parts/mounts.js'
import { circleLoop, airfoilLoop } from '../shared/profiles.js'
import { sweepProfile } from '../shared/mesh.js'
import { segmentsForLod } from '../shared/lod.js'

export const ARM_TEMPLATE_ID = 'fastlda.arm'
export const ARM_GENERATOR_VERSION = '1.0.0'

export type ArmSection = 'round' | 'rect' | 'airfoil'

export const armSchema: ParamSchema = {
  root: {
    type: 'vec3',
    mode: 'regenerate',
    default: [0, 0, 0],
    label: '根端位置',
    note: '父级坐标系中的根端位置，mm；几何只用 tip−root 的相对量'
  },
  tip: {
    type: 'vec3',
    mode: 'regenerate',
    default: [400, 0, 0],
    label: '末端位置',
    note: '父级坐标系中的末端位置，mm'
  },
  section: {
    type: 'enum',
    mode: 'enum',
    default: 'round',
    values: ['round', 'rect', 'airfoil'],
    label: '截面形状'
  },
  diameter: {
    type: 'length',
    mode: 'regenerate',
    default: 25,
    min: 2,
    max: 200,
    step: 1,
    unit: 'mm',
    label: '截面直径',
    note: "section='round' 时生效"
  },
  taper: {
    type: 'number',
    mode: 'regenerate',
    default: 0.8,
    min: 0.1,
    max: 1,
    step: 0.05,
    unit: 'ratio',
    label: '锥度（末端/根端）'
  },
  width: {
    type: 'length',
    mode: 'regenerate',
    default: 40,
    min: 2,
    max: 400,
    step: 1,
    unit: 'mm',
    label: '截面宽（扩展键）',
    note: "section='rect'/'airfoil' 时生效；airfoil 下为弦长"
  },
  height: {
    type: 'length',
    mode: 'regenerate',
    default: 20,
    min: 2,
    max: 400,
    step: 1,
    unit: 'mm',
    label: '截面高（扩展键）',
    note: "section='rect'/'airfoil' 时生效；airfoil 下为厚度"
  }
}

function asSection(value: string): ArmSection {
  return value === 'rect' || value === 'airfoil' ? value : 'round'
}

/** 机臂相对向量（`tip − root`），零长度时回退为 `+X` 单位向量并在 `notes` 说明。 */
export function armVector(params: { root: Vec3; tip: Vec3 }): { vector: Vec3; lengthMm: number; degenerate: boolean } {
  const raw = subV3(params.tip, params.root)
  const direction = normalizeV3Or(raw, [1, 0, 0])
  const lengthMm = Math.sqrt(raw[0] * raw[0] + raw[1] * raw[1] + raw[2] * raw[2])
  const degenerate = lengthMm <= EPS_LENGTH_MM
  return { vector: degenerate ? [direction[0] * EPS_LENGTH_MM, direction[1] * EPS_LENGTH_MM, direction[2] * EPS_LENGTH_MM] : raw, lengthMm, degenerate }
}

/** 归一化截面轮廓（u=横向、v=竖向）。round 用 `diameter`，rect/airfoil 用 `width`/`height`。 */
export function armProfile(
  section: ArmSection,
  segments: number,
  diameterMm: number,
  widthMm: number,
  heightMm: number
): { loop: Vec2[]; rootScale: Vec2 } {
  if (section === 'round') {
    const radius = Math.max(diameterMm, EPS_LENGTH_MM) / 2
    return { loop: circleLoop(segments), rootScale: [radius, radius] }
  }
  if (section === 'rect') {
    return {
      loop: [
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1]
      ],
      rootScale: [Math.max(widthMm, EPS_LENGTH_MM) / 2, Math.max(heightMm, EPS_LENGTH_MM) / 2]
    }
  }
  // airfoil：宽度即弦长、高度即厚度。归一轮廓的 v 已按弦长归一化。
  const thicknessRatio = Math.max(heightMm, EPS_LENGTH_MM) / Math.max(widthMm, EPS_LENGTH_MM)
  return {
    loop: airfoilLoop(thicknessRatio, Math.max(6, Math.round(segments / 2))),
    rootScale: [Math.max(widthMm, EPS_LENGTH_MM) / 2, Math.max(widthMm, EPS_LENGTH_MM)]
  }
}

export function buildArm(ctx: PartBuildContext): PartBuildResult {
  const root = readVec3(ctx.params, 'root', [0, 0, 0])
  const tip = readVec3(ctx.params, 'tip', [400, 0, 0])
  const section = asSection(readString(ctx.params, 'section', 'round'))
  const diameterMm = Math.max(readNumber(ctx.params, 'diameter', 25), EPS_LENGTH_MM)
  const widthMm = Math.max(readNumber(ctx.params, 'width', 40), EPS_LENGTH_MM)
  const heightMm = Math.max(readNumber(ctx.params, 'height', 20), EPS_LENGTH_MM)
  const taper = Math.min(Math.max(readNumber(ctx.params, 'taper', 0.8), 0.1), 1)

  const { vector, lengthMm, degenerate } = armVector({ root, tip })
  const axis = normalizeV3Or(vector, [1, 0, 0])
  const segments = segmentsForLod(ctx.lod, 24, 8)
  const { loop, rootScale } = armProfile(section, segments, diameterMm, widthMm, heightMm)
  const tipScale: Vec2 = [rootScale[0] * taper, rootScale[1] * taper]

  const path: Vec3[] = [
    [0, 0, 0],
    [vector[0], vector[1], vector[2]]
  ]
  const mesh = sweepProfile(path, [rootScale, tipScale], loop, { capStart: true, capEnd: true })

  const notes: string[] = ['机臂为单段直杆；分叉机臂与网架布线在首版范围外']
  if (degenerate) notes.push('`tip` 与 `root` 重合，几何退化为极小杆件；请检查两点参数')

  return {
    bodies: [{ name: 'arm', mesh, closed: true }],
    anchors: armAnchors(root, vector, axis),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: { lengthMm, taper, section },
    notes
  }
}

export const armDefinition: PartDefinition = {
  templateId: ARM_TEMPLATE_ID,
  displayName: '机臂（两点定义）',
  category: 'arm',
  types: ['arm'],
  generatorVersion: ARM_GENERATOR_VERSION,
  originPolicy: 'root_end',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'solid',
  schema: armSchema,
  requiredAnchors: requiredAnchorsFor(ARM_TEMPLATE_ID),
  build: buildArm
}
