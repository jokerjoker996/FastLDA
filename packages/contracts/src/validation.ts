/**
 * 结构校验（schema 层）。
 *
 * 分层约定（避免两套真相）：
 * - **本文件 = 结构校验**：字段存在性、类型、枚举、编号格式、必需键。失败码 `E_SCHEMA`。
 * - `packages/core` 的 `checkInvariants` = **跨字段不变量**（I1–I16：父级存在、无环、链接目标、
 *   翼面模式互斥、等比缩放…）。二者不重复实现同一条规则。
 *
 * 校验不修改入参；错误一律带 `refs`（没有 refs 的错误视为契约缺陷，AC-52）。
 */
import type { CommandError, DesignCommand } from './command.js';
import type {
  Airfoil,
  Component,
  FastLDADocument,
  Link,
  PartAsset,
  Relation,
} from './design.js';
import {
  COMMAND_SCHEMA,
  DESIGN_SCHEMA,
  type WingRole,
} from './design.js';
import {
  WING_ROLES,
  COMPONENT_ID_PREFIXES,
  isValidComponentId,
  isComponentType,
  isValidEntityId,
  type IdPrefix,
} from './ids.js';
import { isFiniteVec3 } from './units.js';

export interface ParseSuccess<T> {
  ok: true;
  value: T;
}

export interface ParseFailure {
  ok: false;
  errors: CommandError[];
}

export type ParseResult<T> = ParseSuccess<T> | ParseFailure;

