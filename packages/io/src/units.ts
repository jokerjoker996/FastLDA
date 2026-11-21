/**
 * **单位与轴向的唯一转换点**（05 §5.5 第 3 条、01 决策 D14、AC-25）。
 *
 * 设计文档内部恒为：长度 mm、角度 deg、轴向 +X 前 / +Y 右 / +Z 上（右手、Z-up）。
 * glTF 2.0 / GLB 原生：长度 **米**、上方向 **+Y**、右手（−Z 为相机观察方向）。
 *
 * 规范式（导出）：`p_gltf = ( x/1000, z/1000, −y/1000 )`
 * 逆式（导入）：  `p_design = ( 1000·x_g, −1000·z_g, 1000·y_g )`
 *
 * 该映射的行列式为 **+1（纯旋转，不含镜像）**：若把符号写错成 `(−x, z, y)`，
 * 左右对称布局会悄悄左右互换，且视觉上"看起来对"。因此：
 * 1. 任何其它模块（部件生成器、视口、导出器）**禁止**各自再转一次；
 * 2. 必须配 `f⁻¹∘f = id` 与"只转一次"（幂等）测试。
 */

import type { Mat3, Vec3 } from './types';

export const DESIGN_UNITS = { length: 'mm', angle: 'deg' } as const;
export const DESIGN_AXES = { forward: '+X', right: '+Y', up: '+Z' } as const;

/** 内部长度单位 → 米 的换算因子（glTF 原生单位）。 */
export const MM_TO_M = 0.001;

/** 常见长度单位到 mm 的换算因子；未知单位返回 null（CHK-UNIT-00）。 */
const LENGTH_TO_MM: Record<string, number> = {
  mm: 1,
  millimeter: 1,
  millimetre: 1,
  millimetres: 1,
  millimeters: 1,
  cm: 10,
  centimeter: 10,
  centimetre: 10,
  m: 1000,
  meter: 1000,
  metre: 1000,
  meters: 1000,
  metres: 1000,
  in: 25.4,
  inch: 25.4,
  inches: 25.4,
  ft: 304.8,
  foot: 304.8,
  feet: 304.8,
  um: 0.001,
  µm: 0.001,
};

export function normalizeUnitName(unit: string | undefined | null): string {
  return (unit ?? '').trim().toLowerCase();
}

/** 单位是否存在且可换算；未知返回 null。 */
export function lengthUnitToMm(unit: string | undefined | null): number | null {
  const key = normalizeUnitName(unit);
  if (!key) return null;
  const factor = LENGTH_TO_MM[key];
  return typeof factor === 'number' ? factor : null;
}

export function isKnownLengthUnit(unit: string | undefined | null): boolean {
  return lengthUnitToMm(unit) !== null;
}

/** 长度换算（只在导入导出边界使用；文档内部禁止调用）。 */
export function convertLength(value: number, fromUnit: string, toUnit: string): number | null {
  const from = lengthUnitToMm(fromUnit);
  const to = lengthUnitToMm(toUnit);
  if (from === null || to === null) return null;
  return (value * from) / to;
}

/** 设计坐标（mm，Z-up）→ glTF 坐标（m，Y-up）。 */
export function designPointToGltf(p: Vec3): Vec3 {
  return [p[0] * MM_TO_M, p[2] * MM_TO_M, -p[1] * MM_TO_M];
}

/** glTF 坐标（m，Y-up）→ 设计坐标（mm，Z-up）。designPointToGltf 的逆。 */
export function gltfPointToDesign(p: Vec3): Vec3 {
  return [p[0] / MM_TO_M, -p[2] / MM_TO_M, p[1] / MM_TO_M];
}

/** 方向向量（不含缩放）：设计 → glTF。 */
export function designDirectionToGltf(d: Vec3): Vec3 {
  return [d[0], d[2], -d[1]];
}

/** 方向向量：glTF → 设计。 */
export function gltfDirectionToDesign(d: Vec3): Vec3 {
  return [d[0], -d[2], d[1]];
}

/**
 * 轴系旋转矩阵 M（行主序）：`g = M · p`，即 `p_gltf = (x, z, −y)`（未含 /1000）。
 * det(M) = +1，M·Mᵀ = I。
 */
export const GLTF_AXIS_MATRIX: Mat3 = [1, 0, 0, 0, 0, 1, 0, -1, 0];

/** 设计坐标系下的旋转矩阵 → glTF 坐标系下的旋转矩阵（R' = M·R·Mᵀ）。 */
export function designRotationToGltf(r: Mat3): Mat3 {
  const m = GLTF_AXIS_MATRIX;
  // M·R：行变换（取 R 的 (x, z, -y) 行）
  const mr: Mat3 = [
    r[0], r[1], r[2],
    r[6], r[7], r[8],
    -r[3], -r[4], -r[5],
  ];
  // (M·R)·Mᵀ：列变换（取 (x, z, -y) 列）
  return [
    mr[0], mr[2], -mr[1],
    mr[3], mr[5], -mr[4],
    mr[6], mr[8], -mr[7],
  ];
}

/** 归一化四元数 [x, y, z, w]（glTF 存储顺序）。 */
export type Quat = [number, number, number, number];

export function quatFromMat3(m: Mat3): Quat {
  const m00 = m[0];
  const m01 = m[1];
  const m02 = m[2];
  const m10 = m[3];
  const m11 = m[4];
  const m12 = m[5];
  const m20 = m[6];
  const m21 = m[7];
  const m22 = m[8];
  const trace = m00 + m11 + m22;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
}

export function mat3FromQuat(q: Quat): Mat3 {
  const [x, y, z, w] = q;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ];
}

/** 旋转矩阵行列式（用于断言换算不含镜像，AC-25 / 01 D14）。 */
export function mat3Determinant(m: Mat3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

/**
 * 常见单位阶跃集合（CHK-UNIT-02）：给定"声明尺寸 / 期望尺寸"的比值，
 * 在 1% 内命中集合则返回建议的换算系数（乘到声明值上得到期望值）。
 */
export function matchUnitRatioRatio(declaredOverExpected: number): number | null {
  if (!Number.isFinite(declaredOverExpected) || declaredOverExpected <= 0) return null;
  const candidates = [25.4, 1 / 25.4, 10, 0.1, 100, 0.01, 1000, 0.001];
  for (const c of candidates) {
    const rel = Math.abs(declaredOverExpected - c) / c;
    if (rel <= 0.01) return 1 / c;
  }
  return null;
}

/** 由比值给出建议的目标单位名称（仅供提示，不自动套用）。 */
export function suggestUnitForScale(scale: number): string | undefined {
  if (!Number.isFinite(scale) || scale <= 0) return undefined;
  const rel = (target: number) => Math.abs(scale - target) / target <= 0.01;
  if (rel(25.4)) return 'in';
  if (rel(1000)) return 'm';
  if (rel(10)) return 'cm';
  if (rel(0.001)) return 'um';
  return undefined;
}
