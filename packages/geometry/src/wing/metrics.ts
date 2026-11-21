/**
 * 翼面几何量（**只有几何量，没有气动结论**）
 * ---------------------------------------------------------------------------
 * 依据 07 §1.4 / AC-09：所有派生量都在 `metrics.geometric` 命名空间下，
 * 字段名统一带 `Geometric` 后缀，并附 `note` / `disclaimer`；
 * 界面与导出只出现"几何量"，不出现"效率/最优/升阻比/失速/可飞"等词。
 *
 * 面积与平均弦的定义（与被测几何一致，不再二次解释）：
 * - 平面面积（单侧）：`Σ (c_i + c_{i+1})/2 · Δs_i`（梯形积分，投影展向）；
 * - 几何 MAC：`∫c²dy / ∫c dy`（分段线性弦长，梯形公式精确）；
 * - MAC 站位：`∫y·c dy / ∫c dy`；
 * - 展弦比：`b² / S`，`b` 与 `S` 都按 `mirrored`（是否由 `mirror` 关系生成）取单/双侧。
 */

import { RAD_TO_DEG } from './angles';
import { resolveWingSections } from './sections';
import type { BBox, Vec3, WingMode, WingParams } from './types';

/** 几何量免责声明（07 §1.4 导出层要求）。 */
export const WING_GEOMETRY_DISCLAIMER =
  '几何量：仅用于概念布局与几何沟通，不用于气动、强度、适航或制造校核。';

/** 翼面几何量。字段全部带 `Geometric` 后缀，单位为 mm / deg / mm² / 无量纲。 */
export interface WingGeometryMetrics {
  mode: WingMode
  sectionCount: number
  /** 单侧展长（镜像前）。 */
  halfSpanGeometric: number
  /** 总展长（mirrored 时 = 2×单侧）。 */
  spanGeometric: number
  /** 投影展长（与 stationSpan 口径一致）。 */
  projectedSpanGeometric: number
  /** 展开展长（沿上反的实际弧长）。 */
  developedSpanGeometric: number
  /** 单侧平面面积。 */
  halfPlanformAreaGeometric: number
  /** 总面积（mirrored 时 = 2×单侧）。 */
  planformAreaGeometric: number
  /** 几何展弦比 `b²/S`。 */
  aspectRatioGeometric: number
  /** 几何平均弦 `S/b`。 */
  meanChordGeometric: number
  /** 几何平均气动弦（面积二阶矩），**不是**气动结论。 */
  macGeometric: number
  /** MAC 所在展向站位。 */
  macStationGeometric: number
  rootChordGeometric: number
  tipChordGeometric: number
  taperRatioGeometric: number
  /** 1/4 弦线后掠角（度，向后为正）。 */
  sweepQuarterChordDeg: number
  /** 累计上反角（度，由根到梢）。 */
  dihedralCumulativeDeg: number
  tipTwistDeg: number
  incidenceDeg: number
  /** 前缘线（mm，翼面局部系）。 */
  leadingEdgeLineMm: Vec3[]
  /** 1/4 弦线（mm）。 */
  quarterChordLineMm: Vec3[]
  /** 后缘线（mm）。 */
  trailingEdgeLineMm: Vec3[]
  bbox: BBox
  note: string
  disclaimer: string
}

export interface WingMetricsOptions {
  /** 是否由 `mirror` 关系生成（影响 span/面积统计；不复制几何）。 */
  mirrored?: boolean
  /** 模板模式物化截面数。 */
  sectionCount?: number
  /** 模板模式站位分布。 */
  distribution?: 'linear' | 'cosine'
}

/** 单侧平面面积（梯形积分）。 */
export function wingPlanformAreaHalf(
  params: WingParams,
  options: Omit<WingMetricsOptions, 'mirrored'> = {},
): number {
  const sections = resolveWingSections(params, options);
  let area = 0;
  for (let index = 1; index < sections.length; index += 1) {
    const a = sections[index - 1];
    const b = sections[index];
    area += ((a.chord + b.chord) / 2) * (b.stationSpan - a.stationSpan);
  }
  return area;
}

/** 几何 MAC 与其站位（单侧）。 */
export function wingMeanAerodynamicChord(
  params: WingParams,
  options: Omit<WingMetricsOptions, 'mirrored'> = {},
): { macMm: number; stationMm: number } {
  const sections = resolveWingSections(params, options);
  let area = 0;
  let secondMoment = 0;
  let firstMoment = 0;
  for (let index = 1; index < sections.length; index += 1) {
    const a = sections[index - 1];
    const b = sections[index];
    const delta = b.stationSpan - a.stationSpan;
    const c1 = a.chord;
    const c2 = b.chord;
    const y1 = a.stationSpan;
    const y2 = b.stationSpan;
    area += ((c1 + c2) / 2) * delta;
    secondMoment += (delta / 3) * (c1 * c1 + c1 * c2 + c2 * c2);
    firstMoment += (delta / 6) * (c1 * (2 * y1 + y2) + c2 * (y1 + 2 * y2));
  }
  if (!(area > 1e-9)) return { macMm: 0, stationMm: 0 };
  return { macMm: secondMoment / area, stationMm: firstMoment / area };
}

/**
 * 计算翼面几何量（纯函数）。
 * 注意：`spanGeometric`/`planformAreaGeometric` 会按 `mirrored` 加倍，
 * 因此统计"整机翼面"时不要重复累加镜像副本（07 AC-06）。
 */