export function contractError(
  code: CommandError['code'],
  message: string,
  refs?: CommandError['refs'],
): CommandError {
  return refs === undefined ? { code, message } : { code, message, refs };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

const RELATION_KIND_SET = new Set(['mirror', 'array', 'coaxial', 'tilt']);
const LINK_POLICY_SET = new Set(['instance', 'independent']);
const PARAM_SOURCE_KINDS = new Set(['default', 'manual', 'link', 'rule']);
const AIRFOIL_SOURCES = new Set(['selig', 'lednicer', 'naca4', 'cst']);
const ASSET_SOURCES = new Set(['standard', 'user', 'ai']);

export function isComponentMesh(value: unknown): value is NonNullable<Component['mesh']> {
  if (!isObject(value)) return false;
  const positions = value['positions'];
  const indices = value['indices'];
  const normals = value['normals'];
  if (!Array.isArray(positions) || positions.length < 9 || positions.length % 3 !== 0) return false;
  if (!positions.every((item) => typeof item === 'number' && Number.isFinite(item))) return false;
  if (!Array.isArray(indices) || indices.length < 3 || indices.length % 3 !== 0) return false;
  const vertexCount = positions.length / 3;
  if (!indices.every((item) => Number.isInteger(item) && item >= 0 && item < vertexCount)) return false;
  if (normals !== undefined) {
    if (!Array.isArray(normals) || normals.length !== positions.length) return false;
    if (!normals.every((item) => typeof item === 'number' && Number.isFinite(item))) return false;
  }
  return true;
}

export function validateComponent(
  raw: unknown,
  key: string,
  errors: CommandError[],
): Component | null {
  const path = `components.${key}`;
  if (!isObject(raw)) {
    errors.push(contractError('E_SCHEMA', `${path} 必须是对象`, { componentId: key }));
    return null;
  }
  const type = raw['type'];
  if (!isComponentType(type)) {
    errors.push(
      contractError('E_SCHEMA', `${path}.type 必须是部件族（${COMPONENT_ID_PREFIXES.join('/')}）`, {
        componentId: key,
      }),
    );
    return null;
  }
  const prefixed: IdPrefix = type;
  if (!isValidComponentId(key, prefixed)) {
    errors.push(
      contractError('E_SCHEMA', `${path} 的键必须形如 ${prefixed}_<ULID> 且前缀等于 type`, {
        componentId: key,
      }),
    );
  }
  if (raw['id'] !== key) {
    errors.push(contractError('E_SCHEMA', `${path}.id 必须等于其键`, { componentId: key }));
  }
  if (!isNonEmptyString(raw['name'])) {
    errors.push(contractError('E_SCHEMA', `${path}.name 必须是非空字符串`, { componentId: key }));
  }
  const parentId = raw['parentId'];
  if (!(parentId === null || typeof parentId === 'string')) {
    errors.push(
      contractError('E_SCHEMA', `${path}.parentId 必须是字符串或 null`, { componentId: key }),
    );
  }
  if (!isInteger(raw['order'])) {
    errors.push(contractError('E_SCHEMA', `${path}.order 必须是整数`, { componentId: key }));
  }
  const frame = raw['frame'];
  if (!isObject(frame)) {
    errors.push(contractError('E_SCHEMA', `${path}.frame 必须是对象`, { componentId: key }));
  } else {
    if (!isFiniteVec3(frame['position'])) {
      errors.push(
        contractError('E_SCHEMA', `${path}.frame.position 必须是 3 个有限数（mm）`, {
          componentId: key,
        }),
      );
    }
    if (!isFiniteVec3(frame['rotationDeg'])) {
      errors.push(
        contractError('E_SCHEMA', `${path}.frame.rotationDeg 必须是 3 个有限数（deg）`, {
          componentId: key,
        }),
      );
    }
    if (frame['scale'] !== undefined && !isFiniteVec3(frame['scale'])) {
      errors.push(
        contractError('E_SCHEMA', `${path}.frame.scale 必须是 3 个有限数`, { componentId: key }),
      );
    }
  }
  if (!isObject(raw['params'])) {
    errors.push(contractError('E_SCHEMA', `${path}.params 必须是对象`, { componentId: key }));
  }
  const paramSources = raw['paramSources'];
  if (!isObject(paramSources)) {
    errors.push(
      contractError('E_SCHEMA', `${path}.paramSources 必须是对象`, { componentId: key }),
    );
  } else {
    for (const [param, source] of Object.entries(paramSources)) {
      if (!isObject(source) || typeof source['kind'] !== 'string' || !PARAM_SOURCE_KINDS.has(source['kind'])) {
        errors.push(
          contractError('E_SCHEMA', `${path}.paramSources.${param}.kind 非法`, {
            componentId: key,
            param,
          }),
        );
      }
    }
  }
  const role = raw['role'];
  if (role !== undefined) {
    if (!WING_ROLES.includes(role as WingRole)) {
      errors.push(contractError('E_SCHEMA', `${path}.role 非法`, { componentId: key }));
    } else if (prefixed !== 'wing') {
      // I14：role 只能出现在 type:'wing' 上。
      errors.push(
        contractError('E_SCHEMA', `${path}.role 只允许出现在 type:'wing' 上（I14）`, {
          componentId: key,
        }),
      );
    }
  }
  const geometry = raw['geometry'];
  if (geometry !== undefined) {
    if (
      !isObject(geometry) ||
      !isNonEmptyString(geometry['templateId']) ||
      !isNonEmptyString(geometry['generatorVersion'])
    ) {
      errors.push(
        contractError('E_SCHEMA', `${path}.geometry 必须是 {templateId, generatorVersion}`, {
          componentId: key,
        }),
      );
    }
  }
  const mount = raw['mount'];
  if (raw['mesh'] !== undefined && !isComponentMesh(raw['mesh'])) {
    errors.push(contractError('E_SCHEMA', `${path}.mesh 必须是有效的三角网格`, { componentId: key }));
  }
  if (mount !== undefined && !isObject(mount)) {
    errors.push(contractError('E_SCHEMA', `${path}.mount 必须是对象`, { componentId: key }));
  }
  if (raw['assetId'] !== undefined && !isValidEntityId(raw['assetId'])) {
    errors.push(
      contractError('E_SCHEMA', `${path}.assetId 不是合法资产编号`, { componentId: key }),
    );
  }
  if (raw['tags'] !== undefined && !isStringArray(raw['tags'])) {
    errors.push(contractError('E_SCHEMA', `${path}.tags 必须是字符串数组`, { componentId: key }));
  }
  return raw as unknown as Component;
}

function validateLink(raw: unknown, key: string, errors: CommandError[]): void {
  const path = `links.${key}`;
  if (!isObject(raw)) {
    errors.push(contractError('E_SCHEMA', `${path} 必须是对象`, { linkId: key }));
    return;
  }
  if (raw['id'] !== key) {
    errors.push(contractError('E_SCHEMA', `${path}.id 必须等于其键`, { linkId: key }));
  }
  if (!isValidEntityId(key) || !key.startsWith('lnk_')) {
    errors.push(contractError('E_SCHEMA', `${path} 的键必须形如 lnk_<ULID>`, { linkId: key }));
  }
  const from = raw['from'];
  if (!isObject(from)) {
    errors.push(contractError('E_SCHEMA', `${path}.from 必须是对象`, { linkId: key }));
  } else if (from['scope'] === 'global') {
    if (!isNonEmptyString(from['key'])) {
      errors.push(contractError('E_SCHEMA', `${path}.from.key 必须是非空字符串`, { linkId: key }));
    }
  } else if (from['scope'] === 'component') {
    if (!isNonEmptyString(from['componentId']) || !isNonEmptyString(from['param'])) {
      errors.push(
        contractError('E_SCHEMA', `${path}.from 需要 componentId + param`, { linkId: key }),
      );
    }
  } else {
    errors.push(contractError('E_SCHEMA', `${path}.from.scope 必须是 global/component`, { linkId: key }));
  }
  const to = raw['to'];
  if (!isObject(to) || !isNonEmptyString(to['componentId']) || !isNonEmptyString(to['param'])) {
    errors.push(
      contractError('E_SCHEMA', `${path}.to 需要 componentId + param`, { linkId: key }),
    );
  }
  if (typeof raw['enabled'] !== 'boolean') {
    errors.push(contractError('E_SCHEMA', `${path}.enabled 必须是布尔值`, { linkId: key }));
  }
  if (raw['expr'] !== undefined && typeof raw['expr'] !== 'string') {
    errors.push(contractError('E_SCHEMA', `${path}.expr 必须是字符串`, { linkId: key }));
  }
}

function validateRelation(raw: unknown, key: string, errors: CommandError[]): void {
  const path = `relations.${key}`;
  if (!isObject(raw)) {
    errors.push(contractError('E_SCHEMA', `${path} 必须是对象`, { relationId: key }));
    return;
  }
  if (raw['id'] !== key) {
    errors.push(contractError('E_SCHEMA', `${path}.id 必须等于其键`, { relationId: key }));
  }
  if (!isValidEntityId(key) || !key.startsWith('rel_')) {
    errors.push(
      contractError('E_SCHEMA', `${path} 的键必须形如 rel_<ULID>`, { relationId: key }),
    );
  }
  if (typeof raw['kind'] !== 'string' || !RELATION_KIND_SET.has(raw['kind'])) {
    errors.push(contractError('E_SCHEMA', `${path}.kind 非法`, { relationId: key }));
  }
  if (!isStringArray(raw['memberIds'])) {
    errors.push(
      contractError('E_SCHEMA', `${path}.memberIds 必须是字符串数组`, { relationId: key }),
    );
  }
  if (!isObject(raw['rule'])) {
    errors.push(contractError('E_SCHEMA', `${path}.rule 必须是对象`, { relationId: key }));
  }
  if (typeof raw['linkPolicy'] !== 'string' || !LINK_POLICY_SET.has(raw['linkPolicy'])) {
    errors.push(contractError('E_SCHEMA', `${path}.linkPolicy 非法`, { relationId: key }));
  }
}

function validateAsset(raw: unknown, key: string, errors: CommandError[]): void {
  const path = `assets.${key}`;
  if (!isObject(raw)) {
    errors.push(contractError('E_SCHEMA', `${path} 必须是对象`, { assetId: key }));
    return;
  }
  if (raw['id'] !== key) {
    errors.push(contractError('E_SCHEMA', `${path}.id 必须等于其键`, { assetId: key }));
  }
  if (!isValidEntityId(key) || !key.startsWith('ast_')) {
    errors.push(contractError('E_SCHEMA', `${path} 的键必须形如 ast_<ULID>`, { assetId: key }));
  }
  if (!isComponentType(raw['category'])) {
    errors.push(contractError('E_SCHEMA', `${path}.category 非法`, { assetId: key }));
  }
  if (typeof raw['source'] !== 'string' || !ASSET_SOURCES.has(raw['source'])) {
    errors.push(contractError('E_SCHEMA', `${path}.source 非法`, { assetId: key }));
  }
  if (!isNonEmptyString(raw['modelUri'])) {
    errors.push(contractError('E_SCHEMA', `${path}.modelUri 必须是非空字符串`, { assetId: key }));
  }
  if (raw['units'] !== 'mm') {
    errors.push(
      contractError('E_SCHEMA', `${path}.units 只能是 'mm'（入库前已归一化）`, { assetId: key }),
    );
  }
  if (!isNonEmptyString(raw['originPolicy'])) {
    errors.push(contractError('E_SCHEMA', `${path}.originPolicy 必须是非空字符串`, { assetId: key }));
  }
  const anchors = raw['anchors'];
  if (!isObject(anchors)) {
    errors.push(contractError('E_SCHEMA', `${path}.anchors 必须是对象`, { assetId: key }));
  } else {
    for (const [name, anchor] of Object.entries(anchors)) {
      if (!isFiniteVec3(anchor)) {
        errors.push(
          contractError('E_SCHEMA', `${path}.anchors.${name} 必须是 3 个有限数`, { assetId: key }),
        );
      }
    }
  }
  const license = raw['license'];
  if (!isObject(license) || typeof license['name'] !== 'string') {
    errors.push(
      contractError('E_SCHEMA', `${path}.license 必须存在且含 name（资产许可随资产走）`, {
        assetId: key,
      }),
    );
  }
  if (!isNonEmptyString(raw['contentHash'])) {
    errors.push(contractError('E_SCHEMA', `${path}.contentHash 必须是非空字符串`, { assetId: key }));
  }
  const partAsset = raw as unknown as PartAsset;
  if (!partAsset) return;
}

function validateAirfoil(raw: unknown, key: string, errors: CommandError[]): void {
  const path = `airfoils.${key}`;
  if (!isObject(raw)) {
    errors.push(contractError('E_SCHEMA', `${path} 必须是对象`, { airfoilId: key }));
    return;
  }
  if (raw['id'] !== key) {
    errors.push(contractError('E_SCHEMA', `${path}.id 必须等于其键`, { airfoilId: key }));
  }
  if (!isValidEntityId(key) || !key.startsWith('af_')) {
    errors.push(contractError('E_SCHEMA', `${path} 的键必须形如 af_<ULID>`, { airfoilId: key }));
  }
  if (!isNonEmptyString(raw['name'])) {
    errors.push(contractError('E_SCHEMA', `${path}.name 必须是非空字符串`, { airfoilId: key }));
  }
  if (typeof raw['source'] !== 'string' || !AIRFOIL_SOURCES.has(raw['source'])) {
    errors.push(contractError('E_SCHEMA', `${path}.source 非法`, { airfoilId: key }));
  }
  const license = raw['license'];
  if (!isObject(license) || typeof license['name'] !== 'string') {
    errors.push(contractError('E_SCHEMA', `${path}.license 必须存在且含 name`, { airfoilId: key }));
  }
  if (!isNonEmptyString(raw['contentHash'])) {
    errors.push(contractError('E_SCHEMA', `${path}.contentHash 必须是非空字符串`, { airfoilId: key }));
  }
  for (const side of ['upperPts', 'lowerPts'] as const) {
    const points = raw[side];
    if (!Array.isArray(points) || points.length < 2) {
      errors.push(
        contractError('E_SCHEMA', `${path}.${side} 至少需要 2 个坐标点`, { airfoilId: key }),
      );
      continue;
    }
    if (points.length > 400) {
      errors.push(
        contractError('E_SCHEMA', `${path}.${side} 点数不得超过 400`, { airfoilId: key }),
      );
    }
    for (let i = 0; i < points.length; i += 1) {
      const point = points[i];
      if (!Array.isArray(point) || point.length !== 2 || !isFiniteNumber(point[0]) || !isFiniteNumber(point[1])) {
        errors.push(
          contractError('E_SCHEMA', `${path}.${side}[${i}] 必须是 [x,y] 有限数`, {
            airfoilId: key,
          }),
        );
        break;
      }
    }
  }
  const airfoil = raw as unknown as Airfoil;
  if (!airfoil) return;
}

/** 结构校验：只判"是不是一份合法形状的设计文档"。 */
export function validateDesignDocument(value: unknown): ParseResult<FastLDADocument> {
  const errors: CommandError[] = [];
  if (!isObject(value)) {
    return { ok: false, errors: [contractError('E_SCHEMA', '设计文档必须是 JSON 对象')] };
  }
  if (value['schema'] !== DESIGN_SCHEMA) {
    errors.push(
      contractError(
        'E_SCHEMA',
        `schema 必须为 '${DESIGN_SCHEMA}'，实际为 ${JSON.stringify(value['schema'])}`,
      ),
    );
  }
  if (!isInteger(value['schemaVersion']) || (value['schemaVersion'] as number) < 1) {
    errors.push(contractError('E_SCHEMA', 'schemaVersion 必须是 ≥1 的整数'));
  }
  if (!isValidEntityId(value['documentId']) || !(value['documentId'] as string).startsWith('doc_')) {
    errors.push(contractError('E_SCHEMA', 'documentId 必须形如 doc_<ULID>'));
  }
  if (!isInteger(value['revision']) || (value['revision'] as number) < 0) {
    errors.push(contractError('E_SCHEMA', 'revision 必须是 ≥0 的整数'));
  }
  const units = value['units'];
  if (!isObject(units) || units['length'] !== 'mm' || units['angle'] !== 'deg') {
    errors.push(contractError('E_SCHEMA', "units 必须是 {length:'mm', angle:'deg'}"));
  }
  const axes = value['axes'];
  if (
    !isObject(axes) ||
    axes['forward'] !== '+X' ||
    axes['right'] !== '+Y' ||
    axes['up'] !== '+Z' ||
    axes['eulerOrder'] !== 'Rz*Ry*Rx'
  ) {
    errors.push(
      contractError('E_SCHEMA', "axes 必须是 {forward:'+X', right:'+Y', up:'+Z', eulerOrder:'Rz*Ry*Rx'}"),
    );
  }
  const meta = value['meta'];
  if (!isObject(meta)) {
    errors.push(contractError('E_SCHEMA', 'meta 必须是对象'));
  } else {
    if (!isNonEmptyString(meta['name'])) {
      errors.push(contractError('E_SCHEMA', 'meta.name 必须是非空字符串'));
    }
    if (!isFiniteNumber(meta['createdAtMs'])) {
      errors.push(contractError('E_SCHEMA', 'meta.createdAtMs 必须是 epoch 毫秒'));
    }
    if (!isNonEmptyString(meta['appVersion'])) {
      errors.push(contractError('E_SCHEMA', 'meta.appVersion 必须是非空字符串'));
    }
  }
  const globals = value['globals'];
  if (!isObject(globals)) {
    errors.push(contractError('E_SCHEMA', 'globals 必须是对象'));
  } else {
    for (const [key, entry] of Object.entries(globals)) {
      if (typeof entry !== 'number' && typeof entry !== 'string' && typeof entry !== 'boolean') {
        errors.push(contractError('E_SCHEMA', `globals.${key} 必须是 number/string/boolean`));
      }
    }
  }
  for (const table of ['components', 'links', 'relations', 'assets', 'airfoils'] as const) {
    if (!isObject(value[table])) {
      errors.push(contractError('E_SCHEMA', `${table} 必须是 id-keyed 对象`));
    }
  }
  if (!isStringArray(value['rootOrder'])) {
    errors.push(contractError('E_SCHEMA', 'rootOrder 必须是部件编号数组'));
  }
  const components = value['components'];
  if (isObject(components)) {
    for (const [key, entry] of Object.entries(components)) {
      validateComponent(entry, key, errors);
    }
  }
  const links = value['links'];
  if (isObject(links)) {
    for (const [key, entry] of Object.entries(links)) validateLink(entry, key, errors);
  }
  const relations = value['relations'];
  if (isObject(relations)) {
    for (const [key, entry] of Object.entries(relations)) validateRelation(entry, key, errors);
  }
  const assets = value['assets'];
  if (isObject(assets)) {
    for (const [key, entry] of Object.entries(assets)) validateAsset(entry, key, errors);
  }
  const airfoils = value['airfoils'];
  if (isObject(airfoils)) {
    for (const [key, entry] of Object.entries(airfoils)) validateAirfoil(entry, key, errors);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: value as unknown as FastLDADocument };
}

export function isDesignDocument(value: unknown): value is FastLDADocument {
  return validateDesignDocument(value).ok;
}

export function parseDesignDocumentJson(text: string): ParseResult<FastLDADocument> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      errors: [
        contractError('E_SCHEMA', `design.json 不是合法 JSON：${(error as Error).message}`),
      ],
    };
  }
  return validateDesignDocument(raw);
}

