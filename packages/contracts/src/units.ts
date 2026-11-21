/**
 * 单位与轴向：**全局只在这一处定义、只在一处换算**（决策 D2 / D3 / D14）。
 *
 * | 项 | 约定 |
 * |---|---|
 * | 文档内部长度 | `mm`（不做米制） |
 * | 文档内部角度 | `deg` |
 * | 轴系 | `+X` 前 / `+Y` 右 / `+Z` 上（右手系） |
 * | 欧拉角 | `rotationDeg = [rx, ry, rz]`，`R = Rz·Ry·Rx`（内旋 Z-Y-X） |
 * | glTF 边界 | 米制 Y-up；`(x_g, y_g, z_g) = (x/1000, z/1000, −y/1000)`，行列式 **+1**（纯旋转，无镜像） |
 *
 * ⚠ 符号写错（例如 `(−x, z, y)`）会产生镜像：左右对称布局会**悄悄左右互换**，
 * 而画面"看起来仍然对"。因此必须有黄金用例（AC-42），且**禁止在文档里存 glTF 坐标**。
 */

export type Vec3 = [number, number, number];

export const UNITS = { length: 'mm', angle: 'deg' } as const;

export const AXES = {
  forward: '+X',
  right: '+Y',
  up: '+Z',
  eulerOrder: 'Rz*Ry*Rx',
} as const;

export type LengthUnit = 'mm' | 'm' | 'cm' | 'in';
export type UpAxis = 'Z' | 'Y';

/** 1 个源单位 = 多少毫米（导入边界一次性用，之后文档内不再出现其它单位）。 */
export const UNIT_TO_MM: Readonly<Record<LengthUnit, number>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
};

/** mm → m 的线性缩放（glTF 边界换算的唯一来源，供矩阵与断言复用）。 */
export const MM_TO_M = 0.001;

/** m → mm 的线性缩放。 */
export const M_TO_MM = 1000;

export function toMillimeters(value: number, unit: LengthUnit): number {
  return value * UNIT_TO_MM[unit];
}

export function fromMillimeters(valueMm: number, unit: LengthUnit): number {
  return valueMm / UNIT_TO_MM[unit];
}

export function vec3ToMillimeters(value: Vec3, unit: LengthUnit): Vec3 {
  const k = UNIT_TO_MM[unit];
  return [value[0] * k, value[1] * k, value[2] * k];
}

/** 内部 mm + Z-up → glTF 米 + Y-up（D14）。 */
export function mmZUpToGltfYUp(value: Vec3): Vec3 {
  return [value[0] / 1000, value[2] / 1000, -value[1] / 1000];
}

/** glTF 米 + Y-up → 内部 mm + Z-up（D14 的逆变换，行列式同为 +1）。 */
export function gltfYUpToMmZUp(value: Vec3): Vec3 {
  return [value[0] * 1000, -value[2] * 1000, value[1] * 1000];
}

export function isFiniteVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** 保留固定小数位，避免跨平台浮点尾巴污染 golden 比对。 */
export function roundTo(value: number, digits = 6): number {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
}

export function roundVec3(value: Vec3, digits = 6): Vec3 {
  return [roundTo(value[0], digits), roundTo(value[1], digits), roundTo(value[2], digits)];
}
