/**
 * 纯数学：欧拉角 → 矩阵、父子变换合成、AABB 运算（**零依赖**）。
 *
 * 契约（01 D3 / 02–05 一致）：`frame.rotationDeg = [rx, ry, rz]`，应用顺序
 * `R = Rz·Ry·Rx`（内旋 Z-Y-X），列向量右乘 `v' = R·v`。任何地方**不得**换一种顺序解释同一组数。
 *
 * 这里不做 three.js 的事：`packages/io` 是内核包（06 §4.1 R-A），
 * 且主进程**禁止**出现几何管线（R-E），所以变换矩阵必须自己能算。
 */

export type Vec3 = [number, number, number];
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

/** 轴对齐包围盒：`[minX, minY, minZ, maxX, maxY, maxZ]`（mm，与 05 §5.1 `bboxAabbMm` 同序） */
export type Aabb = readonly [number, number, number, number, number, number];

export const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** `R = Rz·Ry·Rx`，行主序 3×3。 */
export function rotationMatrixFromEulerDeg(rotationDeg: Vec3): Mat3 {
  const [rx, ry, rz] = rotationDeg;
  const cx = Math.cos(degToRad(rx));
  const sx = Math.sin(degToRad(rx));
  const cy = Math.cos(degToRad(ry));
  const sy = Math.sin(degToRad(ry));
  const cz = Math.cos(degToRad(rz));
  const sz = Math.sin(degToRad(rz));

  // Rz·Ry·Rx 展开
  const m00 = cz * cy;
  const m01 = cz * sy * sx - sz * cx;
  const m02 = cz * sy * cx + sz * sx;
  const m10 = sz * cy;
  const m11 = sz * sy * sx + cz * cx;
  const m12 = sz * sy * cx - cz * sx;
  const m20 = -sy;
  const m21 = cy * sx;
  const m22 = cy * cx;
  return [m00, m01, m02, m10, m11, m12, m20, m21, m22];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out: number[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      out.push(
        (a[row * 3] as number) * (b[col] as number) +
          (a[row * 3 + 1] as number) * (b[3 + col] as number) +
          (a[row * 3 + 2] as number) * (b[6 + col] as number)
      );
    }
  }
  return out as unknown as Mat3;
}

export function applyMat3(m: Mat3, v: Vec3): Vec3 {
  return [
    (m[0] as number) * v[0] + (m[1] as number) * v[1] + (m[2] as number) * v[2],
    (m[3] as number) * v[0] + (m[4] as number) * v[1] + (m[5] as number) * v[2],
    (m[6] as number) * v[0] + (m[7] as number) * v[1] + (m[8] as number) * v[2]
  ];
}

export function determinant3(m: Mat3): number {
  return (
    (m[0] as number) *
      ((m[4] as number) * (m[8] as number) - (m[5] as number) * (m[7] as number)) -
    (m[1] as number) * ((m[3] as number) * (m[8] as number) - (m[5] as number) * (m[6] as number)) +
    (m[2] as number) * ((m[3] as number) * (m[7] as number) - (m[4] as number) * (m[6] as number))
  );
}

/** 刚体变换：`v_world = rotation · v_local + translation`。 */
export interface Affine {
  rotation: Mat3;
  translation: Vec3;
}

export const IDENTITY_AFFINE: Affine = { rotation: IDENTITY_MAT3, translation: [0, 0, 0] };

/** `parent ∘ child`：先把 child 应用到点，再应用 parent。 */
export function composeAffine(parent: Affine, child: Affine): Affine {
  const rotated = applyMat3(parent.rotation, child.translation);
  return {
    rotation: mulMat3(parent.rotation, child.rotation),
    translation: [
      rotated[0] + parent.translation[0],
      rotated[1] + parent.translation[1],
      rotated[2] + parent.translation[2]
    ]
  };
}

export function applyAffine(affine: Affine, point: Vec3): Vec3 {
  const rotated = applyMat3(affine.rotation, point);
  return [
    rotated[0] + affine.translation[0],
    rotated[1] + affine.translation[1],
    rotated[2] + affine.translation[2]
  ];
}

/** 只旋转不平移（法向/轴向用；非等比缩放不参与，见 I15 只允许等比）。 */
export function applyAffineDirection(affine: Affine, direction: Vec3): Vec3 {
  return applyMat3(affine.rotation, direction);
}

