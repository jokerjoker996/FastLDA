/**
 * 布局关系命令（01 §6.2 第 10–12 条）：`relation.upsert` / `relation.update_rule` / `relation.remove`。
 *
 * 关系以**规则**保存，不展开成副本（D8）；派生由事务层在命令 apply 之后统一调用
 * `applyAllRelations` 完成，因此**一次命令 = 一次完整派生 = 一个历史项**。
 */
import type {
  ArrayRule,
  CoaxialRule,
  ComponentId,
  FastLDADocument,
  MirrorRule,
  Relation,
  RelationId,
  RelationKind,
  TiltRule,
  Vec3
} from '@fastlda/contracts';
import { FastLDAError, RELATION_KINDS, isFiniteVec3 } from '@fastlda/contracts';
import type { CommandSpec } from './spec.js';
import {
  booleanOr,
  optionalObject,
  payloadEnum,
  payloadObject,
  payloadString,
  payloadStringArray,
  payloadVec3
} from './spec.js';
import { releaseRelationMembers } from '../relations.js';
import { subtreeIdsOf } from '../tree.js';

function checkMembersExist(document: FastLDADocument, memberIds: readonly ComponentId[], relationId?: RelationId): void {
  for (const id of memberIds) {
    if (document.components[id] === undefined) {
      throw new FastLDAError({
        code: 'E_RELATION_MEMBER_MISSING',
        message: `布局关系的成员 ${id} 不存在`,
        refs: { componentId: id, relationId }
      });
    }
  }
}

/** 解析 mirror 规则。 */
function parseMirrorRule(raw: Record<string, unknown>): MirrorRule {
  const plane = raw['plane'] === undefined ? 'yz' : payloadEnum(raw, 'plane', ['yz', 'xz', 'xy'] as const);
  const rule: MirrorRule = { plane };
  const space = raw['space'] === undefined ? 'parent' : payloadEnum(raw, 'space', ['world', 'parent'] as const);
  rule.space = space;
  if (isFiniteVec3(raw['origin'])) rule.origin = [...raw['origin']] as Vec3;
  const tolerance = raw['toleranceMm'];
  if (typeof tolerance === 'number' && Number.isFinite(tolerance)) rule.toleranceMm = tolerance;
  return rule;
}

/** 解析 array 规则（circular / linear 两种展开方式）。 */
export function parseArrayRule(raw: Record<string, unknown>): ArrayRule {
  const layoutMode = payloadEnum(raw, 'layoutMode', ['circular', 'linear'] as const, {
    fallback: 'circular'
  });
  const count = Number(raw['count'] ?? 1);
  if (!Number.isInteger(count) || count < 1) {
    throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '阵列 count 必须是不小于 1 的整数' });
  }
  if (layoutMode === 'circular') {
    const radiusMm = Number(raw['radiusMm'] ?? 0);
    if (!Number.isFinite(radiusMm)) {
      throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '阵列 radiusMm 必须是有限数' });
    }
    return {
      layoutMode: 'circular',
      count,
      radiusMm,
      startAngleDeg: Number(raw['startAngleDeg'] ?? 0),
      center: isFiniteVec3(raw['center']) ? payloadVec3(raw, 'center') : ([0, 0, 0] as Vec3),
      axis: payloadEnum(raw, 'axis', ['x', 'y', 'z'] as const, { fallback: 'z' }),
      rotateMembers: booleanOr(raw, 'rotateMembers', true)
    };
  }
  const spacingMm = Number(raw['spacingMm'] ?? 0);
  if (!Number.isFinite(spacingMm)) {
    throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '阵列 spacingMm 必须是有限数' });
  }
  return {
    layoutMode: 'linear',
    count,
    direction: isFiniteVec3(raw['direction']) ? payloadVec3(raw, 'direction') : ([1, 0, 0] as Vec3),
    spacingMm,
    rotateMembers: false
  };
}

