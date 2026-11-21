/**
 * 翼型（2D 归一化坐标）—— 与 3D 部件资产**分表**（决策 D17），可被多个翼面共享。
 *
 * 硬约束（不变量 I12）：
 * - 必须有 `source`、`license.name`、`contentHash`，缺一即 `E_AIRFOIL_LICENSE`；
 * - 坐标必须是归一化形态：弦长 1、前缘 `x=0`、后缘 `x=1`、`y` 向上为正。
 *
 * 指纹说明：内核**不用** `crypto`（零依赖、可 node 直跑）。这里用非加密指纹占位，
 * 正式入库路径（交换校验 05）会用真实 `sha256:` 覆盖 `contentHash`；
 * 判断"是否同一翼型"只要求**同一次运行内稳定**，不要求加密强度。
 */
import type { Airfoil, AirfoilPoint, AirfoilSource } from '@fastlda/contracts';
import { FastLDAError } from '@fastlda/contracts';
import { fnv1a64Hex, stableStringify } from './structural.js';

/** 允许的翼型来源。 */
export const AIRFOIL_SOURCES: readonly AirfoilSource[] = Object.freeze([
  'selig',
  'lednicer',
  'vsp',
  'naca4',
  'cst'
]) as readonly AirfoilSource[];

/** 单边点数上限（01 §5.3：≤ 400/边）。 */
export const AIRFOIL_MAX_POINTS_PER_SIDE = 400;

/** 默认点数（余弦分布）。 */
export const AIRFOIL_DEFAULT_POINTS = 40;

/** NACA4 参数。 */
export interface Naca4Params {
  /** 最大弯度（占弦长比例，0–0.09）。 */
  m: number;
  /** 最大弯度位置（占弦长比例，0–0.9）。 */
  p: number;
  /** 最大厚度（占弦长比例，0.01–0.4）。 */
  t: number;
}

/** 计算翼型指纹（对归一化坐标做稳定序列化后取非加密指纹）。 */
export function airfoilContentHash(
  upperPts: readonly AirfoilPoint[],
  lowerPts: readonly AirfoilPoint[]
): string {
  return `hash:fnv1a64:${fnv1a64Hex(stableStringify({ upperPts, lowerPts }))}`;
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** 余弦分布站位：前缘密集，后缘稀疏。 */
function cosineStations(count: number): number[] {
  const n = Math.max(2, Math.floor(count));
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const theta = (Math.PI * i) / (n - 1);
    out.push((1 - Math.cos(theta)) / 2);
  }
  return out;
}

/**
 * 生成 NACA4 翼型（m/p/t 均为比例，不是百分数）。
 * `m=0` 时是对称翼型（如 NACA 0012 → `{m:0,p:0,t:0.12}`）。
 */
export function generateNaca4Airfoil(params: Naca4Params, pointCount = AIRFOIL_DEFAULT_POINTS): {
  upperPts: AirfoilPoint[];
  lowerPts: AirfoilPoint[];
} {
  const m = Math.max(0, Math.min(0.09, params.m));
  const p = Math.max(0, Math.min(0.9, params.p));
  const t = Math.max(0.01, Math.min(0.4, params.t));
  const stations = cosineStations(pointCount);

  const yt = (x: number): number =>
    5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4);

  const camber = (x: number): { yc: number; dy: number } => {
    if (m === 0 || p === 0) return { yc: 0, dy: 0 };
    if (x < p) {
      const yc = (m / (p * p)) * (2 * p * x - x * x);
      const dy = ((2 * m) / (p * p)) * (p - x);
      return { yc, dy };
    }
    const denom = (1 - p) * (1 - p);
    const yc = (m / denom) * (1 - 2 * p + 2 * p * x - x * x);
    const dy = ((2 * m) / denom) * (p - x);
    return { yc, dy };
  };

  const upperPts: AirfoilPoint[] = [];
  const lowerPts: AirfoilPoint[] = [];
  for (const x of stations) {
    const { yc, dy } = camber(x);
    const theta = Math.atan(dy);
    const sin = Math.sin(theta);
    const cos = Math.cos(theta);
    const half = yt(x);
    upperPts.push([round6(x - half * sin), round6(yc + half * cos)]);
    lowerPts.push([round6(x + half * sin), round6(yc - half * cos)]);
  }
  return { upperPts, lowerPts };
}

