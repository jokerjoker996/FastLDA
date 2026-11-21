/**
 * 截面解析与截面操作
 * ---------------------------------------------------------------------------
 * 两件事：
 * 1. `resolveWingSections(params)`：把**模板模式或截面模式**统一解析成
 *    `ResolvedWingSection[]`（前缘点、后缘点、1/4 弦点、扭转、上反全部算出）。
 *    放样（geometry）、几何量（metrics）、校验（validate）**共用**这一份解析，
 *    避免三处各自解释 `leOffset`/`zOffset`/`dihedralDeg` 而出现口径分歧。
 * 2. 截面增删改（对应 01 命令 17/18/19 `wing.add_section` / `update_section` /
 *    `remove_section`）：**用 `sid` 寻址、不用下标**；结果必须是新对象（可撤销）。
 *
 * 不变量（01 I10 / I11 / I13）：
 * - `stationSpan` 严格递增，且非首截面 `stationSpan > 0`；
 * - 截面数 2–12；
 * - 模板模式只有模板标量、截面模式只有 `sections`（互斥）。
 */

import { WingError } from './errors';
import { materializeSections, MAX_WING_SECTIONS, MIN_WING_SECTIONS } from './materialize';
import type {
  ResolvedWingSection,
  Vec3,
  WingParams,
  WingSection,
  WingSectionsParams,
  WingTemplateParams,
} from './types';
import { RAD_TO_DEG } from './angles';

/** 是否模板模式。 */
export function isTemplateParams(params: WingParams): params is WingTemplateParams {
  return params.wingMode === 'template';
}

/** 是否截面模式。 */
export function isSectionsParams(params: WingParams): params is WingSectionsParams {
  return params.wingMode === 'sections';
}

/** 校验模式互斥（01 I13）：模板模式不得带 `sections`，截面模式不得带模板标量。 */
export function assertModeExclusive(params: WingParams): void {
  if (isTemplateParams(params)) {
    if ((params as unknown as { sections?: unknown }).sections !== undefined) {
      throw new WingError(
        'E_WING_MODE',
        '模板模式（wingMode:"template"）不得同时带 sections；请先 wing.set_mode 转为截面编辑（01 D16/I13）',
      );
    }
    return;
  }
  const forbidden = ['span', 'rootChord', 'tipChord', 'taper', 'sweepDeg', 'dihedralDeg', 'twistDeg'];
  const present = forbidden.filter((key) => (params as unknown as Record<string, unknown>)[key] !== undefined);
  if (present.length > 0) {
    throw new WingError(
      'E_WING_MODE',
      `截面模式（wingMode:"sections"）不得带模板标量（发现 ${present.join(', ')}）；请先 wing.set_mode（01 D16/I13）`,
    );
  }
}

/** 校验截面数组的站位单调性（不变量 I10）与数量（I11）。 */
export function assertSectionGeometry(sections: readonly WingSection[]): void {
  if (sections.length < MIN_WING_SECTIONS) {
    throw new WingError(
      'E_INVALID_PARAM',
      `翼面至少需要 ${MIN_WING_SECTIONS} 个截面（当前 ${sections.length}）`,
      { param: 'sections' },
    );
  }
  if (sections.length > MAX_WING_SECTIONS) {
    throw new WingError(
      'E_INVALID_PARAM',
      `翼面最多 ${MAX_WING_SECTIONS} 个截面（当前 ${sections.length}）`,
      { param: 'sections' },
    );
  }
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index];
    if (!Number.isFinite(section.stationSpan)) {
      throw new WingError('E_INVALID_PARAM', `截面 ${section.sid} 的站位不是有限数`, {
        sid: section.sid,
        param: 'stationSpan',
      });
    }
    if (index > 0 && !(section.stationSpan > sections[index - 1].stationSpan)) {
      throw new WingError(
        'E_SECTION_ORDER',
        `截面站位必须严格递增：${section.sid} 的 ${section.stationSpan} 不大于前一个截面的 ${sections[index - 1].stationSpan}`,
        { sid: section.sid, param: 'stationSpan' },
      );
    }
    if (!(section.chord > 0)) {
      throw new WingError('E_INVALID_PARAM', `截面 ${section.sid} 的弦长必须为正`, {
        sid: section.sid,
        param: 'chord',
      });
    }
  }
}