/** 解析 coaxial 规则。 */
function parseCoaxialRule(raw: Record<string, unknown>): CoaxialRule {
  const spacingMm = Number(raw['spacingMm'] ?? 0);
  if (!Number.isFinite(spacingMm) || spacingMm <= 0) {
    throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '共轴间距必须大于 0' });
  }
  const rule: CoaxialRule = { spacingMm, stackAxis: 'z' };
  const diameters = raw['diametersMm'];
  if (Array.isArray(diameters) && diameters.length === 2) {
    const [a, b] = diameters;
    if (typeof a === 'number' && typeof b === 'number') rule.diametersMm = [a, b];
  }
  const spinDirs = raw['spinDirs'];
  if (Array.isArray(spinDirs) && spinDirs.length === 2) {
    const [a, b] = spinDirs;
    if ((a === 'cw' || a === 'ccw') && (b === 'cw' || b === 'ccw')) rule.spinDirs = [a, b];
  }
  return rule;
}

/** 解析 tilt 规则。 */
function parseTiltRule(raw: Record<string, unknown>): TiltRule {
  const axis = isFiniteVec3(raw['tiltAxis']) ? payloadVec3(raw, 'tiltAxis') : ([0, 1, 0] as Vec3);
  const length = Math.sqrt(axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2);
  if (length <= 1e-9) {
    throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '倾转轴不能是零向量' });
  }
  const tiltAngleDeg = Number(raw['tiltAngleDeg'] ?? 0);
  const neutralDeg = Number(raw['neutralDeg'] ?? 0);
  const minDeg = Number(raw['minDeg'] ?? -90);
  const maxDeg = Number(raw['maxDeg'] ?? 90);
  for (const [name, value] of [
    ['tiltAngleDeg', tiltAngleDeg],
    ['neutralDeg', neutralDeg],
    ['minDeg', minDeg],
    ['maxDeg', maxDeg]
  ] as const) {
    if (!Number.isFinite(value)) {
      throw new FastLDAError({ code: 'E_INVALID_PARAM', message: `倾转参数 ${name} 必须是有限数` });
    }
  }
  if (minDeg > maxDeg) {
    throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '倾转限位下限不能大于上限' });
  }
  if (tiltAngleDeg < minDeg || tiltAngleDeg > maxDeg) {
    throw new FastLDAError({
      code: 'E_INVALID_PARAM',
      message: `倾转角 ${tiltAngleDeg}° 超出限位 [${minDeg}, ${maxDeg}]`
    });
  }
  const rule: TiltRule = {
    tiltAxis: [axis[0] / length, axis[1] / length, axis[2] / length],
    pivotLocal: isFiniteVec3(raw['pivotLocal']) ? payloadVec3(raw, 'pivotLocal') : ([0, 0, 0] as Vec3),
    tiltAngleDeg,
    neutralDeg,
    minDeg,
    maxDeg
  };
  const states = raw['states'];
  if (Array.isArray(states)) {
    const parsed: { name: string; deg: number }[] = [];
    for (const item of states) {
      if (typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      const name = record['name'];
      const deg = record['deg'];
      if (typeof name === 'string' && typeof deg === 'number' && Number.isFinite(deg)) {
        parsed.push({ name, deg });
      }
    }
    if (parsed.length > 0) rule.states = parsed;
  }
  return rule;
}

/** 按 kind 解析规则对象。 */
export function parseRelationRule(kind: RelationKind, raw: Record<string, unknown>): Relation['rule'] {
  switch (kind) {
    case 'mirror':
      return parseMirrorRule(raw);
    case 'array':
      return parseArrayRule(raw);
    case 'coaxial':
      return parseCoaxialRule(raw);
    case 'tilt':
      return parseTiltRule(raw);
    default:
      throw new FastLDAError({ code: 'E_UNKNOWN_COMMAND', message: `未知的关系类型 ${String(kind)}` });
  }
}

export interface RelationUpsertPayload {
  kind: RelationKind;
  memberIds: ComponentId[];
  rule: Relation['rule'];
  linkPolicy: 'instance' | 'independent';
  detachedParams?: Record<ComponentId, string[]>;
  relationId?: RelationId;
}

