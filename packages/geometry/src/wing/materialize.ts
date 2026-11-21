/**
 * 模板参数 → 截面数组（`materializeSections`）
 * ---------------------------------------------------------------------------
 * 依据 07 §3.4 / §5.2 硬约束 1：**模板→截面必须是确定性纯函数**
 * （相同模板参数必得相同截面数组），否则重做（redo）无法复现几何。
 *
 * 几何口径（与 01 §5.6.4 权威符号表一致）：
 * - 弦长线性插值：`c(s) = rootChord + (tipChord − rootChord)·s/span`；
 * - 后掠：**参考线**（`sweepLocation`，默认 0.25 = 1/4 弦）沿展向以 `tan(sweepDeg)` 后退：
 *   `x_le(s) = f·(c(s) − c0) − s·tanΛ`，`f = sweepLocation`、`Λ = sweepDeg`（向后为正）；
 * - 上反：逐段增量，`z_i = z_{i−1} + Δs·tan(dihedralDeg)`（`stationSpan` 视为展向站坐标）；
 * - 扭转：根部 0 → 梢部 `twistDeg` 线性分布，`twist_i = twistDeg·s_i/span`；
 * - `sid` 由站位序号确定性生成（`wsec_m0`、`wsec_m1`…），保证同一模板两次物化结果逐字节一致。
 *
 * 物化结果**不写文档**时只为计算用（01 D16：template 模式下 `sections` 不落盘）。
 */

import { WingError } from './errors';
import type { Vec3, WingSection, WingTemplateParams } from './types';
import { DEG_TO_RAD } from './angles';

/** 截面数范围（01 I11 + 07 §5.3：2 ≤ N ≤ 12）。 */
export const MIN_WING_SECTIONS = 2;
export const MAX_WING_SECTIONS = 12;

/** 默认后掠参考位置：1/4 弦线（01 §5.6.4）。 */
export const DEFAULT_SWEEP_LOCATION = 0.25;

/** 默认翼型厚度缩放。 */
export const DEFAULT_THICKNESS_SCALE = 1;

export interface MaterializeOptions {
  /** 截面数，默认 2；范围 2–12。 */
  sectionCount?: number
  /** 站位分布：`linear`（等间距，默认）或 `cosine`（两端更密，椭圆翼近似用）。 */
  distribution?: 'linear' | 'cosine'
  /** `sid` 前缀，默认 `wsec_m`（m = materialized）。 */
  sidPrefix?: string
}

/** 模板的有效后掠参考位置（0–1，缺省 0.25）。 */
export function sweepLocationOf(template: Pick<WingTemplateParams, 'sweepLocation'>): number {
  const raw = template.sweepLocation;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SWEEP_LOCATION;
  return Math.min(1, Math.max(0, raw));
}

/** 模板的有效梢弦（`tipChord` 优先，其次 `taper × rootChord`）。 */
export function tipChordOf(template: Pick<WingTemplateParams, 'tipChord' | 'taper' | 'rootChord'>): number {
  if (Number.isFinite(template.tipChord) && template.tipChord > 0) return template.tipChord;
  if (typeof template.taper === 'number' && Number.isFinite(template.taper)) {
    return template.rootChord * Math.min(1, Math.max(0.01, template.taper));
  }
  return template.rootChord;
}

/** 站位分布（0..1 归一化后乘 `span`）。 */
export function stationFractions(count: number, distribution: 'linear' | 'cosine' = 'linear'): number[] {
  const n = Math.max(2, Math.floor(count));
  const out: number[] = [];
  for (let index = 0; index < n; index += 1) {
    const t = index / (n - 1);
    out.push(distribution === 'cosine' ? 0.5 * (1 - Math.cos(Math.PI * t)) : t);
  }
  out[0] = 0;
  out[n - 1] = 1;
  return out;
}

/** 某站位的弦长（mm，线性梯形）。 */
export function chordAtStation(template: WingTemplateParams, stationSpan: number): number {
  const span = Math.max(1e-6, template.span);
  const root = template.rootChord;
  const tip = tipChordOf(template);
  const t = Math.min(1, Math.max(0, stationSpan / span));
  return root + (tip - root) * t;
}

/**
 * 某站位的前缘偏移（翼面局部系）。
 * 后掠参考线为 `sweepLocation` 指定的弦向位置线；向后为正。
 */