/** 截面显式垂向偏移（`zOffset` 优先于 `leOffset[2]`）。 */
function explicitZ(section: WingSection): number | undefined {
  if (typeof section.zOffset === 'number' && Number.isFinite(section.zOffset)) return section.zOffset;
  const leZ = section.leOffset?.[2];
  if (typeof leZ === 'number' && Number.isFinite(leZ) && Math.abs(leZ) > 1e-9) return leZ;
  return undefined;
}

export interface ResolveOptions {
  /** 模板模式的截面数（默认 2；椭圆翼等预设给 5–7）。 */
  sectionCount?: number
  /** 模板模式的站位分布。 */
  distribution?: 'linear' | 'cosine'
}

/**
 * 把 `params`（任一模式）解析成带派生量的截面列表。
 * **不抛异常**（严格校验走 `wing/validate.ts`）：站位乱序时先按站位稳定排序，
 * 让视口仍能给出可看的几何，错误由校验器报告。
 */
export function resolveWingSections(params: WingParams, options: ResolveOptions = {}): ResolvedWingSection[] {
  const rawSections: WingSection[] = isTemplateParams(params)
    ? materializeSections(params, { sectionCount: options.sectionCount, distribution: options.distribution })
    : [...params.sections];

  // 稳定排序（相同站位保持原顺序），保证几何永远可生成
  const ordered = rawSections
    .map((section, index) => ({ section, index }))
    .sort((a, b) => (a.section.stationSpan === b.section.stationSpan
      ? a.index - b.index
      : a.section.stationSpan - b.section.stationSpan))
    .map((entry) => entry.section);

  const defaultAirfoil = params.airfoilId ?? '';
  const resolved: ResolvedWingSection[] = [];
  let previousZ = 0;
  let previousStation = 0;

  for (let index = 0; index < ordered.length; index += 1) {
    const section = ordered[index];
    const station = section.stationSpan;
    const chord = Math.max(1e-6, section.chord);
    const zExplicit = explicitZ(section);
    const deltaStation = index === 0 ? 0 : station - previousStation;

    let z: number;
    let dihedralDeg: number;
    if (index === 0) {
      z = zExplicit ?? 0;
      dihedralDeg = typeof section.dihedralDeg === 'number' ? section.dihedralDeg : 0;
    } else if (typeof zExplicit === 'number') {
      z = zExplicit;
      dihedralDeg =
        typeof section.dihedralDeg === 'number'
          ? section.dihedralDeg
          : deltaStation > 1e-9
            ? Math.atan2(z - previousZ, deltaStation) * RAD_TO_DEG
            : 0;
    } else {
      dihedralDeg = typeof section.dihedralDeg === 'number' ? section.dihedralDeg : 0;
      z = previousZ + deltaStation * Math.tan((dihedralDeg * Math.PI) / 180);
    }

    const leX = section.leOffset?.[0] ?? 0;
    const leY = station + (section.leOffset?.[1] ?? 0);
    const leadingEdge: Vec3 = [leX, leY, z];
    const trailingEdge: Vec3 = [leX - chord, leY, z];
    const quarterChord: Vec3 = [leX - 0.25 * chord, leY, z];

    resolved.push({
      sid: section.sid,
      index,
      stationSpan: station,
      chord,
      leadingEdge,
      trailingEdge,
      quarterChord,
      twistDeg: section.twistDeg ?? 0,
      dihedralDeg,
      airfoilId: section.airfoilId ?? defaultAirfoil,
      thicknessScale:
        typeof section.thicknessScale === 'number' && section.thicknessScale > 0
          ? section.thicknessScale
          : 1,
    });

    previousZ = z;
    previousStation = station;
  }

  return resolved;
}

/** 生成下一个稳定 `sid`（`wsec_*`，不复用已存在的编号）。 */
export function nextSectionSid(sections: readonly WingSection[], prefix = 'wsec_s'): string {
  let maxIndex = -1;
  for (const section of sections) {
    const match = /(\d+)$/.exec(section.sid);
    if (match) maxIndex = Math.max(maxIndex, Number(match[1]));
  }
  let candidate = `${prefix}${maxIndex + 1}`;
  const used = new Set(sections.map((section) => section.sid));
  let counter = maxIndex + 1;
  while (used.has(candidate)) {
    counter += 1;
    candidate = `${prefix}${counter}`;
  }
  return candidate;
}

