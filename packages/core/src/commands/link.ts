/**
 * 参数链接命令（01 §6.2 第 13 条）：`link.upsert` / `link.remove`。
 *
 * 硬约束：
 * - 断开链接时必须把**当前值固化为 `manual`**（否则撤销后"数值来源"不明）；
 * - 一个参数不得被两条链接同时控制（不变量 I7）；
 * - `expr` 必须是可安全求值的表达式（禁用 `eval`，见 `links.ts`）。
 */
import type { FastLDADocument, Link, LinkId } from '@fastlda/contracts';
import { FastLDAError } from '@fastlda/contracts';
import type { CommandSpec } from './spec.js';
import {
  booleanOr,
  optionalString,
  payloadObject,
  payloadString
} from './spec.js';
import {
  evaluateExpression,
  freezeParamAsManual,
  linksControllingParam
} from '../links.js';

export interface LinkEndpointSpec {
  scope: 'global' | 'component';
  key?: string;
  componentId?: string;
  param?: string;
}

export interface LinkUpsertPayload {
  linkId?: LinkId;
  from: LinkEndpointSpec;
  to: { componentId: string; param: string };
  expr?: string;
  enabled: boolean;
}

function parseEndpoint(raw: Record<string, unknown>): LinkEndpointSpec {
  const scope = raw['scope'] === 'global' ? 'global' : raw['scope'] === 'component' ? 'component' : undefined;
  if (scope === undefined) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: '链接端点 scope 必须是 global | component' });
  }
  if (scope === 'global') {
    return { scope, key: payloadString(raw, 'key') };
  }
  return {
    scope,
    componentId: payloadString(raw, 'componentId'),
    param: payloadString(raw, 'param')
  };
}

/** 第 13 条（前段）：建立/更新参数链接。 */
export const linkUpsert: CommandSpec<LinkUpsertPayload> = {
  type: 'link.upsert',
  parsePayload(payload) {
    const from = parseEndpoint(payloadObject(payload, 'from', { refs: {} }));
    const toRaw = payloadObject(payload, 'to', { refs: {} });
    const to = {
      componentId: payloadString(toRaw, 'componentId'),
      param: payloadString(toRaw, 'param')
    };
    const result: LinkUpsertPayload = {
      from,
      to,
      enabled: booleanOr(payload, 'enabled', true)
    };
    const linkId = optionalString(payload, 'linkId');
    if (linkId !== undefined) result.linkId = linkId;
    const expr = optionalString(payload, 'expr');
    if (expr !== undefined && expr.trim().length > 0) result.expr = expr;
    return result;
  },
  validate(document, payload) {
    const target = document.components[payload.to.componentId];
    if (target === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `链接目标部件 ${payload.to.componentId} 不存在`,
        refs: { componentId: payload.to.componentId }
      });
    }
    if (!Object.prototype.hasOwnProperty.call(target.params, payload.to.param)) {
      throw new FastLDAError({
        code: 'E_DANGLING_LINK',
        message: `链接目标参数 ${payload.to.param} 不存在`,
        refs: { componentId: target.id, param: payload.to.param }
      });
    }
    if (payload.from.scope === 'component') {
      const componentId = payload.from.componentId ?? '';
      const param = payload.from.param ?? '';
      const source = document.components[componentId];
      if (source === undefined) {
        throw new FastLDAError({
          code: 'E_UNKNOWN_COMPONENT',
          message: `链接源部件 ${componentId} 不存在`,
          refs: { componentId }
        });
      }
      if (!Object.prototype.hasOwnProperty.call(source.params, param)) {
        throw new FastLDAError({
          code: 'E_DANGLING_LINK',
          message: `链接源参数 ${param} 不存在`,
          refs: { componentId, param }
        });
      }
    } else if (!Object.prototype.hasOwnProperty.call(document.globals, payload.from.key ?? '')) {
      throw new FastLDAError({
        code: 'E_DANGLING_LINK',
        message: `链接引用的全局变量 ${payload.from.key ?? ''} 不存在`
      });
    }

    // I7：同一目标参数不得被另一条链接控制
    for (const other of linksControllingParam(document, payload.to.componentId, payload.to.param)) {
      if (other.id === payload.linkId) continue;
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `参数 ${payload.to.param} 已由链接 ${other.id} 控制`,
        refs: { componentId: payload.to.componentId, param: payload.to.param, linkId: other.id }
      });
    }

    if (payload.expr !== undefined) {
      try {
        evaluateExpression(payload.expr, { x: 1 });
      } catch (error) {
        throw new FastLDAError({
          code: 'E_SCHEMA',
          message: `表达式无法解析：${error instanceof Error ? error.message : String(error)}`,
          refs: { componentId: payload.to.componentId, param: payload.to.param }
        });
      }
    }
  },
  apply(draft, payload, ctx) {
    const id = payload.linkId ?? ctx.idFactory('lnk');
    const link: Link = {
      id,
      from:
        payload.from.scope === 'global'
          ? { scope: 'global', key: payload.from.key ?? '' }
          : {
              scope: 'component',
              componentId: payload.from.componentId ?? '',
              param: payload.from.param ?? ''
            },
      to: { componentId: payload.to.componentId, param: payload.to.param },
      enabled: payload.enabled,
      createdBy: 'link.upsert'
    };
    if (payload.expr !== undefined) link.expr = payload.expr;
    draft.links[id] = link;
    const target = draft.components[payload.to.componentId];
    if (target !== undefined) target.paramSources[payload.to.param] = { kind: 'link', linkId: id };
  },
  affected(_document, payload) {
    const ids = [payload.to.componentId];
    if (payload.from.scope === 'component' && payload.from.componentId !== undefined) {
      ids.push(payload.from.componentId);
    }
    return [...new Set(ids)];
  },
  describe(payload) {
    return `建立参数链接 → ${payload.to.param}`;
  }
};

export interface LinkRemovePayload {
  linkId: LinkId;
}

/** 第 13 条（后段）：断开链接（当前值固化为 `manual`）。 */
export const linkRemove: CommandSpec<LinkRemovePayload> = {
  type: 'link.remove',
  parsePayload(payload) {
    return { linkId: payloadString(payload, 'linkId') };
  },
  validate(document, payload) {
    if (document.links[payload.linkId] === undefined) {
      throw new FastLDAError({
        code: 'E_DANGLING_LINK',
        message: `链接 ${payload.linkId} 不存在`,
        refs: { linkId: payload.linkId }
      });
    }
  },
  apply(draft, payload) {
    const link = draft.links[payload.linkId];
    if (link === undefined) return;
    const target = draft.components[link.to.componentId];
    if (target !== undefined) freezeParamAsManual(target, link.to.param);
    delete draft.links[payload.linkId];
  },
  affected(document, payload) {
    const link = document.links[payload.linkId];
    return link === undefined ? [] : [link.to.componentId];
  },
  describe() {
    return '断开参数链接';
  }
};

/** 供事务层复用：链接来源的可读描述。 */
export function describeLinkSource(document: FastLDADocument, link: Link): string {
  if (link.from.scope === 'global') return `全局变量 ${link.from.key}`;
  const source = document.components[link.from.componentId];
  const name = source?.name ?? link.from.componentId;
  return `${name}.${link.from.param}`;
}

/** 供 UI 复用：`enabled` 切换（等价于删除后重建，但保留 id；首版仍走 upsert）。 */
export function withEnabled(link: Link, enabled: boolean): Link {
  return { ...link, enabled };
}