export function leadingEdgeOffsetAt(template: WingTemplateParams, stationSpan: number): Vec3 {
  const span = Math.max(1e-6, template.span);
  const f = sweepLocationOf(template);
  const root = template.rootChord;
  const chord = chordAtStation(template, stationSpan);
  const sweepRad = (template.sweepDeg ?? 0) * DEG_TO_RAD;
  const x = f * (chord - root) - stationSpan * Math.tan(sweepRad);
  return [x, 0, 0];
}

/** 累计垂向偏移（逐段上反）：返回每个站位的 `z`。 */
export function dihedralElevations(template: WingTemplateParams, stations: readonly number[]): number[] {
  const phi = (template.dihedralDeg ?? 0) * DEG_TO_RAD;
  const tanPhi = Math.tan(phi);
  const out: number[] = [];
  let z = 0;
  for (let index = 0; index < stations.length; index += 1) {
    if (index > 0) z += (stations[index] - stations[index - 1]) * tanPhi;
    out.push(z);
  }
  return out;
}

/**
 * 模板 → 截面数组（**确定性纯函数**，07 §5.2 硬约束 1）。
 * 相同输入必得逐字节相同的输出（无随机、无时间）。
 */
export function materializeSections(
  template: WingTemplateParams,
  options: MaterializeOptions = {},
): WingSection[] {
  const span = Number(template.span);
  if (!(span > 0)) {
    throw new WingError('E_INVALID_PARAM', `翼面 span 必须为正（收到 ${template.span}）`, { param: 'span' });
  }
  if (!(template.rootChord > 0)) {
    throw new WingError('E_INVALID_PARAM', `翼面 rootChord 必须为正（收到 ${template.rootChord}）`, {
      param: 'rootChord',
    });
  }
  const count = options.sectionCount ?? 2;
  if (!(count >= MIN_WING_SECTIONS && count <= MAX_WING_SECTIONS)) {
    throw new WingError(
      'E_INVALID_PARAM',
      `截面数必须在 ${MIN_WING_SECTIONS}–${MAX_WING_SECTIONS} 之间（收到 ${count}）`,
      { param: 'sections' },
    );
  }
  const prefix = options.sidPrefix ?? 'wsec_m';
  const fractions = stationFractions(count, options.distribution ?? 'linear');
  const stations = fractions.map((fraction) => span * fraction);
  const elevations = dihedralElevations(template, stations);
  const airfoilId = template.airfoilId;

  return stations.map((stationSpan, index) => {
    const chord = chordAtStation(template, stationSpan);
    const le = leadingEdgeOffsetAt(template, stationSpan);
    const section: WingSection = {
      sid: `${prefix}${index}`,
      stationSpan,
      chord,
      leOffset: [le[0], 0, elevations[index]],
      twistDeg: ((template.twistDeg ?? 0) * stationSpan) / span,
      dihedralDeg: template.dihedralDeg ?? 0,
      airfoilId,
      thicknessScale: DEFAULT_THICKNESS_SCALE,
    };
    return section;
  });
}

/** 模板的派生量（不落盘，仅供面板显示与导出映射，07 §3.4）。 */
export interface WingTemplateDerived {
  taperRatio: number
  /** 1/4 弦线后掠角（度，向后为正，由 `leOffset` 反算）。 */
  sweepAtQuarterChordDeg: number
  tipTwistDeg: number
  dihedralCumulativeDeg: number
}

/** 某站位 1/4 弦点的弦向坐标（翼面局部系，mm）。 */
export function quarterChordXAt(template: WingTemplateParams, stationSpan: number): number {
  const chord = chordAtStation(template, stationSpan);
  return leadingEdgeOffsetAt(template, stationSpan)[0] - 0.25 * chord;
}

/** 计算模板派生量（`taper` 是派生量、不落盘）。 */
export function templateDerived(template: WingTemplateParams): WingTemplateDerived {
  const tip = tipChordOf(template);
  const span = Math.max(1e-6, template.span);
  const rootQcX = quarterChordXAt(template, 0);
  const tipQcX = quarterChordXAt(template, template.span);
  // 向后为正：根部 1/4 弦点比梢部更靠前（x 更大）时为正后掠
  const sweepDeg = radToDegLocal(Math.atan2(rootQcX - tipQcX, span));
  return {
    taperRatio: template.rootChord > 0 ? tip / template.rootChord : 0,
    sweepAtQuarterChordDeg: Math.abs(sweepDeg) < 1e-12 ? 0 : sweepDeg,
    tipTwistDeg: template.twistDeg ?? 0,
    dihedralCumulativeDeg: template.dihedralDeg ?? 0,  };
}

function radToDegLocal(rad: number): number {
  const deg = (rad * 180) / Math.PI;
  return Object.is(deg, -0) ? 0 : deg;
}
