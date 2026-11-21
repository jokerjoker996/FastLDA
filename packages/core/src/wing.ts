/**
 * 翼面参数的两级表示（决策 D16，01 §5.6.4）。
 *
 * **互斥**是硬约束（不变量 I13）：
 * - `params.wingMode === 'template'` → 只有模板标量，`sections` 由几何层派生、**不写入文档**；
 * - `params.wingMode === 'sections'`  → 只有 `sections` + `airfoilId` + `incidenceDeg`，
 *   模板标量（`span`/`rootChord`/`tipChord`/`taper`/`sweepDeg`/`dihedralDeg`/`twistDeg`）**必须不存在**。
 *
 * 切换只走 `wing.set_mode`：`template → sections` 会把当前派生截面**物化**进文档并删除模板标量；
 * `sections → template` **必须** `confirmDiscardEdits: true`，否则 `E_WING_MODE_CONFIRM`。
 *
 * 派生算法是**内核基线**（线性）：07 可以用 `ApplyOptions.deriveWingSections` 注入自己的派生，
 * 二者只要保证"物化结果 = 派生结果"即可，不要在两处各写一套。
 */
import type { Component, WingMode, WingSection } from '@fastlda/contracts';
import { FastLDAError, WING_TEMPLATE_ONLY_KEYS, degToRad, roundTo } from '@fastlda/contracts';

/** `params` 里表示模式的键。 */
export const WING_MODE_KEY = 'wingMode';
/** `params` 里表示截面表的键。 */
export const WING_SECTION_KEY = 'sections';
/** `params` 里默认翼型的键。 */
export const WING_AIRFOIL_KEY = 'airfoilId';

/** 截面模式允许出现的键（白名单，供 `wing.set_mode` 清理用）。 */
export const WING_SECTIONS_MODE_KEYS: readonly string[] = Object.freeze([
  WING_MODE_KEY,
  WING_AIRFOIL_KEY,
  'incidenceDeg',
  WING_SECTION_KEY,
  'symmetric'
]) as readonly string[];

/** 读翼面模式；缺省按模板模式（与 02/07 的默认一致）。 */
export function readWingMode(component: Component): WingMode {
  const value = component.params[WING_MODE_KEY];
  return value === 'sections' ? 'sections' : 'template';
}

/** 读截面表；非截面模式或字段非法时返回空数组（不抛错，由不变量负责报错）。 */
export function readWingSections(component: Component): WingSection[] {
  const value = component.params[WING_SECTION_KEY];
  if (!Array.isArray(value)) return [];
  const out: WingSection[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const sid = record['sid'];
    const stationSpan = record['stationSpan'];
    const chord = record['chord'];
    if (typeof sid !== 'string') continue;
    if (typeof stationSpan !== 'number' || typeof chord !== 'number') continue;
    const leOffset = record['leOffset'];
    const section: WingSection = {
      sid,
      stationSpan,
      chord,
      leOffset: Array.isArray(leOffset) && leOffset.length === 3
        ? [Number(leOffset[0] ?? 0), Number(leOffset[1] ?? 0), Number(leOffset[2] ?? 0)]
        : [0, stationSpan, 0],
      twistDeg: typeof record['twistDeg'] === 'number' ? record['twistDeg'] : 0
    };
    if (typeof record['zOffset'] === 'number') section.zOffset = record['zOffset'];
    if (typeof record['dihedralDeg'] === 'number') section.dihedralDeg = record['dihedralDeg'];
    if (typeof record['airfoilId'] === 'string') section.airfoilId = record['airfoilId'];
    if (typeof record['thicknessScale'] === 'number') section.thicknessScale = record['thicknessScale'];
    out.push(section);
  }
  return out;
}

function numberParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const value = params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 模板模式的模板标量（解析后的形态，供派生用）。 */
export interface WingTemplateScalars {
  span: number;
  rootChord: number;
  tipChord: number;
  sweepDeg: number;
  dihedralDeg: number;
  twistDeg: number;
  incidenceDeg: number;
  airfoilId: string | undefined;
}

