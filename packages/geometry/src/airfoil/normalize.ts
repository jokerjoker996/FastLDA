/**
 * 翼型几何规范化与几何量计算
 * ---------------------------------------------------------------------------
 * 所有函数的输入输出都是一次性数据（不做原地修改），便于撤销/重做与黄金用例比较。
 * 07 §2.2 的健壮性要求全部在这里落地：去重、单位大小归一（放到 parse.ts）、
 * 后缘闭合、厚度/弯度/间隙计算。
 */

import type { AirfoilMetrics, AirfoilPoint } from './types';

const EPS = 1e-9;

/** 线性插值取 x 处的 y（points 必须按 x 递增）；x 超界时取端点。 */
export function interpolateY(points: readonly AirfoilPoint[], x: number): number {
  if (points.length === 0) return 0;
  if (x <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (x >= a[0] && x <= b[0]) {
      const span = b[0] - a[0];
      if (span <= EPS) return b[1];
      const f = (x - a[0]) / span;
      return a[1] + (b[1] - a[1]) * f;
    }
  }
  return last[1];
}

/** 按 x 递增稳定排序（同 x 保持原顺序，保证前缘/后缘点的归属不被搅乱）。 */
export function sortSurfaceByXAscending(points: readonly AirfoilPoint[]): AirfoilPoint[] {
  return points
    .map((p, index) => ({ p, index }))
    .sort((a, b) => (a.p[0] === b.p[0] ? a.index - b.index : a.p[0] - b.p[0]))
    .map((entry) => [entry.p[0], entry.p[1]] as AirfoilPoint);
}

/** 去掉同一表面上相邻重复点（07 §2.2"前缘重复点 → 去重并记录"）。 */
export function dedupeSurface(
  points: readonly AirfoilPoint[],
  epsilon = 1e-7,
): { points: AirfoilPoint[]; removed: number } {
  const out: AirfoilPoint[] = [];
  let removed = 0;
  for (const point of points) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev[0] - point[0]) <= epsilon && Math.abs(prev[1] - point[1]) <= epsilon) {
      removed += 1;
      continue;
    }
    out.push([point[0], point[1]]);
  }
  return { points: out, removed };
}

/**
 * 后缘闭合：上下后缘点 y 不同则按中点闭合，并回报闭合前的间隙。
 * 07 §2.2："记录 teGapRatio，默认按中点闭合，> 1% 弦长时告警"。
 */
export function closeTrailingEdge(
  upper: readonly AirfoilPoint[],
  lower: readonly AirfoilPoint[],
): { upper: AirfoilPoint[]; lower: AirfoilPoint[]; teGapRatio: number; closedBy: 'none' | 'midpoint' } {
  const u = upper.map((p) => [p[0], p[1]] as AirfoilPoint);
  const l = lower.map((p) => [p[0], p[1]] as AirfoilPoint);
  if (u.length === 0 || l.length === 0) return { upper: u, lower: l, teGapRatio: 0, closedBy: 'none' };

  const uTe = u[u.length - 1];
  const lTe = l[l.length - 1];
  const gap = Math.abs(uTe[1] - lTe[1]);
  if (gap <= 1e-6) return { upper: u, lower: l, teGapRatio: 0, closedBy: 'none' };

  const mid = (uTe[1] + lTe[1]) / 2;
  u[u.length - 1] = [uTe[0], mid];
  l[l.length - 1] = [lTe[0], mid];
  return { upper: u, lower: l, teGapRatio: gap, closedBy: 'midpoint' };
}

/** 余弦分布站位（0..1，两端更密，前缘捕捉更准）。 */
export function cosineSpacingStations(count: number): number[] {
  const n = Math.max(2, Math.floor(count));
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) out.push(0.5 * (1 - Math.cos((Math.PI * i) / (n - 1))));
  out[0] = 0;
  out[n - 1] = 1;
  return out;
}

/** 沿曲线按 x 等距重采样（超过点数上限时用；07 §6.3 上限 500/面）。 */
export function resampleSurfaceByX(points: readonly AirfoilPoint[], count: number): AirfoilPoint[] {
  if (points.length === 0) return [];
  const n = Math.max(2, Math.floor(count));
  const stations = cosineSpacingStations(n);
  return stations.map((x) => [x, interpolateY(points, x)] as AirfoilPoint);
}

/** 法向厚度缩放：只缩放 y（相对中弧线），不改 x（07 §5.1.1 `thicknessScale`）。 */
export function scaleThickness(
  upper: readonly AirfoilPoint[],
  lower: readonly AirfoilPoint[],
  scale: number,
): { upper: AirfoilPoint[]; lower: AirfoilPoint[] } {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    upper: upper.map((p) => [p[0], p[1] * k] as AirfoilPoint),
    lower: lower.map((p) => [p[0], p[1] * k] as AirfoilPoint),
  };
}

/** 上下翻转（01 `params.airfoilInvert`、OpenVSP `Invert`）。 */
export function invertAirfoil(
  upper: readonly AirfoilPoint[],
  lower: readonly AirfoilPoint[],
): { upper: AirfoilPoint[]; lower: AirfoilPoint[] } {
  return {
    upper: lower.map((p) => [p[0], -p[1]] as AirfoilPoint).reverse(),
    lower: upper.map((p) => [p[0], -p[1]] as AirfoilPoint).reverse(),
  };
}

/**
 * 计算翼型几何量。
 * 用同一组 x 站位在中弧线两侧插值，保证"厚度"是同一弦向位置上的上下表面差。
 */
export function computeAirfoilMetrics(
  upper: readonly AirfoilPoint[],
  lower: readonly AirfoilPoint[],
  teGapRatioRaw?: number,
): AirfoilMetrics {
  const samples = 201;
  const stations = cosineSpacingStations(samples);
  let thicknessRatio = 0;
  let thicknessAt = 0;
  let camberRatio = 0;
  let camberAt = 0;

  for (const x of stations) {
    const yu = interpolateY(upper, x);
    const yl = interpolateY(lower, x);
    const thickness = yu - yl;
    if (thickness > thicknessRatio) {
      thicknessRatio = thickness;
      thicknessAt = x;
    }
    const camber = Math.abs((yu + yl) / 2);
    if (camber > camberRatio) {
      camberRatio = camber;
      camberAt = x;
    }
  }

  const uTe = upper.length > 0 ? upper[upper.length - 1] : ([1, 0] as AirfoilPoint);
  const lTe = lower.length > 0 ? lower[lower.length - 1] : ([1, 0] as AirfoilPoint);
  const teGapRatio =
    typeof teGapRatioRaw === 'number' ? teGapRatioRaw : Math.abs(uTe[1] - lTe[1]);

  return {
    thicknessRatio,
    thicknessAt,
    camberRatio,
    camberAt,
    teGapRatio,
    upperPointCount: upper.length,
    lowerPointCount: lower.length,
  };
}

/** 数值保护：把 -0 归一成 0，避免快照/哈希出现 `-0` 噪声。 */
export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
