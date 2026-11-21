/**
 * 角度与向量工具 —— **翼面与部件几何共用的一段代码**
 * ---------------------------------------------------------------------------
 * 这是 01 §5.6.4 末尾"权威符号表"的唯一实现点。02-部件几何 必须复用本文件
 * （旋翼上反/倾转安装会用到同一套符号），禁止各自再写一份。
 *
 * 权威约定（01 D3 + §5.6.4）：
 * - 轴系：`+X` 前、`+Y` 右、`+Z` 上（右手系）；
 * - 欧拉角：`frame.rotationDeg = [rx,ry,rz]`，**R = Rz·Ry·Rx**（先 X 后 Y 再 Z）；
 * - 上反 `dihedralDeg`：**梢部向上为正**。右翼（展向 +Y）绕 **+X** 转 `+φ`：
 *   `(0,b,0) → (0, b·cosφ, b·sinφ)`，φ>0 时 z>0 ✓；
 * - 扭转 `twistDeg` / 安装角 `incidenceDeg`：**前缘上抬为正**，实现为绕 **+Y** 转 **−角度**：
 *   `Ry(θ)` 下前缘点 `(c,0,0) → z' = −c·sinθ`，故 `θ = −twist` 才使前缘上抬 ✓。
 *
 * 这两个符号是"两套实现各自算对、拼起来却镜像/反向"的典型来源（01 原文警告），
 * 因此这里既给公式也给**黄金用例**（`test/wing/angles.test.ts`）。
 */

import type { Vec3 } from './types';

/** 度 → 弧度。 */
export const DEG_TO_RAD = Math.PI / 180;
/** 弧度 → 度。 */
export const RAD_TO_DEG = 180 / Math.PI;

/** 常量：π。 */
export const PI = Math.PI;

/** 度转弧度。 */
export function degToRad(deg: number): number {
  return deg * DEG_TO_RAD;
}

/** 弧度转度。 */
export function radToDeg(rad: number): number {
  return rad * RAD_TO_DEG;
}

/** 上反角 → 绕 +X 的旋转弧度（右翼；01 权威符号）。 */
export function dihedralDegToRotXRad(dihedralDeg: number): number {
  return degToRad(dihedralDeg);
}

/** "前缘上抬为正"的俯仰角 → 绕 +Y 的旋转弧度（取负；01 权威符号）。 */
export function pitchUpDegToRotYRad(pitchUpDeg: number): number {
  return -degToRad(pitchUpDeg);
}

/** 向量加法。 */
export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/** 向量减法（`a − b`）。 */
export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** 数乘。 */
export function scaleVec3(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/** 点积。 */
export function dotVec3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** 叉积。 */
export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** 模长。 */
export function lengthVec3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

/** 归一化（零向量返回 `[0,0,1]`，避免 NaN 扩散到网格）。 */
export function normalizeVec3(a: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  const len = lengthVec3(a);
  if (!(len > 1e-12)) return [fallback[0], fallback[1], fallback[2]];
  return [a[0] / len, a[1] / len, a[2] / len];
}

/** 绕 +X 轴旋转（右手定则）。 */
export function rotateAboutX(point: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [point[0], point[1] * c - point[2] * s, point[1] * s + point[2] * c];
}

/** 绕 +Y 轴旋转（右手定则）。 */
export function rotateAboutY(point: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [point[0] * c + point[2] * s, point[1], -point[0] * s + point[2] * c];
}

/** 绕 +Z 轴旋转（右手定则）。 */
export function rotateAboutZ(point: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [point[0] * c - point[1] * s, point[0] * s + point[1] * c, point[2]];
}

/**
 * 绕任意轴旋转（Rodrigues 公式），轴过 `pivot` 点。
 * 用于倾转（`TiltRule.tiltAxis` + `pivotLocal`，01 §5.3）。
 */
export function rotateAboutAxis(point: Vec3, pivot: Vec3, axis: Vec3, deg: number): Vec3 {
  const unit = normalizeVec3(axis);
  const rad = degToRad(deg);
  const p = subVec3(point, pivot);
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const dot = dotVec3(unit, p);
  const cross = crossVec3(unit, p);
  const rotated: Vec3 = [
    p[0] * cosA + cross[0] * sinA + unit[0] * dot * (1 - cosA),
    p[1] * cosA + cross[1] * sinA + unit[1] * dot * (1 - cosA),
    p[2] * cosA + cross[2] * sinA + unit[2] * dot * (1 - cosA),
  ];
  return addVec3(rotated, pivot);
}

/** 3×3 矩阵（行主序：`m[row][col]`）。 */
export type Mat3 = [[number, number, number], [number, number, number], [number, number, number]];

/** 绕 +X 的旋转矩阵。 */
export function mat3RotX(rad: number): Mat3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    [1, 0, 0],
    [0, c, -s],
    [0, s, c],
  ];
}

/** 绕 +Y 的旋转矩阵。 */
export function mat3RotY(rad: number): Mat3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    [c, 0, s],
    [0, 1, 0],
    [-s, 0, c],
  ];
}

/** 绕 +Z 的旋转矩阵。 */
export function mat3RotZ(rad: number): Mat3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    [c, -s, 0],
    [s, c, 0],
    [0, 0, 1],
  ];
}

/** 矩阵乘法（`a·b`）。 */
export function mat3Multiply(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      out[row][col] = a[row][0] * b[0][col] + a[row][1] * b[1][col] + a[row][2] * b[2][col];
    }
  }
  return out;
}

/** 矩阵作用于向量。 */
export function mat3Apply(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

/**
 * 欧拉角 → 旋转矩阵，**R = Rz·Ry·Rx**（01 D3；等价"内旋 Z-Y-X"）。
 * 注意：**不是** Rx·Ry·Rz（那是内旋 X-Y-Z，结果不同）。
 */
export function eulerDegToMat3(rotationDeg: Vec3): Mat3 {
  const rx = mat3RotX(degToRad(rotationDeg[0]));
  const ry = mat3RotY(degToRad(rotationDeg[1]));
  const rz = mat3RotZ(degToRad(rotationDeg[2]));
  return mat3Multiply(mat3Multiply(rz, ry), rx);
}

/** 点经过局部变换：`p' = R·p + t`（`R = Rz·Ry·Rx`）。 */
export function transformPoint(
  point: Vec3,
  rotationDeg: Vec3,
  position: Vec3,
): Vec3 {
  const rotated = mat3Apply(eulerDegToMat3(rotationDeg), point);
  return addVec3(rotated, position);
}

/** 角度规整到 `(-180, 180]`。 */
export function normalizeDeg(deg: number): number {
  let value = deg % 360;
  if (value <= -180) value += 360;
  if (value > 180) value -= 360;
  return Object.is(value, -0) ? 0 : value;
}

/** 数值稳定性辅助：把 `-0` 归一成 `0`。 */
export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