/** 第 10 条：建立/覆盖布局关系（mirror / array / coaxial / tilt）。 */
export const relationUpsert: CommandSpec<RelationUpsertPayload> = {
  type: 'relation.upsert',
  parsePayload(payload) {
    const result: RelationUpsertPayload = {
      kind: payloadEnum(payload, 'kind', RELATION_KINDS, { refs: {} }),
      memberIds: payloadStringArray(payload, 'memberIds', { nonEmpty: true }),
      rule: { plane: 'yz' } as MirrorRule,
      linkPolicy: payloadEnum(payload, 'linkPolicy', ['instance', 'independent'] as const, {
        fallback: 'independent'
      })
    };
    const ruleRaw = payloadObject(payload, 'rule', { refs: {} });
    result.rule = parseRelationRule(result.kind, ruleRaw);
    const detached = optionalObject(payload, 'detachedParams');
    if (detached !== undefined) {
      const parsed: Record<ComponentId, string[]> = {};
      for (const [componentId, value] of Object.entries(detached)) {
        if (!Array.isArray(value)) continue;
        parsed[componentId] = value.filter((item): item is string => typeof item === 'string');
      }
      result.detachedParams = parsed;
    }
    const relationId = payload['relationId'];
    if (typeof relationId === 'string' && relationId.length > 0) result.relationId = relationId;
    return result;
  },
  validate(document, payload) {
    checkMembersExist(document, payload.memberIds, payload.relationId);
    if (payload.kind === 'mirror' && payload.memberIds.length !== 2) {
      throw new FastLDAError({
        code: 'E_RELATION_MEMBER_MISSING',
        message: '对称关系必须恰有 2 个成员',
        refs: { componentId: payload.memberIds[0] }
      });
    }
    if (payload.kind === 'coaxial' && payload.memberIds.length !== 2) {
      throw new FastLDAError({
        code: 'E_RELATION_MEMBER_MISSING',
        message: '共轴关系必须恰有 2 个成员',
        refs: { componentId: payload.memberIds[0] }
      });
    }
    // 与已有同类关系冲突（同一对成员不能同时属于两条 mirror）
    for (const existing of Object.values(document.relations)) {
      if (existing === undefined || existing.kind !== payload.kind) continue;
      if (payload.relationId !== undefined && existing.id === payload.relationId) continue;
      const sameMembers =
        existing.memberIds.length === payload.memberIds.length &&
        existing.memberIds.every((id) => payload.memberIds.includes(id));
      if (sameMembers) {
        throw new FastLDAError({
          code: 'E_INVARIANT',
          message: `同一组成员已存在同类布局关系 ${existing.id}`,
          refs: { relationId: existing.id, componentId: payload.memberIds[0] }
        });
      }
    }
    if (payload.relationId !== undefined && document.relations[payload.relationId] === undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `要更新的布局关系 ${payload.relationId} 不存在`,
        refs: { relationId: payload.relationId }
      });
    }
  },
  apply(draft, payload, ctx) {
    const id = payload.relationId ?? ctx.idFactory('rel');
    const relation: Relation = {
      id,
      kind: payload.kind,
      memberIds: [...payload.memberIds],
      rule: payload.rule,
      linkPolicy: payload.linkPolicy
    };
    if (payload.detachedParams !== undefined) relation.detachedParams = payload.detachedParams;
    if (payload.kind === 'mirror' && 'plane' in payload.rule) relation.plane = payload.rule.plane;
    draft.relations[id] = relation;
  },
  affected(_document, payload) {
    return [...payload.memberIds];
  },
  describe(payload) {
    const names: Record<RelationKind, string> = {
      mirror: '建立对称',
      array: '建立阵列',
      coaxial: '建立共轴',
      tilt: '建立倾转'
    };
    return names[payload.kind];
  }
};

export interface RelationUpdateRulePayload {
  relationId: RelationId;
  rulePatch: Record<string, unknown>;
}