/** 解析模板标量；`tipChord` 缺省时用 `taper × rootChord` 推导（契约：tipChord 优先）。 */
export function readTemplateScalars(params: Record<string, unknown>): WingTemplateScalars {
  const rootChord = numberParam(params, 'rootChord', 200);
  const taper = numberParam(params, 'taper', Number.NaN);
  const tipChordRaw = numberParam(params, 'tipChord', Number.NaN);
  const tipChord = Number.isFinite(tipChordRaw)
    ? tipChordRaw
    : Number.isFinite(taper)
      ? rootChord * taper
      : rootChord;
  const airfoil = params[WING_AIRFOIL_KEY];
  return {
    span: numberParam(params, 'span', 1000),
    rootChord,
    tipChord,
    sweepDeg: numberParam(params, 'sweepDeg', 0),
    dihedralDeg: numberParam(params, 'dihedralDeg', 0),
    twistDeg: numberParam(params, 'twistDeg', 0),
    incidenceDeg: numberParam(params, 'incidenceDeg', 0),
    airfoilId: typeof airfoil === 'string' ? airfoil : undefined
  };
}

/** 派生截面（不含 `sid`，由调用方分配）。 */
export type DerivedWingSection = Omit<WingSection, 'sid'>;

/**
 * 内核基线派生：根 / 中 / 梢 三站线性插值。
 *
 * 符号约定见 01 §5.6.4 权威表：后掠向后为正（前缘沿 −X 偏移）、上反梢部向上为正（+Z）、
 * 扭转前缘上抬为正（数值由几何生成器按 `ANGLE_SIGN.twist` 施加，这里只记录角度值）。
 */
export function deriveSectionsFromTemplate(params: Record<string, unknown>): DerivedWingSection[] {
  const scalars = readTemplateScalars(params);
  const span = Math.max(1e-6, scalars.span);
  const sweep = Math.tan(degToRad(scalars.sweepDeg));
  const dihedral = Math.tan(degToRad(scalars.dihedralDeg));
  const stations = [0, span / 2, span];
  return stations.map((station) => {
    const t = station / span;
    const chord = scalars.rootChord + (scalars.tipChord - scalars.rootChord) * t;
    const section: DerivedWingSection = {
      stationSpan: roundTo(station, 6),
      chord: roundTo(chord, 6),
      leOffset: [roundTo(-station * sweep, 6), roundTo(station, 6), roundTo(station * dihedral, 6)],
      zOffset: roundTo(station * dihedral, 6),
      twistDeg: roundTo(scalars.twistDeg * t, 6)
    };
    if (scalars.airfoilId !== undefined) section.airfoilId = scalars.airfoilId;
    return section;
  });
}

/** 给派生截面分配稳定编号。 */
export function assignSectionIds(
  derived: readonly DerivedWingSection[],
  idFactory: (prefix: string) => string
): WingSection[] {
  return derived.map((section) => ({ ...section, sid: idFactory('sec') }));
}

/** 从 `params` 中删除模板标量（`template → sections` 的第一步）。 */
export function stripTemplateScalars(params: Record<string, unknown>): void {
  for (const key of WING_TEMPLATE_ONLY_KEYS) delete params[key];
}

/** 从 `params` 中删除截面相关键（`sections → template` 时用）。 */
export function stripSectionKeys(params: Record<string, unknown>): void {
  delete params[WING_SECTION_KEY];
}

/**
 * 物化：把当前模板派生结果写入 `params.sections` 并删除模板标量，同时把模式切到 `sections`。
 * **必须在同一事务内完成**（否则中途会同时存在两套表示，违反 I13）。
 */
export function materializeTemplateSections(
  component: Component,
  idFactory: (prefix: string) => string,
  derive: (params: Record<string, unknown>) => DerivedWingSection[] = deriveSectionsFromTemplate
): void {
  if (readWingMode(component) === 'sections') return;
  const derived = derive(component.params);
  const sections = assignSectionIds(derived, idFactory);
  stripTemplateScalars(component.params);
  component.params[WING_SECTION_KEY] = sections as unknown as Record<string, unknown>[];
  component.params[WING_MODE_KEY] = 'sections';
  for (const key of Object.keys(component.paramSources)) {
    if ((WING_TEMPLATE_ONLY_KEYS as readonly string[]).includes(key)) delete component.paramSources[key];
  }
}

/**
 * 从现有截面反推模板标量（`sections → template` 用）。
 *
 * 为什么必须做：物化时模板标量被删除了；退回模板若把它们留空，翼面就失去尺寸来源，
 * 几何层只能靠猜。反推的是"与当前截面等效"的一组模板标量，因此不会丢失外观。
 */
