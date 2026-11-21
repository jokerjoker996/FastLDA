/**
 * NACA 4 位数字翼型生成器（闭式公式，公开教科书内容，可自行实现）
 * ---------------------------------------------------------------------------
 * 依据：07-固定翼与复合布局 §2.3（首版只实现 NACA 4 位 + 文件翼型；CST 仅保留字段）
 * 与 §6.3（NACA4 默认生成 101 点/面）。
 *
 * 公式（NACA 4-digit，含弯度中弧线）：
 *   半厚度 yt(x) = 5t(0.2969√x − 0.1260x − 0.3516x² + 0.2843x³ − 0.1036x⁴)
 *   中弧线    yc(x) = m/p²·(2px − x²)                     (x < p)
 *                    m/(1−p)²·((1−2p) + 2px − x²)          (x ≥ p)
 *   表面      upper = (x, yc + yt)
 *             lower = (x, yc − yt)     ← 弦向位置取站位本身，保证每面 x 单调递增
 *
 * 末项系数取 **−0.1036**（后缘闭合变体），使 yt(1) = 0，即 TE 间隙为 0：
 * 若取 −0.1015（开口后缘），0012 的上下后缘会各差 0.00126 弦长，与本项目
 * "首版只接受单段闭合翼型"（07 §2.2）冲突。
 *
 * 本文件不含任何气动含义：只生成坐标与几何量（07 §1.4）。
 */

import { AirfoilError } from './errors';
import { computeAirfoilMetrics, cosineSpacingStations } from './normalize';
import type { AirfoilGeometry, AirfoilLicense, AirfoilPoint } from './types';

/** NACA 4 位翼型的默认每面点数（07 §6.3）。 */
export const NACA4_DEFAULT_POINT_COUNT = 101;

/** NACA 4 位是公开公式，许可字段按 01 I12 必须显式给出。 */
export const NACA4_LICENSE: AirfoilLicense = {
  name: 'public-formula',
  attribution: 'NACA 4-digit closed form (public textbook formula)',
};

export interface Naca4Parameters {
  /** 规范化后的 4 位字符串，如 '2412' */
  code: string;
  /** 最大弯度 m（0–0.09），第一位数字 /100 */
  m: number;
  /** 最大弯度位置 p（0.1–0.9），第二位数字 /10；m = 0 时 p 记为 0 */
  p: number;
  /** 最大相对厚度 t（0.01–0.40），后两位 /100 */
  t: number;
}

/** 解析 4 位数字翼型代号。非法输入抛 `AirfoilError`。 */
export function parseNaca4Code(code: string): Naca4Parameters {
  const raw = String(code ?? '').trim();
  const digits = raw.replace(/^naca[\s_-]*/i, '').replace(/[^0-9]/g, '');
  if (digits.length !== 4) {
    throw new AirfoilError(
      'E_AIRFOIL_FORMAT',
      `NACA 4 位代号必须是 4 个数字（收到 ${JSON.stringify(raw)}）；5 位/6 系翼型首版不支持（07 §1.3）`,
    );
  }
  const m = Number(digits[0]) / 100;
  const pRaw = Number(digits[1]) / 10;
  const t = Number(digits.slice(2)) / 100;
  if (!(t > 0)) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', `NACA ${digits} 的相对厚度为 0，无法生成翼型`);
  }
  if (t > 0.4) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', `NACA ${digits} 的相对厚度 ${t} 超出 0.40 上限`);
  }
  if (m > 0 && !(pRaw > 0 && pRaw < 1)) {
    throw new AirfoilError(
      'E_AIRFOIL_FORMAT',
      `NACA ${digits} 有弯度但最大弯度位置 ${pRaw} 不在 (0,1) 内`,
    );
  }
  return { code: digits, m, p: m > 0 ? pRaw : 0, t };
}

/** 非抛出式解析，供 UI 边输边校验。 */
export function tryParseNaca4Code(
  code: string,
): { ok: true; params: Naca4Parameters } | { ok: false; error: { code: 'E_AIRFOIL_FORMAT'; message: string } } {
  try {
    return { ok: true, params: parseNaca4Code(code) };
  } catch (error) {
    const err = error as AirfoilError;
    return {
      ok: false,
      error: { code: 'E_AIRFOIL_FORMAT', message: err.message ?? '无法解析 NACA 代号' },
    };
  }
}

