/**
 * 变换数学（纯 TS，无 three.js）：欧拉角约定 `R = Rz·Ry·Rx`（决策 D3）。
 *
 * 这里只做**局部/父子复合**与**轴向角**，不生成任何网格；几何生成器（02/07）需要的是
 * `params → 网格`，与这里无关。放内核的原因：
 * - `component.reparent{keepWorldTransform:true}` 必须计算世界变换；
 * - `relation`（mirror / array / tilt）必须把规则写成成员 `frame`；
 * - 这两件事都属于"改文档"，必须在内核里原子完成。
 *
 * 约定：矩阵一律**行主序 3×3 元组**，作用方式为 `v' = M · v`。
 */
import type { Vec3 } from '@fastlda/contracts';
import { degToRad, radToDeg, roundVec3 } from '@fastlda/contracts';

/** 行主序 3×3 矩阵：[m00,m01,m02, m10,m11,m12, m20,m21,m22]。 */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

export const IDENTITY_MAT3: Mat3 = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]) as Mat3;

/** 欧拉角（deg，`Rz·Ry·Rx`）→ 矩阵。 */
export function eulerDegToMatrix(rotationDeg: Vec3): Mat3 {
  const [rxDeg, ryDeg, rzDeg] = rotationDeg;
  const a = degToRad(rxDeg);
  const b = degToRad(ryDeg);
  const g = degToRad(rzDeg);
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const cg = Math.cos(g);
  const sg = Math.sin(g);
  return [
    cg * cb,
    -sg * ca + cg * sb * sa,
    sg * sa + cg * sb * ca,
    sg * cb,
    cg * ca + sg * sb * sa,
    -cg * sa + sg * sb * ca,
    -sb,
    cb * sa,
    cb * ca
  ] as Mat3;
}

/** 矩阵 → 欧拉角（deg，`Rz·Ry·Rx`）。万向锁时 `rz = 0`。 */
export function matrixToEulerDeg(m: Mat3): Vec3 {
  const m20 = m[6];
  const m21 = m[7];
  const m22 = m[8];
  const m00 = m[0];
  const m10 = m[3];
  const m11 = m[4];
  const m12 = m[5];
  const clamped = Math.max(-1, Math.min(1, -m20));
  const ry = Math.asin(clamped);
  const cy = Math.sqrt(m00 * m00 + m10 * m10);
  let rx: number;
  let rz: number;
  if (cy > 1e-9) {
    rx = Math.atan2(m21, m22);
    rz = Math.atan2(m10, m00);
  } else {
    // 万向锁：β = ±90°，γ 与 α 简并，固定 γ = 0
    rx = Math.atan2(-m12, m11);
    rz = 0;
  }
  return normalizeAngles([radToDeg(rx), radToDeg(ry), radToDeg(rz)]);
}

/** 两个旋转矩阵相乘（应用顺序：先 `b` 后 `a`，即 `a · b`）。 */
export function multiplyMat3(a: Mat3, b: Mat3): Mat3 {
  const out: number[] = new Array(9).fill(0);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      let sum = 0;
      for (let k = 0; k < 3; k += 1) {
        sum += (a[row * 3 + k] ?? 0) * (b[k * 3 + col] ?? 0);
      }
      out[row * 3 + col] = sum;
    }
  }
  return out as unknown as Mat3;
}

/** 转置（旋转矩阵的逆 = 转置）。 */
export function transposeMat3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]] as Mat3;
}

/** 矩阵作用于向量。 */
export function applyMat3(m: Mat3, v: Vec3): Vec3 {
  const [x, y, z] = v;
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z
  ];
}

/** 向量取反。 */
export function negateVec3(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]];
}

/** 向量相加。 */
export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/** 向量相减。 */
export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** 向量缩放。 */
export function scaleVec3(v: Vec3, k: number): Vec3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

/** 点乘。 */
export function dotVec3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** 长度。 */
export function lengthVec3(v: Vec3): number {
  return Math.sqrt(dotVec3(v, v));
}

/** 归一化；零向量返回 `null`（调用方据此报 `E_INVALID_PARAM`）。 */
export function normalizeVec3(v: Vec3): Vec3 | null {
  const len = lengthVec3(v);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** 轴向角（Rodrigues）→ 矩阵。轴必须是单位向量。 */
export function axisAngleToMat3(axis: Vec3, angleDeg: number): Mat3 {
  const [x, y, z] = axis;
  const angle = degToRad(angleDeg);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c
  ] as Mat3;
}

/** 轴向角 → 欧拉角（deg，`Rz·Ry·Rx`）。倾转 relation 用它写成员 `frame.rotationDeg`。 */
export function axisAngleToEulerDeg(axis: Vec3, angleDeg: number): Vec3 {
  const unit = normalizeVec3(axis);
  if (unit === null) return [0, 0, 0];
  return matrixToEulerDeg(axisAngleToMat3(unit, angleDeg));
}

/** 把角度规整到 `(-180, 180]`，并消除浮点噪声。 */
export function normalizeAngle(deg: number): number {
  let value = deg % 360;
  if (value > 180) value -= 360;
  if (value <= -180) value += 360;
  return value;
}

/** 逐分量规整角度。 */
export function normalizeAngles(deg: Vec3): Vec3 {
  return normalizeAngle3(deg);
}

function normalizeAngle3(deg: Vec3): Vec3 {
  return [
    Number(normalizeAngle(deg[0]).toFixed(9)),
    Number(normalizeAngle(deg[1]).toFixed(9)),
    Number(normalizeAngle(deg[2]).toFixed(9))
  ];
}

/** 世界变换的累加结果（只含位置与旋转；缩放单独按等比标量处理）。 */
export interface WorldTransform {
  position: Vec3;
  rotation: Mat3;
  /** 沿父链累乘的等比缩放（`frame.scale` 恒等比，见 I15）。 */
  scale: number;
}

/** 局部 `frame` → 矩阵乘法形式（父级变换 · 子级局部变换）。 */
export function composeLocal(world: WorldTransform, position: Vec3, rotationDeg: Vec3, scale = 1): WorldTransform {
  const localRotation = eulerDegToMatrix(rotationDeg);
  const rotated = applyMat3(world.rotation, [position[0] * world.scale, position[1] * world.scale, position[2] * world.scale]);
  return {
    position: addVec3(world.position, rotated),
    rotation: multiplyMat3(world.rotation, localRotation),
    scale: world.scale * scale
  };
}

/** 把四舍五入后的位置写回文档用（避免浮点尾巴进入补丁）。 */
export function roundPosition(position: Vec3, digits = 6): Vec3 {
  return roundVec3(position, digits);
}
