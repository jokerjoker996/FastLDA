/**
 * 电机：回转体（`Lathe`）+ 输出轴。
 *
 * 契约：
 * - 局部原点 = **安装面中心**（`originPolicy='mount_face'`），`shaft.direction` = 输出轴正向 `+Z`，
 *   轴从定子端面伸出。装在机臂末端时，安装面贴 `arm.tip`。
 * - `mountBoltCircle` 只作为**标注参数**保留（界面显示安装孔分布直径），首版不建模孔位：
 *   假造孔位会让人误以为可以按它出加工图，而 02 §6.5 明确不做制造级零件。
 * - 电机是"用户最常替换件"（02 §5.6），因此参数少、闭合性好、缩放近似可用。
 */

import type { Vec2 } from '../shared/math.js'
import { EPS_LENGTH_MM, clamp } from '../shared/math.js'
import type { ParamSchema } from '../shared/params.js'
import { readNumber } from '../shared/params.js'
import type { PartBuildContext, PartBuildResult, PartDefinition } from '../parts/definition.js'
import { motorAnchors, requiredAnchorsFor } from '../parts/mounts.js'
import { latheClosed } from '../shared/mesh.js'
import { revolveSegmentsForLod } from '../shared/lod.js'

export const MOTOR_TEMPLATE_ID = 'fastlda.motor'
export const MOTOR_GENERATOR_VERSION = '1.0.0'

export const motorSchema: ParamSchema = {
  statorDiameter: {
    type: 'length',
    mode: 'regenerate',
    default: 28.4,
    min: 5,
    max: 300,
    step: 0.1,
    unit: 'mm',
    label: '定子直径（扩展键）'
  },
  statorHeight: {
    type: 'length',
    mode: 'regenerate',
    default: 31.2,
    min: 3,
    max: 300,
    step: 0.1,
    unit: 'mm',
    label: '定子高度（扩展键）'
  },
  shaftDiameter: {
    type: 'length',
    mode: 'regenerate',
    default: 5,
    min: 0.5,
    max: 60,
    step: 0.5,
    unit: 'mm',
    label: '轴径（扩展键）'
  },
  shaftLength: {
    type: 'length',
    mode: 'regenerate',
    default: 12,
    min: 0,
    max: 200,
    step: 0.5,
    unit: 'mm',
    label: '轴长（扩展键）'
  },
  mountBoltCircle: {
    type: 'length',
    mode: 'regenerate',
    default: 19,
    min: 0,
    max: 300,
    step: 0.5,
    unit: 'mm',
    label: '安装孔分布直径（扩展键）',
    note: '仅标注，不建模孔位；出加工图不在首版范围'
  }
}

export function buildMotor(ctx: PartBuildContext): PartBuildResult {
  const statorDiameterMm = Math.max(readNumber(ctx.params, 'statorDiameter', 28.4), EPS_LENGTH_MM)
  const statorHeightMm = Math.max(readNumber(ctx.params, 'statorHeight', 31.2), EPS_LENGTH_MM)
  const shaftDiameterMm = Math.max(readNumber(ctx.params, 'shaftDiameter', 5), EPS_LENGTH_MM)
  const shaftLengthMm = Math.max(readNumber(ctx.params, 'shaftLength', 12), 0)
  const boltCircleMm = Math.max(readNumber(ctx.params, 'mountBoltCircle', 19), 0)

  const statorRadius = statorDiameterMm / 2
  const shaftRadius = clamp(shaftDiameterMm / 2, EPS_LENGTH_MM, statorRadius)
  const top = statorHeightMm + shaftLengthMm

  // 闭合回转轮廓（r, z）：安装面在 z=0，定子向上到 statorHeight，轴继续到 top。
  const profile: Vec2[] = [
    [0, 0],
    [statorRadius, 0],
    [statorRadius, statorHeightMm],
    [shaftRadius, statorHeightMm],
    [shaftRadius, top],
    [0, top]
  ]

  const mesh = latheClosed(profile, revolveSegmentsForLod(ctx.lod, 40, 14))

  return {
    bodies: [{ name: 'motor', mesh, closed: true }],
    anchors: motorAnchors(statorHeightMm, shaftLengthMm),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: {
      statorDiameterMm,
      statorHeightMm,
      shaftDiameterMm,
      shaftLengthMm,
      mountBoltCircleMm: boltCircleMm,
      shaftTipZMm: top
    },
    notes: ['电机为回转体近似；安装孔位只作标注，不建模']
  }
}

export const motorDefinition: PartDefinition = {
  templateId: MOTOR_TEMPLATE_ID,
  displayName: '电机（回转体）',
  category: 'motor',
  types: ['motor'],
  generatorVersion: MOTOR_GENERATOR_VERSION,
  originPolicy: 'mount_face',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'solid',
  schema: motorSchema,
  requiredAnchors: requiredAnchorsFor(MOTOR_TEMPLATE_ID),
  build: buildMotor
}