/** 半厚度（弦长为 1）。 */
export function naca4HalfThickness(x: number, t: number): number {
  const xx = Math.min(1, Math.max(0, x));
  const value =
    0.2969 * Math.sqrt(xx) -
    0.126 * xx -
    0.3516 * xx * xx +
    0.2843 * xx * xx * xx -
    0.1036 * xx * xx * xx * xx;
  return 5 * t * value;
}

/** 中弧线高度与斜率（弦长为 1）。 */
export function naca4CamberLine(x: number, m: number, p: number): { yc: number; slope: number } {
  if (m <= 0 || p <= 0 || p >= 1) return { yc: 0, slope: 0 };
  const xx = Math.min(1, Math.max(0, x));
  if (xx < p) {
    return {
      yc: (m / (p * p)) * (2 * p * xx - xx * xx),
      slope: (2 * m) / (p * p) * (p - xx),
    };
  }
  const oneMinusP = 1 - p;
  return {
    yc: (m / (oneMinusP * oneMinusP)) * (1 - 2 * p + 2 * p * xx - xx * xx),
    slope: (2 * m) / (oneMinusP * oneMinusP) * (p - xx),
  };
}

/**
 * 生成上下表面点（前缘→后缘，x 递增，余弦分布站位）。
 *
 * **x 取弦向站位本身**，厚度与弯度只改 y：`upper = (x, yc + yt)`、`lower = (x, yc − yt)`。
 * 这是 NACA 4 位坐标表的教科书口径，也满足 07 §2.2 的规范形态要求
 * （`upper`/`lower` 各自前缘→后缘、**x 递增**）。
 *
 * 不用"沿中弧线法向偏移"的 `(x − yt·sinθ, yc + yt·cosθ)` 写法：对**有弯度**翼型，
 * 该写法在前缘附近会让 x 变成负值（NACA 2412 的第二个站位 x ≈ −3e-5），从而破坏
 * "前缘 = x 最小的唯一一点"这一被解析器与放样共同依赖的约定，实际后果是
 * ① 自校验报"上表面 x 非单调"；② Selig `.dat` 往返后每面点数 101 → 100（前缘点被划进下表面）。
 * 两种写法的几何差异 < 0.03% 弦长（仅在 x→0 的极小区域内），概念布局阶段可忽略。
 */
export function naca4SurfacePoints(
  params: Naca4Parameters,
  pointCount = NACA4_DEFAULT_POINT_COUNT,
): { upper: AirfoilPoint[]; lower: AirfoilPoint[] } {
  const stations = cosineSpacingStations(Math.max(5, pointCount));
  const upper: AirfoilPoint[] = [];
  const lower: AirfoilPoint[] = [];
  const symmetric = params.m <= 0;

  for (const x of stations) {
    const yt = naca4HalfThickness(x, params.t);
    const yc = symmetric ? 0 : naca4CamberLine(x, params.m, params.p).yc;
    upper.push([x, yc + yt]);
    lower.push([x, yc - yt]);
  }

  // 首末点强制对齐到精确的 (0,·) 与 (1,·)，避免浮点余弦站位留下 2e-17 级噪声
  upper[0] = [0, upper[0][1]];
  lower[0] = [0, lower[0][1]];
  upper[upper.length - 1] = [1, upper[upper.length - 1][1]];
  lower[lower.length - 1] = [1, lower[lower.length - 1][1]];

  return { upper, lower };
}

export interface GenerateNaca4Options {
  pointCount?: number;
  name?: string;
}

/** 生成完整规范翼型几何（含几何量）。 */
export function generateNaca4(
  input: string | Naca4Parameters,
  options: GenerateNaca4Options = {},
): AirfoilGeometry {
  const params = typeof input === 'string' ? parseNaca4Code(input) : input;
  const { upper, lower } = naca4SurfacePoints(params, options.pointCount ?? NACA4_DEFAULT_POINT_COUNT);
  const name = options.name ?? `NACA ${params.code}`;
  return {
    name,
    upper,
    lower,
    metrics: computeAirfoilMetrics(upper, lower),
  };
}
