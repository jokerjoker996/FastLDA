/**
 * 纯数学工具：向量、3×3 矩阵、欧拉角（Rz·Ry·Rx，01 决策 D3）与世界变换链。
 * 无任何环境依赖，可在 node / 渲染进程 / 测试中直跑。
 */

import type { Mat3, RigidTransform, Vec3 } from './types';

export const DEG = Math.PI / 180;

export function vec3(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

export function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

export function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => isFiniteNumber(n));
}

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecScale(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function length(a: Vec3): number {
  return Math.sqrt(dot(a, a));
}

export function normalize(a: Vec3): Vec3 {
  const len = length(a);
  if (!(len > 0) || !Number.isFinite(len)) {
    return [0, 0, 0];
  }
  return [a[0] / len, a[1] / len, a[2] / len];
}

export function distance(a: Vec3, b: Vec3): number {
  return length(vecSub(a, b));
}

export function sameVec3(a: Vec3, b: Vec3, tol = 1e-9): boolean {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

export const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      out[row * 3 + col] =
        a[row * 3 + 0] * b[0 * 3 + col] +
        a[row * 3 + 1] * b[1 * 3 + col] +
        a[row * 3 + 2] * b[2 * 3 + col];
    }
  }
  return out;
}

export function mat3Vec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mat3Transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function mat3FromAxes(x: Vec3, y: Vec3, z: Vec3): Mat3 {
  // 行主序：列向量为 x/y/z，所以 m = [x0 y0 z0; x1 y1 z1; x2 y2 z2]
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

export function rotateX(rad: number): Mat3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

export function rotateY(rad: number): Mat3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

export function rotateZ(rad: number): Mat3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/**
 * 01 决策 D3：`rotationDeg = [rx, ry, rz]`，R = Rz·Ry·Rx（内旋 Z-Y-X）。
 * 任何其它顺序都会与参数面板/导出结果不一致。
 */
export function eulerDegToMat3(rotationDeg: Vec3): Mat3 {
  const rx = rotationDeg[0] * DEG;
  const ry = rotationDeg[1] * DEG;
  const rz = rotationDeg[2] * DEG;
  return mat3Mul(rotateZ(rz), mat3Mul(rotateY(ry), rotateX(rx)));
}

/** 等比缩放（01 不变量 I15：scale 只允许等比）。 */
export function uniformScale(frameScale: Vec3 | undefined): number {
  if (!frameScale) return 1;
  const sx = frameScale[0];
  const sy = frameScale[1];
  const sz = frameScale[2];
  const avg = (sx + sy + sz) / 3;
  return Number.isFinite(avg) && avg > 0 ? avg : 1;
}

export const IDENTITY_TRANSFORM: RigidTransform = { r: IDENTITY3, t: [0, 0, 0] };

export function composeTransform(parent: RigidTransform, frame: { position: Vec3; rotationDeg: Vec3; scale?: Vec3 }): RigidTransform {
  const s = uniformScale(frame.scale);
  const rLocal = eulerDegToMat3(frame.rotationDeg);
  const r = mat3Mul(parent.r, rLocal);
  const t = vecAdd(mat3Vec(parent.r, vecScale(frame.position, s)), parent.t);
  return { r, t };
}

export function applyTransform(tr: RigidTransform, p: Vec3): Vec3 {
  return vecAdd(mat3Vec(tr.r, p), tr.t);
}

export function transformDirection(tr: RigidTransform, d: Vec3): Vec3 {
  return mat3Vec(tr.r, d);
}

/** 世界坐标系下的轴对齐包围盒。 */
export interface Aabb {
  min: Vec3;
  max: Vec3;
}

export function aabbFromPoints(points: ArrayLike<number>, stride = 3): Aabb {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < points.length; i += stride) {
    const x = points[i];
    const y = points[i + 1];
    const z = points[i + 2];
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (minX === Infinity) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

export function aabbValid(a: Aabb): boolean {
  return (
    isFiniteNumber(a.min[0]) &&
    isFiniteNumber(a.min[1]) &&
    isFiniteNumber(a.min[2]) &&
    isFiniteNumber(a.max[0]) &&
    isFiniteNumber(a.max[1]) &&
    isFiniteNumber(a.max[2])
  );
}

export function aabbFromArray(arr: number[] | undefined): Aabb | null {
  if (!arr || arr.length !== 6) return null;
  const a: Aabb = { min: [arr[0], arr[1], arr[2]], max: [arr[3], arr[4], arr[5]] };
  return aabbValid(a) ? a : null;
}

export function aabbToArray(a: Aabb): number[] {
  return [a.min[0], a.min[1], a.min[2], a.max[0], a.max[1], a.max[2]];
}

export function aabbUnion(a: Aabb, b: Aabb): Aabb {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

export function aabbSize(a: Aabb): Vec3 {
  return [a.max[0] - a.min[0], a.max[1] - a.min[1], a.max[2] - a.min[2]];
}

export function aabbDiagonal(a: Aabb): number {
  const s = aabbSize(a);
  return Math.sqrt(s[0] * s[0] + s[1] * s[1] + s[2] * s[2]);
}

export function aabbCenter(a: Aabb): Vec3 {
  return [(a.min[0] + a.max[0]) / 2, (a.min[1] + a.max[1]) / 2, (a.min[2] + a.max[2]) / 2];
}

export function aabbContainsPoint(a: Aabb, p: Vec3, tol = 0): boolean {
  return (
    p[0] >= a.min[0] - tol &&
    p[0] <= a.max[0] + tol &&
    p[1] >= a.min[1] - tol &&
    p[1] <= a.max[1] + tol &&
    p[2] >= a.min[2] - tol &&
    p[2] <= a.max[2] + tol
  );
}

/** 两个 AABB 之间的分离距离（相交时为 0）。 */
export function aabbGap(a: Aabb, b: Aabb): number {
  const dx = Math.max(a.min[0] - b.max[0], b.min[0] - a.max[0], 0);
  const dy = Math.max(a.min[1] - b.max[1], b.min[1] - a.max[1], 0);
  const dz = Math.max(a.min[2] - b.max[2], b.min[2] - a.max[2], 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function aabbOverlaps(a: Aabb, b: Aabb, tol = 0): boolean {
  return (
    a.min[0] <= b.max[0] + tol &&
    a.max[0] + tol >= b.min[0] &&
    a.min[1] <= b.max[1] + tol &&
    a.max[1] + tol >= b.min[1] &&
    a.min[2] <= b.max[2] + tol &&
    a.max[2] + tol >= b.min[2]
  );
}

/** 变换一个 AABB 的 8 个角点后求新 AABB（保守，用于世界包围盒）。 */
export function transformAabb(tr: RigidTransform, a: Aabb): Aabb {
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i += 1) {
    const p: Vec3 = [
      i & 1 ? a.max[0] : a.min[0],
      i & 2 ? a.max[1] : a.min[1],
      i & 4 ? a.max[2] : a.min[2],
    ];
    corners.push(applyTransform(tr, p));
  }
  const flat: number[] = [];
  for (const c of corners) flat.push(c[0], c[1], c[2]);
  return aabbFromPoints(flat);
}

/** 由中心 + 半径构造 AABB（旋翼桨盘、涵道内腔等解析几何用）。 */
export function aabbFromSphere(center: Vec3, radius: number): Aabb {
  return {
    min: [center[0] - radius, center[1] - radius, center[2] - radius],
    max: [center[0] + radius, center[1] + radius, center[2] + radius],
  };
}

/** OBB（有向包围盒）：中心 + 三个半轴向量（含单位方向与半径）。 */
export interface Obb {
  center: Vec3;
  axes: [Vec3, Vec3, Vec3];
  halfSizes: Vec3;
}

export function obbFromAabb(tr: RigidTransform, a: Aabb): Obb {
  const center = applyTransform(tr, aabbCenter(a));
  const s = aabbSize(a);
  const colX = normalize([tr.r[0], tr.r[3], tr.r[6]]);
  const colY = normalize([tr.r[1], tr.r[4], tr.r[7]]);
  const colZ = normalize([tr.r[2], tr.r[5], tr.r[8]]);
  return { center, axes: [colX, colY, colZ], halfSizes: [s[0] / 2, s[1] / 2, s[2] / 2] };
}

/** 15 轴分离轴测试（OBB vs OBB）；返回是否相交。 */
export function obbIntersects(a: Obb, b: Obb, tol = 1e-9): boolean {
  const axesA: Vec3[] = [a.axes[0], a.axes[1], a.axes[2]];
  const axesB: Vec3[] = [b.axes[0], b.axes[1], b.axes[2]];
  const candidates: Vec3[] = [...axesA, ...axesB];
  for (const u of axesA) {
    for (const v of axesB) {
      const c = cross(u, v);
      if (length(c) > 1e-6) candidates.push(normalize(c));
    }
  }
  const d = vecSub(b.center, a.center);
  for (const axis of candidates) {
    const ra = obbRadius(a, axis);
    const rb = obbRadius(b, axis);
    if (Math.abs(dot(d, axis)) > ra + rb + tol) {
      return false;
    }
  }
  return true;
}

function obbRadius(o: Obb, axis: Vec3): number {
  return (
    Math.abs(dot(o.axes[0], axis)) * o.halfSizes[0] +
    Math.abs(dot(o.axes[1], axis)) * o.halfSizes[1] +
    Math.abs(dot(o.axes[2], axis)) * o.halfSizes[2]
  );
}

/** 世界包围盒与材料体积无关的近似体积（仅用于尺度离群提示，不作工程结论）。 */
export function aabbVolume(a: Aabb): number {
  const s = aabbSize(a);
  return Math.max(0, s[0]) * Math.max(0, s[1]) * Math.max(0, s[2]);
}
