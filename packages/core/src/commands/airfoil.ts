/**
 * 翼型命令（01 §6.2 第 20 条）：`airfoil.register` / `airfoil.replace`。
 *
 * 硬约束（不变量 I12）：无 `source` 或无 `license` 的翼型一律拒绝入库（`E_AIRFOIL_LICENSE`）。
 * `replace` 后所有引用该 `airfoilId` 的翼面**在同一 revision 内**跟随（因为按 id 引用，D17）。
 */
import type { AirfoilPoint, Airfoil, FastLDADocument } from '@fastlda/contracts';
import { FastLDAError } from '@fastlda/contracts';
import type { CommandSpec } from './spec.js';
import { optionalString, payloadString } from './spec.js';
import { AIRFOIL_SOURCES, assertAirfoilUsable, airfoilContentHash, validateAirfoilShape } from '../airfoil.js';

/** 解析点列（`[x, y][]`）。 */
function parsePoints(raw: unknown, label: string): AirfoilPoint[] {
  if (!Array.isArray(raw)) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: `${label} 必须是数组` });
  }
  const points: AirfoilPoint[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 2) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: `${label} 的每个点必须是 [x, y]` });
    }
    const [x, y] = item as unknown[];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: `${label} 含非有限数` });
    }
    points.push([x, y]);
  }
  if (points.length === 0) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: `${label} 不能为空` });
  }
  return points;
}

/** 解析翼型对象（供 register / replace 共用）。 */
export function parseAirfoil(raw: Record<string, unknown>, fallbackId?: string): Airfoil {
  const id = payloadString(raw, 'id', undefined) ?? fallbackId;
  if (id === undefined || id.length === 0) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: '翼型缺少 id' });
  }
  const name = typeof raw['name'] === 'string' && raw['name'].length > 0 ? raw['name'] : id;
  const sourceRaw = raw['source'];
  if (typeof sourceRaw !== 'string' || !(AIRFOIL_SOURCES as readonly string[]).includes(sourceRaw)) {
    throw new FastLDAError({
      code: 'E_AIRFOIL_LICENSE',
      message: `翼型 ${id} 缺少合法来源（source 必须是 ${AIRFOIL_SOURCES.join(' | ')}）`,
      refs: { airfoilId: id }
    });
  }
  const licenseRaw = raw['license'];
  if (typeof licenseRaw !== 'object' || licenseRaw === null || Array.isArray(licenseRaw)) {
    throw new FastLDAError({
      code: 'E_AIRFOIL_LICENSE',
      message: `翼型 ${id} 缺少来源许可`,
      refs: { airfoilId: id }
    });
  }
  const licenseRecord = licenseRaw as Record<string, unknown>;
  const licenseName = licenseRecord['name'];
  if (typeof licenseName !== 'string' || licenseName.trim().length === 0) {
    throw new FastLDAError({
      code: 'E_AIRFOIL_LICENSE',
      message: `翼型 ${id} 缺少来源许可名称`,
      refs: { airfoilId: id }
    });
  }
  const license: Airfoil['license'] = { name: licenseName };
  if (typeof licenseRecord['url'] === 'string') license.url = licenseRecord['url'];
  if (typeof licenseRecord['attribution'] === 'string') {
    license.attribution = licenseRecord['attribution'];
  }

  const upperPts = parsePoints(raw['upperPts'], 'upperPts');
  const lowerPts = parsePoints(raw['lowerPts'], 'lowerPts');
  const contentHashRaw = raw['contentHash'];
  const contentHash =
    typeof contentHashRaw === 'string' && contentHashRaw.length > 0
      ? contentHashRaw
      : airfoilContentHash(upperPts, lowerPts);

  const airfoil: Airfoil = {
    id,
    name,
    source: sourceRaw as Airfoil['source'],
    license,
    contentHash,
    upperPts,
    lowerPts
  };
  const sourceUri = optionalString(raw, 'sourceUri');
  if (sourceUri !== undefined) airfoil.sourceUri = sourceUri;
  const generator = raw['generator'];
  if (typeof generator === 'object' && generator !== null) {
    const record = generator as Record<string, unknown>;
    if (
      record['kind'] === 'naca4' &&
      typeof record['m'] === 'number' &&
      typeof record['p'] === 'number' &&
      typeof record['t'] === 'number'
    ) {
      airfoil.generator = { kind: 'naca4', m: record['m'], p: record['p'], t: record['t'] };
    }
  }
  return airfoil;
}

function assignAirfoil(draft: FastLDADocument, componentId: string, airfoilId: string): void {
  const component = draft.components[componentId];
  if (!component || component.type !== 'wing') return;
  component.params['airfoilId'] = airfoilId;
  component.paramSources['airfoilId'] = { kind: 'manual' };
  const sections = component.params['sections'];
  if (Array.isArray(sections)) {
    component.params['sections'] = sections.map((section) =>
      typeof section === 'object' && section !== null ? { ...section, airfoilId } : section
    ) as Record<string, unknown>[];
  }
}