/** glTF / 四点矩阵用列主序 4×4（16 个数，行主序转置后的顺序）。 */
export function affineToColumnMajor16(affine: Affine): number[] {
  const m = affine.rotation;
  const t = affine.translation;
  return [
    m[0] as number,
    m[3] as number,
    m[6] as number,
    0,
    m[1] as number,
    m[4] as number,
    m[7] as number,
    0,
    m[2] as number,
    m[5] as number,
    m[8] as number,
    0,
    t[0],
    t[1],
    t[2],
    1
  ];
}

export function vec3Length(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

export function normalizeVec3(v: Vec3): Vec3 | null {
  const length = vec3Length(v);
  if (!Number.isFinite(length) || length <= 1e-12) return null;
  return [v[0] / length, v[1] / length, v[2] / length];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function scaleVec(v: Vec3, k: number): Vec3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

/** 两个方向向量的夹角（度）；任一为零向量返回 null（不做"猜"。 */
export function angleBetweenDeg(a: Vec3, b: Vec3): number | null {
  const na = normalizeVec3(a);
  const nb = normalizeVec3(b);
  if (!na || !nb) return null;
  const cosine = Math.max(-1, Math.min(1, dot(na, nb)));
  return radToDeg(Math.acos(cosine));
}

// ───────────── AABB ─────────────

export function isEmptyAabb(box: Aabb): boolean {
  return box[3] < box[0] || box[4] < box[1] || box[5] < box[2];
}

export function aabbSize(box: Aabb): Vec3 {
  return [box[3] - box[0], box[4] - box[1], box[5] - box[2]];
}

export function aabbDiagonal(box: Aabb): number {
  const size = aabbSize(box);
  return Math.hypot(size[0], size[1], size[2]);
}

export function aabbCenter(box: Aabb): Vec3 {
  return [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2];
}

export function aabbFromPoints(points: readonly Vec3[]): Aabb | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const point of points) {
    if (!point.every((n) => Number.isFinite(n))) return null;
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    minZ = Math.min(minZ, point[2]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
    maxZ = Math.max(maxZ, point[2]);
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

export function mergeAabb(a: Aabb, b: Aabb): Aabb {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.max(a[3], b[3]),
    Math.max(a[4], b[4]),
    Math.max(a[5], b[5])
  ];
}

/** 把局部 AABB 变换成世界 AABB（8 个角点的包围盒；**不是**精确体积，只用于宽相位）。 */
export function transformAabb(affine: Affine, box: Aabb): Aabb {
  const points: Vec3[] = [];
  for (let i = 0; i < 8; i += 1) {
    const x = i & 1 ? box[3] : box[0];
    const y = i & 2 ? box[4] : box[1];
    const z = i & 4 ? box[5] : box[2];
    points.push(applyAffine(affine, [x, y, z]));
  }
  return aabbFromPoints(points) as Aabb;
}

export function isPointInsideAabb(point: Vec3, box: Aabb, toleranceMm = 0): boolean {
  return (
    point[0] >= box[0] - toleranceMm &&
    point[0] <= box[3] + toleranceMm &&
    point[1] >= box[1] - toleranceMm &&
    point[1] <= box[4] + toleranceMm &&
    point[2] >= box[2] - toleranceMm &&
    point[2] <= box[5] + toleranceMm
  );
}

/** 点到 AABB 的最近距离（在盒内为 0）。 */
export function distancePointToAabb(point: Vec3, box: Aabb): number {
  const dx = Math.max(box[0] - point[0], 0, point[0] - box[3]);
  const dy = Math.max(box[1] - point[1], 0, point[1] - box[4]);
  const dz = Math.max(box[2] - point[2], 0, point[2] - box[5]);
  return Math.hypot(dx, dy, dz);
}

export interface AabbGap {
  /** 每轴间隙（负数 = 该轴重叠深度） */
  gaps: Vec3;
  /** 三轴间隙的最大值：`> 0` 表示分离，`<= 0` 表示 AABB 相交 */
  gap: number;
}

export function aabbGap(a: Aabb, b: Aabb): AabbGap {
  const gaps: Vec3 = [
    Math.max(b[0] - a[3], a[0] - b[3]),
    Math.max(b[1] - a[4], a[1] - b[4]),
    Math.max(b[2] - a[5], a[2] - b[5])
  ];
  return { gaps, gap: Math.max(gaps[0], gaps[1], gaps[2]) };
}

export function aabbIntersects(a: Aabb, b: Aabb, toleranceMm = 0): boolean {
  return aabbGap(a, b).gap < -toleranceMm;
}

/** 夹取到区间（保守裁剪与阈值判定共用）。 */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