export function computeWingMetrics(params: WingParams, options: WingMetricsOptions = {}): WingGeometryMetrics {
  const sections = resolveWingSections(params, options);
  const mirrored = options.mirrored ?? params.symmetric ?? false;
  const halfSpan = sections.length > 0 ? sections[sections.length - 1].stationSpan : 0;
  const rootChord = sections.length > 0 ? sections[0].chord : 0;
  const tipChord = sections.length > 0 ? sections[sections.length - 1].chord : 0;

  const halfArea = wingPlanformAreaHalf(params, options);
  const mac = wingMeanAerodynamicChord(params, options);
  const spanGeometric = mirrored ? halfSpan * 2 : halfSpan;
  const planformArea = mirrored ? halfArea * 2 : halfArea;

  let developed = 0;
  for (let index = 1; index < sections.length; index += 1) {
    const a = sections[index - 1];
    const b = sections[index];
    const dy = b.stationSpan - a.stationSpan;
    const dz = b.leadingEdge[2] - a.leadingEdge[2];
    developed += Math.hypot(dy, dz);
  }

  const rootQuarter = sections.length > 0 ? sections[0].quarterChord : ([0, 0, 0] as Vec3);
  const tipQuarter = sections.length > 0 ? sections[sections.length - 1].quarterChord : ([0, 0, 0] as Vec3);
  const rootLe = sections.length > 0 ? sections[0].leadingEdge : ([0, 0, 0] as Vec3);
  const tipLe = sections.length > 0 ? sections[sections.length - 1].leadingEdge : ([0, 0, 0] as Vec3);
  const sweepDeg = halfSpan > 1e-9 ? Math.atan2(rootQuarter[0] - tipQuarter[0], halfSpan) * RAD_TO_DEG : 0;
  const dihedralDeg = halfSpan > 1e-9 ? Math.atan2(tipLe[2] - rootLe[2], halfSpan) * RAD_TO_DEG : 0;

  // 包围盒（只取前缘/后缘/上下表面极值即可，够用于"适应视图"与导出快照）
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const section of sections) {
    for (const point of [section.leadingEdge, section.trailingEdge]) {
      minX = Math.min(minX, point[0]);
      maxX = Math.max(maxX, point[0]);
      minY = Math.min(minY, point[1]);
      maxY = Math.max(maxY, point[1]);
      minZ = Math.min(minZ, point[2]);
      maxZ = Math.max(maxZ, point[2]);
    }
  }
  const bbox: BBox =
    sections.length === 0
      ? { min: [0, 0, 0], max: [0, 0, 0] }
      : { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };

  return {
    mode: params.wingMode,
    sectionCount: sections.length,
    halfSpanGeometric: halfSpan,
    spanGeometric,
    projectedSpanGeometric: spanGeometric,
    developedSpanGeometric: developed,
    halfPlanformAreaGeometric: halfArea,
    planformAreaGeometric: planformArea,
    aspectRatioGeometric: planformArea > 1e-9 ? (spanGeometric * spanGeometric) / planformArea : 0,
    meanChordGeometric: spanGeometric > 1e-9 ? planformArea / spanGeometric : 0,
    macGeometric: mac.macMm,
    macStationGeometric: mac.stationMm,
    rootChordGeometric: rootChord,
    tipChordGeometric: tipChord,
    taperRatioGeometric: rootChord > 1e-9 ? tipChord / rootChord : 0,
    sweepQuarterChordDeg: sweepDeg,
    dihedralCumulativeDeg: dihedralDeg,
    tipTwistDeg: sections.length > 0 ? sections[sections.length - 1].twistDeg : 0,
    incidenceDeg: params.incidenceDeg ?? 0,
    leadingEdgeLineMm: sections.map((section) => section.leadingEdge),
    quarterChordLineMm: sections.map((section) => section.quarterChord),
    trailingEdgeLineMm: sections.map((section) => section.trailingEdge),
    bbox,
    note: '几何量（面积/展弦比/平均弦/MAC）只描述形状，不代表任何气动性能。',
    disclaimer: WING_GEOMETRY_DISCLAIMER,
  };
}

/** 多片翼面的累计几何量（盒式翼/双翼/三翼面用；镜像不重复计数）。 */
export interface WingSetMetrics {
  wingCount: number
  totalPlanformAreaGeometric: number
  /** 最大总展长（按各翼面自身 mirrored 语义）。 */
  maxSpanGeometric: number
  /** 总 MAC 面积加权平均。 */
  weightedMacGeometric: number
  disclaimer: string
}

/** 汇总多片翼面（`mirrored` 由各翼面自己的 `symmetric`/选项决定）。 */
export function combineWingMetrics(
  items: readonly { params: WingParams; options?: WingMetricsOptions }[],
): WingSetMetrics {
  let totalArea = 0;
  let maxSpan = 0;
  let macWeighted = 0;
  for (const item of items) {
    const metrics = computeWingMetrics(item.params, item.options);
    totalArea += metrics.planformAreaGeometric;
    maxSpan = Math.max(maxSpan, metrics.spanGeometric);
    macWeighted += metrics.macGeometric * metrics.planformAreaGeometric;
  }
  return {
    wingCount: items.length,
    totalPlanformAreaGeometric: totalArea,
    maxSpanGeometric: maxSpan,
    weightedMacGeometric: totalArea > 1e-9 ? macWeighted / totalArea : 0,
    disclaimer: WING_GEOMETRY_DISCLAIMER,
  };
}
