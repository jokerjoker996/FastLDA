/**
 * 翼面命令（01 §6.2 第 16–19 条）：`wing.set_mode` / `wing.add_section` /
 * `wing.update_section` / `wing.remove_section`。
 *
 * 铁律（D16）：两种参数表示**互斥**，任何时刻文档里只能有一套；模式切换必须在一个事务里完成，
 * 否则中途会同时存在两套真相（不变量 I13 会立刻报错）。
 */
import type { Component, FastLDADocument, WingSection } from '@fastlda/contracts';
import { FastLDAError, isFiniteVec3 } from '@fastlda/contracts';
import type { CommandSpec } from './spec.js';
import { booleanOr, optionalString, payloadEnum, payloadString } from './spec.js';
import {
  materializeTemplateSections,
  readWingMode,
  readWingSections,
  requireSectionsMode,
  revertToTemplateMode,
  sectionOrderProblem,
  sortSections
} from '../wing.js';
import { requireComponent } from '../tree.js';

function requireWing(document: Readonly<FastLDADocument>, componentId: string): Component {
  const component = requireComponent(document as FastLDADocument, componentId);
  if (component.type !== 'wing') {
    throw new FastLDAError({
      code: 'E_INVARIANT',
      message: `部件 ${component.name} 不是翼面（type 必须为 wing）`,
      refs: { componentId }
    });
  }
  return component;
}

export interface WingSetModePayload {
  componentId: string;
  mode: 'template' | 'sections';
  confirmDiscardEdits: boolean;
}

/** 第 16 条：翼面模式互斥切换。 */
export const wingSetMode: CommandSpec<WingSetModePayload> = {
  type: 'wing.set_mode',
  parsePayload(payload) {
    return {
      componentId: payloadString(payload, 'componentId'),
      mode: payloadEnum(payload, 'mode', ['template', 'sections'] as const, { refs: {} }),
      confirmDiscardEdits: booleanOr(payload, 'confirmDiscardEdits', false)
    };
  },
  validate(document, payload) {
    const wing = requireWing(document, payload.componentId);
    const current = readWingMode(wing);
    if (current === payload.mode) return;
    if (payload.mode === 'template' && !payload.confirmDiscardEdits) {
      throw new FastLDAError({
        code: 'E_WING_MODE_CONFIRM',
        message: '退回模板会丢弃已手改的截面，需显式确认',
        refs: { componentId: wing.id }
      });
    }
  },
  apply(draft, payload, ctx) {
    const wing = draft.components[payload.componentId] as Component;
    if (payload.mode === 'sections') {
      materializeTemplateSections(wing, (prefix) => ctx.idFactory(prefix), ctx.deriveWingSections);
      return;
    }
    revertToTemplateMode(wing);
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe(payload) {
    return payload.mode === 'sections' ? '转为截面编辑' : '退回模板模式';
  }
};

/** 截面载荷（不含 `sid`）。 */
export interface SectionInput {
  stationSpan: number;
  chord: number;
  leOffset?: [number, number, number];
  zOffset?: number;
  twistDeg?: number;
  dihedralDeg?: number;
  airfoilId?: string;
  thicknessScale?: number;
}

function parseSectionInput(raw: Record<string, unknown>, refs: { componentId?: string }): SectionInput {
  const stationSpan = raw['stationSpan'];
  const chord = raw['chord'];
  if (typeof stationSpan !== 'number' || !Number.isFinite(stationSpan)) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: 'section.stationSpan 必须是有限数', refs });
  }
  if (stationSpan < 0) {
    throw new FastLDAError({
      code: 'E_SECTION_ORDER',
      message: `截面站位不能为负（当前 ${stationSpan}mm）`,
      refs
    });
  }
  if (typeof chord !== 'number' || !Number.isFinite(chord) || chord <= 0) {
    throw new FastLDAError({ code: 'E_INVALID_PARAM', message: 'section.chord 必须大于 0', refs });
  }
  const section: SectionInput = { stationSpan, chord };
  const leOffset = raw['leOffset'];
  if (isFiniteVec3(leOffset)) section.leOffset = [leOffset[0], leOffset[1], leOffset[2]];
  for (const key of ['zOffset', 'twistDeg', 'dihedralDeg', 'thicknessScale'] as const) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isFinite(value)) section[key] = value;
  }
  const airfoilId = raw['airfoilId'];
  if (typeof airfoilId === 'string' && airfoilId.length > 0) section.airfoilId = airfoilId;
  return section;
}