export interface AirfoilRegisterPayload {
  airfoil: Airfoil;
  componentId?: string;
}

/** 第 20 条（前段）：翼型入库。 */
export const airfoilRegister: CommandSpec<AirfoilRegisterPayload> = {
  type: 'airfoil.register',
  parsePayload(payload) {
    const raw = payload['airfoil'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.airfoil 必须是对象' });
    }
    const componentId = optionalString(payload, 'componentId');
    return { airfoil: parseAirfoil(raw as Record<string, unknown>), ...(componentId ? { componentId } : {}) };
  },
  validate(document, payload) {
    assertAirfoilUsable(payload.airfoil, payload.airfoil.id);
    if (document.airfoils[payload.airfoil.id] !== undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `翼型 ${payload.airfoil.id} 已存在，替换请用 airfoil.replace`,
        refs: { airfoilId: payload.airfoil.id }
      });
    }
    if (payload.componentId && document.components[payload.componentId]?.type !== 'wing') {
      throw new FastLDAError({ code: 'E_UNKNOWN_COMPONENT', message: '目标翼面不存在', refs: { componentId: payload.componentId } });
    }
  },
  apply(draft, payload) {
    draft.airfoils[payload.airfoil.id] = {
      ...payload.airfoil,
      upperPts: payload.airfoil.upperPts.map((point) => [point[0], point[1]] as AirfoilPoint),
      lowerPts: payload.airfoil.lowerPts.map((point) => [point[0], point[1]] as AirfoilPoint)
    };
    if (payload.componentId) assignAirfoil(draft, payload.componentId, payload.airfoil.id);
  },
  affected(_document, payload) {
    return payload.componentId ? [payload.componentId] : [];
  },
  describe(payload) {
    return `导入翼型 ${payload.airfoil.name}`;
  }
};

export interface AirfoilReplacePayload {
  airfoilId: string;
  airfoil: Airfoil;
  componentId?: string;
}

/** 第 20 条（后段）：替换翼型坐标（所有引用者跟随）。 */
export const airfoilReplace: CommandSpec<AirfoilReplacePayload> = {
  type: 'airfoil.replace',
  parsePayload(payload) {
    const airfoilId = payloadString(payload, 'airfoilId');
    const raw = payload['airfoil'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: 'payload.airfoil 必须是对象',
        refs: { airfoilId }
      });
    }
    const componentId = optionalString(payload, 'componentId');
    return { airfoilId, airfoil: parseAirfoil(raw as Record<string, unknown>, airfoilId), ...(componentId ? { componentId } : {}) };
  },
  validate(document, payload) {
    if (document.airfoils[payload.airfoilId] === undefined) {
      throw new FastLDAError({
        code: 'E_AIRFOIL_MISSING',
        message: `翼型 ${payload.airfoilId} 不存在`,
        refs: { airfoilId: payload.airfoilId }
      });
    }
    const problems = validateAirfoilShape(payload.airfoil, { airfoilId: payload.airfoilId });
    if (problems.length > 0) {
      throw new FastLDAError({
        code: 'E_AIRFOIL_MISSING',
        message: `新翼型数据不可用：${problems.join('；')}`,
        refs: { airfoilId: payload.airfoilId }
      });
    }
    if (payload.componentId && document.components[payload.componentId]?.type !== 'wing') {
      throw new FastLDAError({ code: 'E_UNKNOWN_COMPONENT', message: '目标翼面不存在', refs: { componentId: payload.componentId } });
    }
  },
  apply(draft, payload) {
    const existing = draft.airfoils[payload.airfoilId];
    if (existing === undefined) return;
    draft.airfoils[payload.airfoilId] = {
      ...payload.airfoil,
      id: payload.airfoilId,
      upperPts: payload.airfoil.upperPts.map((point) => [point[0], point[1]] as AirfoilPoint),
      lowerPts: payload.airfoil.lowerPts.map((point) => [point[0], point[1]] as AirfoilPoint)
    };
    if (payload.componentId) assignAirfoil(draft, payload.componentId, payload.airfoilId);
  },
  affected(document, payload) {
    return componentsReferencingAirfoil(document, payload.airfoilId);
  },
  describe() {
    return '替换翼型';
  }
};

/** 找出引用某个翼型的全部翼面（`airfoil.replace` 的影响面）。 */
export function componentsReferencingAirfoil(
  document: FastLDADocument,
  airfoilId: string
): string[] {
  const out: string[] = [];
  for (const id of Object.keys(document.components).sort()) {
    const component = document.components[id];
    if (component === undefined) continue;
    if (component.params['airfoilId'] === airfoilId) {
      out.push(id);
      continue;
    }
    const sections = component.params['sections'];
    if (Array.isArray(sections)) {
      const hit = sections.some(
        (section) =>
          typeof section === 'object' &&
          section !== null &&
          (section as Record<string, unknown>)['airfoilId'] === airfoilId
      );
      if (hit) out.push(id);
    }
  }
  return out;
}
