/**
 * 单位与轴系换算（**全项目唯一的交换边界换算点**，05 §5.5 第 3 条 / AC-25）。
 *
 * 换算本体由 `@fastlda/contracts` 的 `units.ts` 提供（01 D14 定义为"全局只在这一处定义"），
 * 本文件只做三件事：
 * 1. 转发（`packages/io` 其余模块只从这里 import，禁止另写一份公式）；
 * 2. 提供"疑似单位不符"的**建议系数**（CHK-UNIT-02：只建议、**不自动套用**）；
 * 3. 提供 glTF 节点需要的旋转矩阵共轭与四元数换算。
 *
 * 规范式：`p_gltf = (x/1000, z/1000, −y/1000)`，逆式 `p_design = (1000·x_g, −1000·z_g, 1000·y_g)`。
 * 行列式 +1（纯旋转 + 等比缩放，**没有镜像**）：符号写错会让左右对称布局悄悄互换。
 */

import { gltfYUpToMmZUp, mmZUpToGltfYUp, UNIT_TO_MM, type LengthUnit } from '@fastlda/contracts'
import { mulMat3, type Mat3, type Vec3 } from '../math/transform'

export { gltfYUpToMmZUp, mmZUpToGltfYUp, UNIT_TO_MM }
export type { LengthUnit }

/** glTF 内容单位（05 §1.2：glTF 2.0 规范单位为米、+Y 上） */
export const GLTF_LENGTH_UNIT: LengthUnit = 'm'

/** 设计文档内部单位 */
export const DESIGN_LENGTH_UNIT: LengthUnit = 'mm'

/**
 * 常见单位阶跃（CHK-UNIT-02）：导入物尺寸与期望尺寸的比值落在这些值 ±1% 内，
 * 就提示"疑似单位不符"，并给出换算系数。**不自动缩放**（05 §5.6.1）。
 */
export const SUSPECTED_UNIT_RATIOS: readonly number[] = [
  25.4,
  1 / 25.4,
  10,
  0.1,
  100,
  0.01,
  1000,
  0.001
]

export interface UnitRatioSuggestion {
  /** 实测比值 `declared / expected` */
  ratio: number
  /** 建议的换算系数（乘到实测值上即可回到期望量级） */
  factor: number
  /** 最接近的常见阶跃 */
  matchedRatio: number
}

/**
 * 检测疑似单位不符。
 *
 * @param declaredMm 实测尺寸（按"文件声称的单位"换算成 mm 后）
 * @param expectedMm 期望尺寸（来自部件参数，例如 `params.diameter`）
 * @param tolerance 相对误差容差，默认 1%（05 §5.6.1）
 */
export function detectUnitRatio(
  declaredMm: number,
  expectedMm: number,
  tolerance = 0.01
): UnitRatioSuggestion | null {
  if (!Number.isFinite(declaredMm) || !Number.isFinite(expectedMm)) return null
  if (declaredMm <= 0 || expectedMm <= 0) return null
  const ratio = declaredMm / expectedMm
  for (const candidate of SUSPECTED_UNIT_RATIOS) {
    if (Math.abs(ratio / candidate - 1) <= tolerance) {
      return { ratio, factor: 1 / candidate, matchedRatio: candidate }
    }
  }
  return null
}

/**
 * 把设计系（mm、Z-up、右手）中的**旋转部分**换到 glTF 系（Y-up）。
 *
 * `R_g = R_axis · R_d · R_axisᵀ`，其中 `R_axis: (x,y,z) → (x,z,−y)` 是纯旋转
 * （等比缩放对旋转共轭无影响：`(kR)R_d(k⁻¹R⁻¹) = R R_d Rᵀ`）。
 */
export function designRotationToGltf(rotation: Mat3): Mat3 {
  // R_axis 行主序：x'=x, y'=z, z'=−y
  const axis: Mat3 = [1, 0, 0, 0, 0, 1, 0, -1, 0]
  const axisT: Mat3 = [1, 0, 0, 0, 0, -1, 0, 1, 0]
  return mulMat3(mulMat3(axis, rotation), axisT)
}

/** 反向：glTF 系旋转 → 设计系旋转（导入用）。 */
export function gltfRotationToDesign(rotation: Mat3): Mat3 {
  const axisT: Mat3 = [1, 0, 0, 0, 0, -1, 0, 1, 0]
  const axis: Mat3 = [1, 0, 0, 0, 0, 1, 0, -1, 0]
  return mulMat3(mulMat3(axisT, rotation), axis)
}

export interface Quat {
  x: number
  y: number
  z: number
  w: number
}

/** 3×3 旋转矩阵 → 单位四元数（glTF `node.rotation` 要求 `[x,y,z,w]`）。 */
export function quatFromMat3(m: Mat3): Quat {
  const m00 = m[0] as number;
  const m01 = m[1] as number;
  const m02 = m[2] as number;
  const m10 = m[3] as number;
  const m11 = m[4] as number;
  const m12 = m[5] as number;
  const m20 = m[6] as number;
  const m21 = m[7] as number;
  const m22 = m[8] as number;

  const trace = m00 + m11 + m22
  let x: number
  let y: number
  let z: number
  let w: number
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2
    w = 0.25 * s
    x = (m21 - m12) / s
    y = (m02 - m20) / s
    z = (m10 - m01) / s
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2
    w = (m21 - m12) / s
    x = 0.25 * s
    y = (m01 + m10) / s
    z = (m02 + m20) / s
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2
    w = (m02 - m20) / s
    x = (m01 + m10) / s
    y = 0.25 * s
    z = (m12 + m21) / s
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2
    w = (m10 - m01) / s
    x = (m02 + m20) / s
    y = (m12 + m21) / s
    z = 0.25 * s
  }
  const length = Math.hypot(x, y, z, w) || 1
  return { x: x / length, y: y / length, z: z / length, w: w / length }
}

/** 四元数 → 3×3 旋转矩阵（导入 GLB 时用）。 */
export function quatToMat3(q: Quat): Mat3 {
  const { x, y, z, w } = q
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y)
  ]
}

/** 便捷：设计系位置 → glTF 米制位置。 */
export function positionDesignToGltf(positionMm: Vec3): Vec3 {
  return mmZUpToGltfYUp(positionMm)
}

/** 便捷：glTF 米制位置 → 设计系 mm 位置。 */
export function positionGltfToDesign(positionM: Vec3): Vec3 {
  return gltfYUpToMmZUp(positionM)
}