/** 把模板模式转为截面模式（`wing.set_mode` 的 template→sections 一步）。 */
export function toSectionsMode(
  params: WingParams,
  options: ResolveOptions & { sections?: WingSection[] } = {},
): WingSectionsParams {
  if (isSectionsParams(params)) return params;
  const sections = options.sections ?? materializeSections(params, options);
  assertSectionGeometry(sections);
  return {
    wingMode: 'sections',
    airfoilId: params.airfoilId,
    incidenceDeg: params.incidenceDeg,
    symmetric: params.symmetric,
    sections,
  };
}

/**
 * 截面模式 → 模板模式（近似反算）。用于 `wing.set_mode` 的 sections→template 一步：
 * 必须带 `confirmDiscardEdits:true`（01 D16 / `E_WING_MODE_CONFIRM`），否则拒绝。
 */
export function toTemplateMode(
  params: WingParams,
  options: { confirmDiscardEdits?: boolean } = {},
): WingTemplateParams {
  if (isTemplateParams(params)) return params;
  if (!options.confirmDiscardEdits) {
    throw new WingError(
      'E_WING_MODE_CONFIRM',
      '退回模板模式会丢弃手改截面；请确认（confirmDiscardEdits:true）',
    );
  }
  const sections = [...params.sections].sort((a, b) => a.stationSpan - b.stationSpan);
  assertSectionGeometry(sections);
  const first = sections[0];
  const last = sections[sections.length - 1];
  const span = last.stationSpan - first.stationSpan;
  const rootChord = first.chord;
  const tipChord = last.chord;
  const rootQcX = (first.leOffset?.[0] ?? 0) - 0.25 * rootChord;
  const tipQcX = (last.leOffset?.[0] ?? 0) - 0.25 * tipChord;
  const sweepDeg = (Math.atan2(rootQcX - tipQcX, Math.max(1e-6, span)) * 180) / Math.PI;

  // 逐段上反取平均作为模板初值（模板是"均匀上反"的初值来源，07 §3.4）
  const segmentAngles: number[] = [];
  for (let index = 1; index < sections.length; index += 1) {
    const a = sections[index - 1];
    const b = sections[index];
    const dy = Math.max(1e-9, b.stationSpan - a.stationSpan);
    const az = a.zOffset ?? a.leOffset?.[2] ?? 0;
    const bz = b.zOffset ?? b.leOffset?.[2] ?? 0;
    segmentAngles.push((Math.atan2(bz - az, dy) * 180) / Math.PI);
  }
  const dihedralDeg =
    segmentAngles.length > 0
      ? segmentAngles.reduce((sum, value) => sum + value, 0) / segmentAngles.length
      : 0;

  return {
    wingMode: 'template',
    span: Math.max(1e-6, span),
    rootChord,
    tipChord,
    sweepDeg: Math.abs(sweepDeg) < 1e-12 ? 0 : sweepDeg,
    dihedralDeg: Math.abs(dihedralDeg) < 1e-12 ? 0 : dihedralDeg,
    twistDeg: last.twistDeg,
    incidenceDeg: params.incidenceDeg,
    airfoilId: params.airfoilId,
    symmetric: params.symmetric,
    sweepLocation: 0.25,
  };
}

