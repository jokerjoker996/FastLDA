/**
 * FastLDA 部件几何 · 向量 / 矩阵 / 欧拉角 / 包围盒工具
 *
 * 约定：
 * - 矩阵为**行主序** number[]（Mat3 长度 9，Mat4 长度 16），列向量约定：p' = M · p。
 * - 欧拉角 rotationDeg = [rx, ry, rz]，合成顺序 R = Rz(rz) · Ry(ry) · Rx(rx)（01 决策 D3）。
 * - 本文件不处理单位换算，也不构造 three 对象。
 */

import type { BBox6, Frame, Vec2, Vec3 } from './types';

/** 3×3 行主序矩阵。 */
export type Mat3 = number[];

/** 4×4 行主序矩阵。 */
export type Mat4 = number[];

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function vec3(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

export function vec2(u: number, v: number): Vec2 {
  return [u, v];
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scaleV(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

export function negate3(a: Vec3): Vec3 {
  return [-a[0], -a[1], -a[2]];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function length3(a: Vec3): number {
  return Math.sqrt(dot(a, a));
}

export function distance3(a: Vec3, b: Vec3): number {
  return length3(sub(a, b));
}

/** 单位化；零长度返回 null（调用方自行决定回退）。 */
export function normalize(a: Vec3): Vec3 | null {
  const len = length3(a);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [a[0] / len, a[1] / len, a[2] / len];
}

/** 单位化，失败时返回 fallback（默认 +Z）。 */
export function normalizeOr(a: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  return normalize(a) ?? [fallback[0], fallback[1], fallback[2]];
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isFiniteVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    isFiniteNumber(v[0]) &&
    isFiniteNumber(v[1]) &&
    isFiniteNumber(v[2])
  );
}

/** 按小数位四舍五入（用于锚点/度量的稳定输出，避免浮点噪声进入断言）。 */
export function round(n: number, digits = 6): number {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

export function roundVec3(v: Vec3, digits = 6): Vec3 {
  return [round(v[0], digits), round(v[1], digits), round(v[2], digits)];
}

// ─────────────────────────── 3×3 ───────────────────────────

export function identity3(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out: number[] = new Array(9).fill(0);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

export function applyMat3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function rotXMat3(deg: number): Mat3 {
  const c = Math.cos(deg * DEG2RAD);
  const s = Math.sin(deg * DEG2RAD);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

export function rotYMat3(deg: number): Mat3 {
  const c = Math.cos(deg * DEG2RAD);
  const s = Math.sin(deg * DEG2RAD);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

export function rotZMat3(deg: number): Mat3 {
  const c = Math.cos(deg * DEG2RAD);
  const s = Math.sin(deg * DEG2RAD);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** R = Rz(rz) · Ry(ry) · Rx(rx)，与契约 D3 一致。 */
export function mat3FromEulerDeg(rotationDeg: Vec3): Mat3 {
  const rz = rotZMat3(rotationDeg[2]);
  const ry = rotYMat3(rotationDeg[1]);
  const rx = rotXMat3(rotationDeg[0]);
  return mulMat3(mulMat3(rz, ry), rx);
}

/**
 * 由旋转矩阵反解 Z-Y-X 欧拉角（R = Rz·Ry·Rx 的逆运算）。
 * 万向锁（|cos β| ≈ 0）时把 γ 取 0，等价姿态仍然正确。
 */
export function mat3ToEulerDeg(m: Mat3): Vec3 {
  const m00 = m[0];
  const m10 = m[3];
  const m20 = m[6];
  const m21 = m[7];
  const m22 = m[8];
  const beta = Math.asin(clamp(-m20, -1, 1));
  const cosBeta = Math.cos(beta);
  if (Math.abs(cosBeta) < 1e-9) {
    return [round(Math.atan2(m21, m22) * RAD2DEG, 9), round(beta * RAD2DEG, 9), 0];
  }
  const gamma = Math.atan2(m10, m00);
  const alpha = Math.atan2(m21, m22);
  return [round(alpha * RAD2DEG, 9), round(beta * RAD2DEG, 9), round(gamma * RAD2DEG, 9)];
}

/** 把方向 from 旋转到方向 to 的最小旋转（罗德里格斯公式）。 */
export function rotationBetweenDirections(from: Vec3, to: Vec3, fallback?: Vec3): Mat3 {
  const f = normalize(from);
  const t = normalize(to);
  if (f === null || t === null) return identity3();
  const axisRaw = cross(f, t);
  const sinA = length3(axisRaw);
  const cosA = clamp(dot(f, t), -1, 1);
  if (sinA < 1e-12) {
    if (cosA > 0) return identity3();
    // 反向：绕任一与 f 垂直的轴转 180°
    const seed = fallback ?? (Math.abs(f[0]) < 0.9 ? ([1, 0, 0] as Vec3) : ([0, 1, 0] as Vec3));
    const perp = normalize(cross(f, seed)) ?? ([0, 1, 0] as Vec3);
    // R = 2·p·pᵀ − I
    return [
      2 * perp[0] * perp[0] - 1, 2 * perp[0] * perp[1], 2 * perp[0] * perp[2],
      2 * perp[1] * perp[0], 2 * perp[1] * perp[1] - 1, 2 * perp[1] * perp[2],
      2 * perp[2] * perp[0], 2 * perp[2] * perp[1], 2 * perp[2] * perp[2] - 1,
    ];
  }
  const k = [axisRaw[0] / sinA, axisRaw[1] / sinA, axisRaw[2] / sinA];
  const c = cosA;
  const s = sinA;
  const vt = 1 - c;
  const [x, y, z] = k;
  return [
    c + vt * x * x, vt * x * y - s * z, vt * x * z + s * y,
    vt * y * x + s * z, c + vt * y * y, vt * y * z - s * x,
    vt * z * x - s * y, vt * z * y + s * x, c + vt * z * z,
  ];
}

/** 把方向 from 对齐到 to 所需的 rotationDeg（Rz·Ry·Rx 表示）。 */
export function rotationDegBetweenDirections(from: Vec3, to: Vec3): Vec3 {
  return mat3ToEulerDeg(rotationBetweenDirections(from, to));
}

// ─────────────────────────── 4×4 ───────────────────────────

export function identity4(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function mulMat4(a: Mat4, b: Mat4): Mat4 {
  const out: number[] = new Array(16).fill(0);
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = sum;
    }
  }
  return out;
}

export function translationMat4(t: Vec3): Mat4 {
  return [1, 0, 0, t[0], 0, 1, 0, t[1], 0, 0, 1, t[2], 0, 0, 0, 1];
}

export function scaleMat4(s: Vec3): Mat4 {
  return [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1];
}

export function mat3ToMat4(m: Mat3): Mat4 {
  return [
    m[0], m[1], m[2], 0,
    m[3], m[4], m[5], 0,
    m[6], m[7], m[8], 0,
    0, 0, 0, 1,
  ];
}

/** 由 frame 组装 4×4：T · R · S（与 01 `ComponentFrame` 语义一致）。 */
export function mat4FromFrame(frame: Frame): Mat4 {
  const rot = mat3ToMat4(mat3FromEulerDeg(frame.rotationDeg));
  const withRot = mulMat4(rot, scaleMat4(frame.scale ?? [1, 1, 1]));
  return mulMat4(translationMat4(frame.position), withRot);
}

/** 沿父链累乘：chain[0] 为最外层。 */
export function mat4FromFrameChain(chain: readonly Frame[]): Mat4 {
  let result = identity4();
  for (const frame of chain) result = mulMat4(result, mat4FromFrame(frame));
  return result;
}

/** 点变换（含平移）。 */
export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

/** 方向变换（只取 3×3 部分，结果单位化）。 */
export function transformDirection(m: Mat4, d: Vec3): Vec3 {
  const raw: Vec3 = [
    m[0] * d[0] + m[1] * d[1] + m[2] * d[2],
    m[4] * d[0] + m[5] * d[1] + m[6] * d[2],
    m[8] * d[0] + m[9] * d[1] + m[10] * d[2],
  ];
  return normalize(raw) ?? [0, 0, 1];
}

// ─────────────────────────── 包围盒 ───────────────────────────

export function bboxEmpty(): BBox6 {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

export function bboxFromPositions(positions: readonly number[]): BBox6 {
  const box = bboxEmpty();
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (z < box[2]) box[2] = z;
    if (x > box[3]) box[3] = x;
    if (y > box[4]) box[4] = y;
    if (z > box[5]) box[5] = z;
  }
  return box;
}

export function bboxUnion(a: BBox6, b: BBox6): BBox6 {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.max(a[3], b[3]),
    Math.max(a[4], b[4]),
    Math.max(a[5], b[5]),
  ];
}

export function bboxSize(box: BBox6): Vec3 {
  return [box[3] - box[0], box[4] - box[1], box[5] - box[2]];
}

export function bboxCenter(box: BBox6): Vec3 {
  return [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2];
}

/** 局部包围盒经矩阵变换后的世界 AABB（用 8 个角点变换后重算，保守且与 05 的比对口径一致）。 */
export function transformBBox(m: Mat4, box: BBox6): BBox6 {
  const corners: Vec3[] = [
    [box[0], box[1], box[2]],
    [box[0], box[1], box[5]],
    [box[0], box[4], box[2]],
    [box[0], box[4], box[5]],
    [box[3], box[1], box[2]],
    [box[3], box[1], box[5]],
    [box[3], box[4], box[2]],
    [box[3], box[4], box[5]],
  ];
  const out = bboxEmpty();
  for (const corner of corners) {
    const p = transformPoint(m, corner);
    out[0] = Math.min(out[0], p[0]);
    out[1] = Math.min(out[1], p[1]);
    out[2] = Math.min(out[2], p[2]);
    out[3] = Math.max(out[3], p[0]);
    out[4] = Math.max(out[4], p[1]);
    out[5] = Math.max(out[5], p[2]);
  }
  return out;
}

/** 计算与主轴垂直的两个基向量，用于"沿任意轴放样截面"。 */
export function perpendicularBasis(axis: Vec3): { u: Vec3; v: Vec3 } {
  const dir = normalizeOr(axis);
  const seed: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = normalize(cross(seed, dir)) ?? [1, 0, 0];
  const v = normalize(cross(dir, u)) ?? [0, 1, 0];
  return { u, v };
}