/** 第 11 条：改布局规则参数（如"共轴改为上下间距 300"）。 */
export const relationUpdateRule: CommandSpec<RelationUpdateRulePayload> = {
  type: 'relation.update_rule',
  parsePayload(payload) {
    const relationId = payloadString(payload, 'relationId');
    return {
      relationId,
      rulePatch: payloadObject(payload, 'rulePatch', { fallbackEmpty: true, refs: { relationId } })
    };
  },
  validate(document, payload) {
    const relation = document.relations[payload.relationId];
    if (relation === undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `布局关系 ${payload.relationId} 不存在`,
        refs: { relationId: payload.relationId }
      });
    }
    // 用合并后的规则做一次完整解析，确保规则仍然合法
    const merged = { ...(relation.rule as unknown as Record<string, unknown>), ...payload.rulePatch };
    parseRelationRule(relation.kind, merged);
  },
  apply(draft, payload) {
    const relation = draft.relations[payload.relationId];
    if (relation === undefined) return;
    const merged = { ...(relation.rule as unknown as Record<string, unknown>), ...payload.rulePatch };
    relation.rule = parseRelationRule(relation.kind, merged);
  },
  affected(document, payload) {
    const relation = document.relations[payload.relationId];
    return relation === undefined ? [] : [...relation.memberIds];
  },
  describe() {
    return '修改布局规则';
  }
};

export interface RelationRemovePayload {
  relationId: RelationId;
  releaseMembers: 'independent' | 'deleteMembers';
}

/** 第 12 条：取消布局关系（默认释放为独立副本，不删部件）。 */
export const relationRemove: CommandSpec<RelationRemovePayload> = {
  type: 'relation.remove',
  parsePayload(payload) {
    return {
      relationId: payloadString(payload, 'relationId'),
      releaseMembers: payloadEnum(payload, 'releaseMembers', ['independent', 'deleteMembers'] as const, {
        fallback: 'independent'
      })
    };
  },
  validate(document, payload) {
    if (document.relations[payload.relationId] === undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `布局关系 ${payload.relationId} 不存在`,
        refs: { relationId: payload.relationId }
      });
    }
  },
  apply(draft, payload) {
    const relation = draft.relations[payload.relationId];
    if (relation === undefined) return;
    if (payload.releaseMembers === 'deleteMembers') {
      const targets = new Set<ComponentId>();
      for (const id of relation.memberIds) {
        for (const descendant of subtreeIdsOf(draft, id)) targets.add(descendant);
      }
      for (const id of targets) {
        delete draft.components[id];
        const index = draft.rootOrder.indexOf(id);
        if (index >= 0) draft.rootOrder.splice(index, 1);
      }
    } else {
      releaseRelationMembers(draft, relation);
    }
    delete draft.relations[payload.relationId];
  },
  affected(document, payload) {
    const relation = document.relations[payload.relationId];
    return relation === undefined ? [] : [...relation.memberIds];
  },
  describe(payload) {
    return payload.releaseMembers === 'deleteMembers' ? '取消关系并删除成员' : '取消布局关系';
  }
};

/** 供 UI/测试复用：关系规则的可读描述。 */
export function describeRelationRule(relation: Relation): string {
  switch (relation.kind) {
    case 'mirror':
      return '左右对称';
    case 'coaxial': {
      const rule = relation.rule as CoaxialRule;
      return `共轴，间距 ${rule.spacingMm}mm`;
    }
    case 'array': {
      const rule = relation.rule as ArrayRule;
      return rule.layoutMode === 'circular'
        ? `环形阵列 ×${rule.count}，半径 ${rule.radiusMm}mm`
        : `线性阵列 ×${rule.count}，间距 ${rule.spacingMm}mm`;
    }
    case 'tilt': {
      const rule = relation.rule as TiltRule;
      return `倾转 ${rule.tiltAngleDeg}°`;
    }
    default:
      return '布局关系';
  }
}

/** 供 UI/测试复用：某成员的镜像位置（不写文档）。 */
export function mirroredPositionOf(position: Vec3): Vec3 {
  return [-position[0], position[1], position[2]];
}