export function deriveTemplateScalarsFromSections(
  sections: readonly WingSection[],
  incidenceDeg = 0
): Record<string, number> {
  const first = sections[0];
  const last = sections[sections.length - 1];
  if (first === undefined || last === undefined) return {};
  const span = Math.max(1e-6, last.stationSpan);
  const sweepTan = -first.leOffset[0] / Math.max(1e-6, first.stationSpan);
  const dihedralTan =
    (last.zOffset ?? last.leOffset[2]) / Math.max(1e-6, last.stationSpan);
  return {
    span: roundTo(span, 6),
    rootChord: roundTo(first.chord, 6),
    tipChord: roundTo(last.chord, 6),
    sweepDeg: roundTo(Math.atan(sweepTan) / (Math.PI / 180), 6),
    dihedralDeg: roundTo(Math.atan(dihedralTan) / (Math.PI / 180), 6),
    twistDeg: roundTo(last.twistDeg, 6),
    incidenceDeg: roundTo(incidenceDeg, 6)
  };
}

/** 退回模板模式（丢弃手改截面，但把等效模板标量写回，避免翼面失去尺寸来源）。 */
export function revertToTemplateMode(component: Component): void {
  const sections = readWingSections(component);
  const incidence = numberParam(component.params, 'incidenceDeg', 0);
  const scalars = deriveTemplateScalarsFromSections(sections, incidence);
  stripSectionKeys(component.params);
  for (const [key, value] of Object.entries(scalars)) {
    component.params[key] = value;
    component.paramSources[key] = { kind: 'default' };
  }
  component.params[WING_MODE_KEY] = 'template';
  delete component.paramSources[WING_SECTION_KEY];
}

/** 断言当前是截面模式，否则 `E_WING_MODE`。 */
export function requireSectionsMode(component: Component, operation: string): void {
  if (readWingMode(component) !== 'sections') {
    throw new FastLDAError({
      code: 'E_WING_MODE',
      message: `翼面 ${component.name} 处于模板模式，不能执行 ${operation}`,
      refs: { componentId: component.id }
    });
  }
}

/** 断言当前是模板模式，否则 `E_WING_MODE`。 */
export function requireTemplateMode(component: Component, operation: string): void {
  if (readWingMode(component) !== 'template') {
    throw new FastLDAError({
      code: 'E_WING_MODE',
      message: `翼面 ${component.name} 处于截面模式，不能执行 ${operation}`,
      refs: { componentId: component.id }
    });
  }
}

/** 按 `stationSpan` 升序排序（就地）。 */
export function sortSections(sections: WingSection[]): void {
  sections.sort((a, b) => a.stationSpan - b.stationSpan);
}

/** 校验截面顺序（I10）：严格递增 + `sid` 唯一。返回问题文本或 `null`。 */
export function sectionOrderProblem(sections: readonly WingSection[]): string | null {
  const seen = new Set<string>();
  let previous = Number.NEGATIVE_INFINITY;
  for (const section of sections) {
    if (!Number.isFinite(section.stationSpan)) return `截面站位非法`;
    if (section.stationSpan <= previous) {
      return `截面站位必须严格递增（${section.stationSpan} ≤ ${previous}）`;
    }
    previous = section.stationSpan;
    if (seen.has(section.sid)) return `截面编号 ${section.sid} 重复`;
    seen.add(section.sid);
  }
  return null;
}

/** 按 `sid` 找截面索引；找不到返回 `-1`。 */
export function findSectionIndex(sections: readonly WingSection[], sid: string): number {
  return sections.findIndex((section) => section.sid === sid);
}

/** 按 `sid` 取截面；找不到抛 `E_INVALID_PARAM`（带 sectionId 定位）。 */
export function requireSection(component: Component, sid: string): { section: WingSection; index: number } {
  const sections = readWingSections(component);
  const index = findSectionIndex(sections, sid);
  const section = index >= 0 ? sections[index] : undefined;
  if (section === undefined) {
    throw new FastLDAError({
      code: 'E_INVALID_PARAM',
      message: `翼面 ${component.name} 不存在截面 ${sid}`,
      refs: { componentId: component.id, sectionId: sid }
    });
  }
  return { section, index };
}