function toWingSection(input: SectionInput, sid: string): WingSection {
  const section: WingSection = {
    sid,
    stationSpan: input.stationSpan,
    chord: input.chord,
    leOffset: input.leOffset ?? [0, input.stationSpan, 0],
    twistDeg: input.twistDeg ?? 0
  };
  if (input.zOffset !== undefined) section.zOffset = input.zOffset;
  if (input.dihedralDeg !== undefined) section.dihedralDeg = input.dihedralDeg;
  if (input.airfoilId !== undefined) section.airfoilId = input.airfoilId;
  if (input.thicknessScale !== undefined) section.thicknessScale = input.thicknessScale;
  return section;
}

function writeSections(component: Component, sections: WingSection[]): void {
  component.params['sections'] = sections as unknown as Record<string, unknown>[];
}

function assertAirfoilExists(document: Readonly<FastLDADocument>, airfoilId: string | undefined, componentId: string): void {
  if (airfoilId === undefined) return;
  if (document.airfoils[airfoilId] === undefined) {
    throw new FastLDAError({
      code: 'E_AIRFOIL_MISSING',
      message: `翼型 ${airfoilId} 不存在`,
      refs: { componentId, airfoilId }
    });
  }
}

export interface WingAddSectionPayload {
  componentId: string;
  section: SectionInput;
  materialize: boolean;
}

/** 第 17 条：加截面（模板模式下 `materialize:true` 会在**同一事务**内先物化）。 */
export const wingAddSection: CommandSpec<WingAddSectionPayload> = {
  type: 'wing.add_section',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const raw = payload['section'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: 'payload.section 必须是对象',
        refs: { componentId }
      });
    }
    return {
      componentId,
      section: parseSectionInput(raw as Record<string, unknown>, { componentId }),
      materialize: booleanOr(payload, 'materialize', false)
    };
  },
  validate(document, payload) {
    const wing = requireWing(document, payload.componentId);
    assertAirfoilExists(document, payload.section.airfoilId, wing.id);
    const mode = readWingMode(wing);
    if (mode === 'template' && !payload.materialize) {
      throw new FastLDAError({
        code: 'E_WING_MODE',
        message: '模板模式下加截面需要 materialize:true（先把模板派生结果物化）',
        refs: { componentId: wing.id }
      });
    }
    // 顺序检查：**不排序**，按"追加到末尾"的语义判定严格递增（AC-47）
    const existing = mode === 'sections' ? readWingSections(wing) : [];
    const merged = [...existing.map((section) => ({ ...section })), toWingSection(payload.section, 'sec_check')];
    const problem = sectionOrderProblem(merged);
    if (problem !== null) {
      throw new FastLDAError({
        code: 'E_SECTION_ORDER',
        message: `${problem}（新截面站位必须大于最后一个截面的 ${existing[existing.length - 1]?.stationSpan ?? 0}mm）`,
        refs: { componentId: wing.id }
      });
    }
  },
  apply(draft, payload, ctx) {
    const wing = draft.components[payload.componentId] as Component;
    if (readWingMode(wing) === 'template') {
      materializeTemplateSections(wing, (prefix) => ctx.idFactory(prefix), ctx.deriveWingSections);
    }
    const sections = readWingSections(wing);
    const sid = ctx.idFactory('sec');
    sections.push(toWingSection(payload.section, sid));
    writeSections(wing, sections);
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe() {
    return '加翼面截面';
  }
};

export interface WingUpdateSectionPayload {
  componentId: string;
  sid: string;
  patch: Partial<SectionInput>;
}