/** 命令信封结构校验（payload 由各命令自己的 spec 校验）。 */
export function validateDesignCommand(value: unknown): ParseResult<DesignCommand> {
  const errors: CommandError[] = [];
  if (!isObject(value)) {
    return { ok: false, errors: [contractError('E_SCHEMA', '命令必须是 JSON 对象')] };
  }
  if (value['schema'] !== COMMAND_SCHEMA) {
    errors.push(
      contractError('E_SCHEMA', `命令 schema 必须为 '${COMMAND_SCHEMA}'`),
    );
  }
  if (!isNonEmptyString(value['type'])) {
    errors.push(contractError('E_SCHEMA', '命令 type 必须是非空字符串'));
  } else if ((value['type'] as string).startsWith('design.')) {
    errors.push(
      contractError(
        'E_UNKNOWN_COMMAND',
        `'design.*' 属 AI 工具层命名空间，不能作为命令 type（AC-32）`,
      ),
    );
  }
  if (!isObject(value['payload'])) {
    errors.push(contractError('E_SCHEMA', '命令 payload 必须是对象'));
  }
  if (typeof value['source'] !== 'string' || !['user', 'ai', 'import', 'system'].includes(value['source'])) {
    errors.push(contractError('E_SCHEMA', '命令 source 必须是 user/ai/import/system'));
  }
  if (!isInteger(value['baseRevision']) || (value['baseRevision'] as number) < 0) {
    errors.push(contractError('E_SCHEMA', '命令 baseRevision 必须是 ≥0 的整数'));
  }
  if (value['transactionId'] !== undefined && !isValidEntityId(value['transactionId'])) {
    errors.push(contractError('E_SCHEMA', 'transactionId 格式非法'));
  }
  if (value['id'] !== undefined && !isValidEntityId(value['id'])) {
    errors.push(contractError('E_SCHEMA', '命令 id 格式非法'));
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: value as unknown as DesignCommand };
}

export function validateRelationReferences(
  relation: Relation,
  components: Record<string, Component>,
): CommandError[] {
  const errors: CommandError[] = [];
  for (const memberId of relation.memberIds) {
    if (!components[memberId]) {
      errors.push(
        contractError('E_RELATION_MEMBER_MISSING', `布局关系引用了不存在的部件 ${memberId}`, {
          relationId: relation.id,
          componentId: memberId,
        }),
      );
    }
  }
  return errors;
}

export function validateLinkReferences(
  link: Link,
  components: Record<string, Component>,
): CommandError[] {
  const errors: CommandError[] = [];
  if (!components[link.to.componentId]) {
    errors.push(
      contractError('E_DANGLING_LINK', `链接目标部件 ${link.to.componentId} 不存在`, {
        linkId: link.id,
        componentId: link.to.componentId,
      }),
    );
  }
  if (link.from.scope === 'component' && !components[link.from.componentId]) {
    errors.push(
      contractError('E_DANGLING_LINK', `链接源部件 ${link.from.componentId} 不存在`, {
        linkId: link.id,
        componentId: link.from.componentId,
      }),
    );
  }
  return errors;
}