/** 创建一个 NACA4 翼型对象（含来源与许可，满足 I12）。 */
export function createNaca4Airfoil(input: {
  id: string;
  name: string;
  params: Naca4Params;
  pointCount?: number;
}): Airfoil {
  const { upperPts, lowerPts } = generateNaca4Airfoil(input.params, input.pointCount);
  const digits = `${Math.round(input.params.m * 100)}${Math.round(input.params.p * 10)}${Math.round(
    input.params.t * 100
  )}`;
  return {
    id: input.id,
    name: input.name,
    source: 'naca4',
    license: {
      name: 'PublicDomain-NACA4',
      url: 'https://ntrs.nasa.gov/',
      attribution: 'NACA 4-digit thickness/camber formulation (public domain)'
    },
    contentHash: airfoilContentHash(upperPts, lowerPts),
    upperPts,
    lowerPts,
    generator: { kind: 'naca4', m: input.params.m, p: input.params.p, t: input.params.t },
    sourceUri: `naca4:${digits}`
  };
}

/** 结构校验：返回问题列表（空数组 = 通过）。不抛错，便于"加载即校验"聚合报告。 */
export function validateAirfoilShape(airfoil: Partial<Airfoil>, refs?: { airfoilId?: string }): string[] {
  const problems: string[] = [];
  if (typeof airfoil.id !== 'string' || airfoil.id.length === 0) problems.push('缺少 id');
  if (typeof airfoil.name !== 'string' || airfoil.name.length === 0) problems.push('缺少 name');
  if (airfoil.source === undefined || !AIRFOIL_SOURCES.includes(airfoil.source)) {
    problems.push('缺少合法 source');
  }
  const licenseName = airfoil.license?.name;
  if (typeof licenseName !== 'string' || licenseName.trim().length === 0) {
    problems.push('缺少 license.name');
  }
  if (typeof airfoil.contentHash !== 'string' || airfoil.contentHash.length === 0) {
    problems.push('缺少 contentHash');
  }
  const checkPoints = (points: AirfoilPoint[] | undefined, label: string): void => {
    if (!Array.isArray(points) || points.length === 0) {
      problems.push(`${label} 为空`);
      return;
    }
    if (points.length > AIRFOIL_MAX_POINTS_PER_SIDE) {
      problems.push(`${label} 超过 ${AIRFOIL_MAX_POINTS_PER_SIDE} 点上限`);
    }
    for (const point of points) {
      if (!Array.isArray(point) || point.length !== 2) {
        problems.push(`${label} 含非法点`);
        return;
      }
      const [x, y] = point;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        problems.push(`${label} 含非有限数`);
        return;
      }
      if (x < -1e-6 || x > 1 + 1e-6) {
        problems.push(`${label} 的 x 超出 [0,1]（未归一化）`);
        return;
      }
    }
  };
  checkPoints(airfoil.upperPts, 'upperPts');
  checkPoints(airfoil.lowerPts, 'lowerPts');
  void refs;
  return problems;
}

/** 断言翼型可入库；违反 I12 抛 `E_AIRFOIL_LICENSE` / `E_SCHEMA`。 */
export function assertAirfoilUsable(airfoil: Airfoil, airfoilId: string): void {
  const problems = validateAirfoilShape(airfoil, { airfoilId });
  if (problems.length === 0) return;
  const licensing = problems.some(
    (problem) => problem.includes('source') || problem.includes('license') || problem.includes('contentHash')
  );
  throw new FastLDAError({
    code: licensing ? 'E_AIRFOIL_LICENSE' : 'E_SCHEMA',
    message: `翼型 ${airfoilId} 不可用：${problems.join('；')}`,
    refs: { airfoilId }
  });
}