/** 第 18 条：改截面（用 `sid` 定位，不用数组下标）。 */
export const wingUpdateSection: CommandSpec<WingUpdateSectionPayload> = {
  type: 'wing.update_section',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const sid = payloadString(payload, 'sid', { componentId });
    const raw = payload['patch'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: 'payload.patch 必须是对象',
        refs: { componentId, sectionId: sid }
      });
    }
    const patchRecord = raw as Record<string, unknown>;
    const patch: Partial<SectionInput> = {};
    if (patchRecord['stationSpan'] !== undefined) {
      const value = patchRecord['stationSpan'];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new FastLDAError({ code: 'E_SCHEMA', message: 'stationSpan 必须是有限数', refs: { componentId, sectionId: sid } });
      }
      patch.stationSpan = value;
    }
    if (patchRecord['chord'] !== undefined) {
      const value = patchRecord['chord'];
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new FastLDAError({ code: 'E_INVALID_PARAM', message: 'chord 必须大于 0', refs: { componentId, sectionId: sid } });
      }
      patch.chord = value;
    }
    for (const key of ['zOffset', 'twistDeg', 'dihedralDeg', 'thicknessScale'] as const) {
      const value = patchRecord[key];
      if (typeof value === 'number' && Number.isFinite(value)) patch[key] = value;
    }
    if (isFiniteVec3(patchRecord['leOffset'])) {
      const value = patchRecord['leOffset'];
      patch.leOffset = [value[0], value[1], value[2]];
    }
    const airfoilId = optionalString(patchRecord, 'airfoilId');
    if (airfoilId !== undefined) patch.airfoilId = airfoilId;
    return { componentId, sid, patch };
  },
  validate(document, payload) {
    const wing = requireWing(document, payload.componentId);
    requireSectionsMode(wing, 'wing.update_section');
    const sections = readWingSections(wing);
    const index = sections.findIndex((section) => section.sid === payload.sid);
    if (index < 0) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: `截面 ${payload.sid} 不存在`,
        refs: { componentId: wing.id, sectionId: payload.sid }
      });
    }
    assertAirfoilExists(document, payload.patch.airfoilId, wing.id);
    const merged = sections.map((section) => ({ ...section }));
    const target = merged[index] as WingSection;
    Object.assign(target, payload.patch);
    const problem = sectionOrderProblem(merged);
    if (problem !== null) {
      throw new FastLDAError({
        code: 'E_SECTION_ORDER',
        message: problem,
        refs: { componentId: wing.id, sectionId: payload.sid }
      });
    }
  },
  apply(draft, payload) {
    const wing = draft.components[payload.componentId] as Component;
    const sections = readWingSections(wing);
    const index = sections.findIndex((section) => section.sid === payload.sid);
    if (index < 0) return;
    const target = sections[index] as WingSection;
    Object.assign(target, payload.patch);
    writeSections(wing, sections);
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe() {
    return '修改翼面截面';
  }
};

export interface WingRemoveSectionPayload {
  componentId: string;
  sid: string;
}

/** 第 19 条：删截面（剩余必须 ≥ 2，I11）。 */
export const wingRemoveSection: CommandSpec<WingRemoveSectionPayload> = {
  type: 'wing.remove_section',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    return { componentId, sid: payloadString(payload, 'sid', { componentId }) };
  },
  validate(document, payload) {
    const wing = requireWing(document, payload.componentId);
    requireSectionsMode(wing, 'wing.remove_section');
    const sections = readWingSections(wing);
    if (!sections.some((section) => section.sid === payload.sid)) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: `截面 ${payload.sid} 不存在`,
        refs: { componentId: wing.id, sectionId: payload.sid }
      });
    }
    if (sections.length - 1 < 2) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: '翼面至少需要保留 2 个截面（I11）',
        refs: { componentId: wing.id, sectionId: payload.sid }
      });
    }
  },
  apply(draft, payload) {
    const wing = draft.components[payload.componentId] as Component;
    const sections = readWingSections(wing).filter((section) => section.sid !== payload.sid);
    writeSections(wing, sections);
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe() {
    return '删除翼面截面';
  }
};

export interface WingSetSectionsPayload {
  componentId: string;
  sections: (SectionInput & { sid?: string })[];
}

/** 平面草图批量写回：一次事务完成模式切换与全部截面的更新。 */
export const wingSetSections: CommandSpec<WingSetSectionsPayload> = {
  type: 'wing.set_sections',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const raw = payload['sections'];
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 12) {
      throw new FastLDAError({ code: 'E_INVARIANT', message: '翼面草图必须包含 2–12 个截面', refs: { componentId } });
    }
    const sections = raw.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new FastLDAError({ code: 'E_SCHEMA', message: '每个截面必须是对象', refs: { componentId } });
      }
      const record = item as Record<string, unknown>;
      const parsed = parseSectionInput(record, { componentId });
      const sid = optionalString(record, 'sid');
      return sid === undefined ? parsed : { ...parsed, sid };
    });
    return { componentId, sections };
  },
  validate(document, payload) {
    const wing = requireWing(document, payload.componentId);
    const sections = payload.sections.map((section, index) => toWingSection(section, section.sid ?? `check_${index}`));
    const problem = sectionOrderProblem(sections);
    if (problem !== null) throw new FastLDAError({ code: 'E_SECTION_ORDER', message: problem, refs: { componentId: wing.id } });
    if (new Set(sections.map(section => section.sid)).size !== sections.length) {
      throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '截面编号不能重复', refs: { componentId: wing.id } });
    }
    for (const section of payload.sections) assertAirfoilExists(document, section.airfoilId, wing.id);
  },
  apply(draft, payload, ctx) {
    const wing = draft.components[payload.componentId] as Component;
    if (readWingMode(wing) === 'template') materializeTemplateSections(wing, prefix => ctx.idFactory(prefix), ctx.deriveWingSections);
    const sections = payload.sections.map(section => toWingSection(section, section.sid ?? ctx.idFactory('wsec')));
    sortSections(sections);
    writeSections(wing, sections);
  },
  affected: (_document, payload) => [payload.componentId],
  describe: () => '应用翼面平面草图'
};