/** 插入截面（01 命令 17）。模板模式下需 `materialize:true`（默认），否则 `E_WING_MODE`。 */
export function insertSection(
  params: WingParams,
  section: Omit<WingSection, 'sid'> & { sid?: string },
  options: { materialize?: boolean } = {},
): WingSectionsParams {
  if (isTemplateParams(params) && options.materialize === false) {
    throw new WingError(
      'E_WING_MODE',
      '模板模式下新增截面必须在同一事务内物化（materialize:true，01 D16）',
    );
  }
  const base = isTemplateParams(params) ? toSectionsMode(params) : params;
  const sid = section.sid ?? nextSectionSid(base.sections);
  const next: WingSection = {
    sid,
    stationSpan: section.stationSpan,
    chord: section.chord,
    leOffset: [section.leOffset?.[0] ?? 0, section.leOffset?.[1] ?? 0, section.leOffset?.[2] ?? 0],
    zOffset: section.zOffset,
    twistDeg: section.twistDeg ?? 0,
    dihedralDeg: section.dihedralDeg,
    airfoilId: section.airfoilId,
    thicknessScale: section.thicknessScale,
  };
  const sections = [...base.sections, next].sort((a, b) => a.stationSpan - b.stationSpan);
  assertSectionGeometry(sections);
  return { ...base, sections };
}

/** 修改单个截面（01 命令 18）：用 `sid` 定位，改后仍须满足 I10。 */
export function updateSection(
  params: WingParams,
  sid: string,
  patch: Partial<Omit<WingSection, 'sid'>>,
): WingSectionsParams {
  if (isTemplateParams(params)) {
    throw new WingError(
      'E_WING_MODE',
      '模板模式下没有可寻址的截面；请先 wing.set_mode 转为截面编辑（01 D16）',
      { param: 'wingMode' },
    );
  }
  const index = params.sections.findIndex((section) => section.sid === sid);
  if (index < 0) {
    throw new WingError('E_INVALID_PARAM', `翼面不存在截面 ${sid}`, { sid });
  }
  const current = params.sections[index];
  const merged: WingSection = {
    ...current,
    ...patch,
    sid: current.sid,
    leOffset:
      patch.leOffset !== undefined
        ? ([patch.leOffset[0], patch.leOffset[1], patch.leOffset[2]] as Vec3)
        : current.leOffset,
  };
  const sections = params.sections.map((section, sectionIndex) =>
    sectionIndex === index ? merged : section,
  );
  assertSectionGeometry(sections);
  return { ...params, sections };
}

/** 删除截面（01 命令 19）：剩余截面必须 ≥ 2（I11）。 */
export function removeSection(params: WingParams, sid: string): WingSectionsParams {
  if (isTemplateParams(params)) {
    throw new WingError(
      'E_WING_MODE',
      '模板模式下没有可寻址的截面；请先 wing.set_mode 转为截面编辑（01 D16）',
      { param: 'wingMode' },
    );
  }
  const index = params.sections.findIndex((section) => section.sid === sid);
  if (index < 0) {
    throw new WingError('E_INVALID_PARAM', `翼面不存在截面 ${sid}`, { sid });
  }
  const sections = params.sections.filter((section) => section.sid !== sid);
  if (sections.length < MIN_WING_SECTIONS) {
    throw new WingError(
      'E_INVALID_PARAM',
      `删除后只剩 ${sections.length} 个截面，翼面至少需要 ${MIN_WING_SECTIONS} 个`,
      { sid, param: 'sections' },
    );
  }
  return { ...params, sections };
}

/** 按 `sid` 取截面（找不到返回 `undefined`，不抛异常）。 */
export function findSectionBySid(params: WingParams, sid: string): WingSection | undefined {
  if (isTemplateParams(params)) return undefined;
  return params.sections.find((section) => section.sid === sid);
}

/** 翼面默认翼型 id（两模式都有）。 */
export function defaultAirfoilId(params: WingParams): string {
  return params.airfoilId ?? '';
}

/** 某展向站位处的弦长（线性插值；超出范围取端点）。 */
export function chordAtStationFromParams(params: WingParams, stationSpan: number): number {
  const sections = resolveWingSections(params);
  if (sections.length === 0) return 0;
  if (stationSpan <= sections[0].stationSpan) return sections[0].chord;
  const last = sections[sections.length - 1];
  if (stationSpan >= last.stationSpan) return last.chord;
  for (let index = 1; index < sections.length; index += 1) {
    const a = sections[index - 1];
    const b = sections[index];
    if (stationSpan >= a.stationSpan && stationSpan <= b.stationSpan) {
      const t = (stationSpan - a.stationSpan) / Math.max(1e-9, b.stationSpan - a.stationSpan);
      return a.chord + (b.chord - a.chord) * t;
    }
  }
  return last.chord;
}
