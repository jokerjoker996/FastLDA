/**
 * 计划校验器（04 §4.4 阶段 C 的六步；01 §5.6.1 的硬约束）
 *
 * 六步顺序固定（前一步失败就不再往下走该命令）：
 * 1. **schema 校验**：计划形状、必填字段、类型（`AI_E_PLAN_INVALID` / `E_SCHEMA`）；
 * 2. **命名空间与白名单**：`type` 必须是注册表键；`design.*` / `parts.*` 一律 `E_UNKNOWN_COMMAND`（A26）；
 * 3. **引用校验**：`componentId` / `memberIds` / `relationId` / `linkId` / `sid` 必须存在（A12）；
 * 4. **类型与单位校验**：数值有限、`scale` 必须等比、`cascade` 必须显式、翼面模式互斥；
 * 5. **范围校验**：尺寸类参数必须 > 0；模板范围由 `ParamRangePort` 注入（AI 不硬编码数值）；
 * 6. **权限校验**：W3/P1 命令默认禁止；超过单计划命令条数上限即拒绝。
 *
 * 干跑（在 shadow doc 上执行并收集 warnings）不在这里做——它由内核 `preview` 负责（04 §4.4 第 6 步），
 * 因为"第二套干跑实现"必然与内核分叉。
 */

import { AiError } from '../errors';
import { isPositiveParamName } from '../commands/command-catalog';
import type { CommandCatalog, CommandSpecSummary } from '../commands/command-catalog';
import type {
  AiPlan,
  AiPlanIssue,
  AiPolicy,
  DesignCommand,
  DesignLookupPort,
  Vec3,
} from '../types';

/** 参数取值范围来源（由 02-部件几何 的模板元数据注入；AI 侧不硬编码 min/max） */
export interface ParamRangePort {
  getRange(componentType: string, param: string): { min?: number; max?: number } | null
}

export interface ValidatePlanContext {
  /** 当前文档 revision */
  revision: number
  /** 模型自报的 revision（用于过期判定；AI 不得自行改 baseRevision，01 §5.6.1 答复 3） */
  reportedRevision: number
  lookup: DesignLookupPort
  catalog: CommandCatalog
  policy: AiPolicy
  ranges?: ParamRangePort
}

export interface PlanValidationResult {
  ok: boolean
  issues: AiPlanIssue[]
  commands: DesignCommand[]
  /** 是否有"必须重读上下文"的问题（计划基于旧 revision） */
  mustRereadContext: boolean
}

const ALLOWED_RELATION_KINDS = ['mirror', 'array', 'coaxial', 'tilt'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) return null;
    out.push(item.trim());
  }
  return out;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isVec3(value: unknown): value is Vec3 {
  if (!Array.isArray(value) || value.length !== 3) return false;
  return value.every((item) => isFiniteNumber(item));
}

/**
 * 校验并返回可直接交给 `CommandGatewayPort.preview` 的命令数组。
 */
export function validatePlan(plan: AiPlan, ctx: ValidatePlanContext): PlanValidationResult {
  const issues: AiPlanIssue[] = [];
  const push = (
    code: AiPlanIssue['code'],
    message: string,
    refs?: AiPlanIssue['refs'],
    severity: AiPlanIssue['severity'] = 'error',
  ): void => {
    issues.push({ code, message, severity, ...(refs === undefined ? {} : { refs }) });
  };

  let mustRereadContext = false;

  // ── 步骤 0：版本过期（最先生效，避免在错版本上做任何判断）
  if (ctx.reportedRevision !== ctx.revision) {
    mustRereadContext = true;
    push(
      'AI_E_PLAN_INVALID',
      `计划基于 revision ${ctx.reportedRevision}，当前已是 ${ctx.revision}：设计已变化，必须重读上下文后重新生成（不得自行改写 baseRevision）`,
    );
    return { ok: false, issues, commands: [], mustRereadContext };
  }

  // ── 步骤 1：数量与规模
  if (plan.commands.length > ctx.policy.maxCommandsPerPlan) {
    push(
      'AI_E_PLAN_INVALID',
      `一次修改最多 ${ctx.policy.maxCommandsPerPlan} 条命令（本次 ${plan.commands.length} 条）；拆成多次会让用户一次撤销回不到修改前`,
    );
    return { ok: false, issues, commands: [], mustRereadContext };
  }

  const createdClientIds = new Set<string>();
  const commands: DesignCommand[] = [];

  plan.commands.forEach((command, index) => {
    const refs: AiPlanIssue['refs'] = { commandIndex: index, commandType: command.type };
    const payload = command.payload;

    // ── 步骤 2：命名空间与注册表白名单
    if (command.type.startsWith('design.') || command.type.startsWith('parts.')) {
      push(
        'E_UNKNOWN_COMMAND',
        `命令 type 不能是工具名（${command.type}）：design.* / parts.* 属工具层，命令必须是 <域>.<动作> 的注册表键`,
        refs,
      );
      return;
    }
    const catalogSpec = ctx.catalog.get(command.type);
    if (catalogSpec === null) {
      push('E_UNKNOWN_COMMAND', `命令 type 不在注册表内：${command.type}`, refs);
      return;
    }

    // ── 步骤 1（续）：必填字段
    const missing = catalogSpec.requires.filter((field) => payload[field] === undefined);
    if (missing.length > 0) {
      push('E_SCHEMA', `缺少必填字段：${missing.join(', ')}`, refs);
      return;
    }

    // ── 步骤 5：权限（在引用校验前判，避免把"越权"报成"引用不存在"）
    const permissionIssue = checkPermission(catalogSpec, ctx.policy);
    if (permissionIssue !== null) {
      push('AI_E_PERMISSION_DENIED', permissionIssue, refs);
      return;
    }

    // ── 步骤 3：引用校验（部件 / 关系 / 链接）
    if (!checkComponentRefs(catalogSpec, payload, ctx.lookup, push, refs, createdClientIds)) return;
    if (!checkRelationRefs(catalogSpec, payload, ctx.lookup, push, refs)) return;
    if (!checkLinkRefs(catalogSpec, payload, ctx.lookup, push, refs)) return;

    // ── 步骤 4 + 5：类型、单位、范围
    if (!checkPayloadSemantics(command, catalogSpec, ctx, push, refs)) return;

    // 记录新建设部件的 clientId（同事务内不得被引用，见 04 §5.3 待确认项）
    if (command.type === 'component.create') {
      const clientId = readString(payload.clientId);
      if (clientId !== null) createdClientIds.add(clientId);
    }

    commands.push(command);
  });

  const hasError = issues.some((issue) => issue.severity === 'error');
  return { ok: !hasError, issues, commands: hasError ? [] : commands, mustRereadContext };
}

function checkPermission(spec: CommandSpecSummary, policy: AiPolicy): string | null {
  // 受控派生更新由几何桥和候选验收共同构造，不能由模型直接伪造网格。
  if (spec.permission === 'W2') return `${spec.type} 是受控派生事务，模型不得直接构造或替换网格；请调用 design.rebuild_fairing`;
  if (policy.deniedCommandTypes.includes(spec.type)) {
    return `${spec.type} 在 AI 侧被禁止（deniedCommandTypes）`;
  }
  if (policy.allowedCommandTypes !== null && !policy.allowedCommandTypes.includes(spec.type)) {
    return `${spec.type} 不在本次允许的命令白名单内`;
  }
  if (!spec.aiDefaultAllowed && !policy.allowAssetWrite) {
    return `${spec.type} 属资产写入/模板初始化（W3 或 P1），AI 默认不可执行；需要用户显式开启`;
  }
  return null;
}

function checkComponentRefs(
  spec: CommandSpecSummary,
  payload: Record<string, unknown>,
  lookup: DesignLookupPort,
  push: (code: AiPlanIssue['code'], message: string, refs?: AiPlanIssue['refs'], severity?: AiPlanIssue['severity']) => void,
  refs: AiPlanIssue['refs'],
  createdClientIds: Set<string>,
): boolean {
  let ok = true;

  const checkOne = (id: string, field: string): void => {
    if (createdClientIds.has(id)) {
      push(
        'AI_E_VALIDATION_FAILED',
        `${field} 引用了同一事务内新建的部件（clientId=${id}）：首版不允许单事务内引用自建部件，请分两次预览（先建后改）`,
        refs,
      );
      ok = false;
      return;
    }
    if (lookup.getComponent(id) === null) {
      push('E_UNKNOWN_COMPONENT', `${field} 引用的部件不存在：${id}`, { ...refs, componentId: id });
      ok = false;
    }
  };

  for (const ref of spec.componentRefs) {
    const value = payload[ref.field];
    if (value === undefined || value === null) {
      // `parentId: null` 是合法的（顶层部件）
      if (ref.field === 'parentId') continue;
      push('E_SCHEMA', `缺少 ${ref.field}`, refs);
      ok = false;
      continue;
    }
    if (ref.many) {
      const ids = readStringArray(value);
      if (ids === null) {
        push('E_SCHEMA', `${ref.field} 必须是非空字符串数组`, refs);
        ok = false;
        continue;
      }
      for (const id of ids) checkOne(id, ref.field);
    } else {
      const id = readString(value);
      if (id === null) {
        push('E_SCHEMA', `${ref.field} 必须是非空字符串`, refs);
        ok = false;
        continue;
      }
      checkOne(id, ref.field);
    }
  }

  // component.set_params 的 items[]
  if (spec.type === 'component.set_params') {
    const items = payload.items;
    if (!Array.isArray(items) || items.length === 0) {
      push('E_SCHEMA', 'items 必须是非空数组', refs);
      return false;
    }
    for (const item of items) {
      if (!isRecord(item)) {
        push('E_SCHEMA', 'items 的每一项必须是对象', refs);
        ok = false;
        continue;
      }
      const id = readString(item.componentId);
      if (id === null) {
        push('E_SCHEMA', 'items[].componentId 必填', refs);
        ok = false;
        continue;
      }
      checkOne(id, 'items[].componentId');
    }
  }

  return ok;
}

function checkRelationRefs(
  spec: CommandSpecSummary,
  payload: Record<string, unknown>,
  lookup: DesignLookupPort,
  push: (code: AiPlanIssue['code'], message: string, refs?: AiPlanIssue['refs'], severity?: AiPlanIssue['severity']) => void,
  refs: AiPlanIssue['refs'],
): boolean {
  let ok = true;
  for (const ref of spec.relationRefs) {
    const value = readString(payload[ref.field]);
    if (value === null) {
      push('E_SCHEMA', `${ref.field} 必填`, refs);
      ok = false;
      continue;
    }
    if (lookup.getRelation(value) === null) {
      push('E_INVALID_PARAM', `布局关系不存在：${value}`, { ...refs, relationId: value });
      ok = false;
    }
  }
  return ok;
}

function checkLinkRefs(
  spec: CommandSpecSummary,
  payload: Record<string, unknown>,
  lookup: DesignLookupPort,
  push: (code: AiPlanIssue['code'], message: string, refs?: AiPlanIssue['refs'], severity?: AiPlanIssue['severity']) => void,
  refs: AiPlanIssue['refs'],
): boolean {
  let ok = true;
  for (const ref of spec.linkRefs) {
    const value = readString(payload[ref.field]);
    if (value === null) {
      push('E_SCHEMA', `${ref.field} 必填`, refs);
      ok = false;
      continue;
    }
    if (lookup.getLink(value) === null) {
      push('E_INVALID_PARAM', `参数链接不存在：${value}`, { ...refs, linkId: value });
      ok = false;
    }
  }
  return ok;
}

function checkPayloadSemantics(
  command: DesignCommand,
  spec: CommandSpecSummary,
  ctx: ValidatePlanContext,
  push: (code: AiPlanIssue['code'], message: string, refs?: AiPlanIssue['refs'], severity?: AiPlanIssue['severity']) => void,
  refs: AiPlanIssue['refs'],
): boolean {
  const payload = command.payload;
  let ok = true;

  // 尺寸类直属字段必须 > 0
  for (const field of spec.positiveFields) {
    const value = payload[field];
    if (value === undefined) continue;
    if (!isFiniteNumber(value) || value <= 0) {
      push('E_INVALID_PARAM', `${field} 必须是大于 0 的有限数值`, refs);
      ok = false;
    }
  }

  switch (command.type) {
    case 'component.set_frame': {
      const frame = payload.frame;
      if (!isRecord(frame)) {
        push('E_SCHEMA', 'frame 必须是对象', refs);
        return false;
      }
      if (frame.position !== undefined && !isVec3(frame.position)) {
        push('E_INVALID_PARAM', 'frame.position 必须是三个有限数值（mm）', refs);
        ok = false;
      }
      if (frame.rotationDeg !== undefined) {
        if (!isVec3(frame.rotationDeg)) {
          push('E_INVALID_PARAM', 'frame.rotationDeg 必须是三个有限数值（deg）', refs);
          ok = false;
        } else {
          for (const angle of frame.rotationDeg as Vec3) {
            if (Math.abs(angle) > 3600) {
              push('E_INVALID_PARAM', 'frame.rotationDeg 单轴绝对值不应超过 3600 度', refs);
              ok = false;
              break;
            }
          }
        }
      }
      if (frame.scale !== undefined) {
        if (!isVec3(frame.scale)) {
          push('E_INVALID_PARAM', 'frame.scale 必须是三个有限数值', refs);
          ok = false;
        } else {
          const [sx, sy, sz] = frame.scale as Vec3;
          if (sx <= 0 || sy <= 0 || sz <= 0) {
            push('E_INVALID_PARAM', 'frame.scale 必须为正', refs);
            ok = false;
          } else if (sx !== sy || sy !== sz) {
            push('E_SCALE_NOT_UNIFORM', 'frame.scale 只允许等比（三分量必须相等）', refs);
            ok = false;
          }
        }
      }
      break;
    }

    case 'component.set_param':
    case 'component.set_params': {
      const entries =
        command.type === 'component.set_param'
          ? [
              {
                componentId: readString(payload.componentId),
                param: readString(payload.param),
                value: payload.value,
                force: payload.force === true,
              },
            ]
          : (payload.items as unknown[]).map((item) => {
              const record = isRecord(item) ? item : {};
              return {
                componentId: readString(record.componentId),
                param: readString(record.param),
                value: record.value,
                force: record.force === true,
              };
            });

      for (const entry of entries) {
        if (entry.param === null || entry.componentId === null) continue; // 引用校验已报
        const component = ctx.lookup.getComponent(entry.componentId);
        if (component === null) continue;

        if (!isParamValue(entry.value)) {
          push('E_INVALID_PARAM', `参数 ${entry.param} 的值必须是合法 JSON（数值有限；截面允许对象数组）`, refs);
          ok = false;
          continue;
        }

        if (typeof entry.value === 'number') {
          if (!Number.isFinite(entry.value)) {
            push('E_INVALID_PARAM', `参数 ${entry.param} 的值不是有限数值`, { ...refs, param: entry.param });
            ok = false;
            continue;
          }
          if (isPositiveParamName(entry.param) && entry.value <= 0) {
            push('E_INVALID_PARAM', `参数 ${entry.param} 必须大于 0（收到 ${entry.value}）`, {
              ...refs,
              param: entry.param,
            });
            ok = false;
            continue;
          }
          const range = ctx.ranges?.getRange(component.type, entry.param) ?? null;
          if (range !== null) {
            if (range.min !== undefined && entry.value < range.min) {
              push('E_INVALID_PARAM', `参数 ${entry.param} 小于下限 ${range.min}`, { ...refs, param: entry.param });
              ok = false;
              continue;
            }
            if (range.max !== undefined && entry.value > range.max) {
              push('E_INVALID_PARAM', `参数 ${entry.param} 超过上限 ${range.max}`, { ...refs, param: entry.param });
              ok = false;
              continue;
            }
          }
        }

        // 被 link 控制的参数：必须显式 force 或先断开链接（01 §6.2 第 6 条）
        if (component.paramSources?.[entry.param] === 'link' && !entry.force) {
          push(
            'E_INVALID_PARAM',
            `参数 ${entry.param} 受参数链接控制：需要 force:true 或先用 link.remove 断开`,
            { ...refs, param: entry.param },
          );
          ok = false;
        }
      }
      break;
    }

    case 'component.delete': {
      const cascade = payload.cascade;
      if (cascade !== 'error' && cascade !== 'subtree') {
        push('E_SCHEMA', "cascade 必须显式给出 'error' 或 'subtree'（不得依赖默认值）", refs);
        ok = false;
      }
      break;
    }

    case 'relation.upsert': {
      const kind = payload.kind;
      if (typeof kind !== 'string' || !(ALLOWED_RELATION_KINDS as readonly string[]).includes(kind)) {
        push('E_INVALID_PARAM', `kind 必须是 ${ALLOWED_RELATION_KINDS.join('|')}`, refs);
        ok = false;
        break;
      }
      const members = readStringArray(payload.memberIds);
      if (members === null) {
        push('E_SCHEMA', 'memberIds 必须是非空字符串数组', refs);
        ok = false;
        break;
      }
      if ((kind === 'mirror' || kind === 'coaxial') && members.length !== 2) {
        push('E_RELATION_MEMBER_MISSING', `${kind} 关系必须恰好 2 个成员（收到 ${members.length}）`, refs);
        ok = false;
      }
      if (kind === 'tilt') {
        const rule = payload.rule;
        if (isRecord(rule) && rule.tiltAngleDeg !== undefined) {
          const angle = rule.tiltAngleDeg;
          if (!isFiniteNumber(angle)) {
            push('E_INVALID_PARAM', 'rule.tiltAngleDeg 必须是有限数值（deg）', refs);
            ok = false;
          } else if (isRecord(rule)) {
            const min = rule.minDeg;
            const max = rule.maxDeg;
            if (isFiniteNumber(min) && angle < min) {
              push('E_INVALID_PARAM', `tiltAngleDeg 小于限位 ${min}`, refs);
              ok = false;
            } else if (isFiniteNumber(max) && angle > max) {
              push('E_INVALID_PARAM', `tiltAngleDeg 超过限位 ${max}`, refs);
              ok = false;
            }
          }
        }
      }
      break;
    }

    case 'wing.set_mode': {
      const mode = payload.mode;
      if (mode !== 'template' && mode !== 'sections') {
        push('E_SCHEMA', "mode 必须是 'template' 或 'sections'", refs);
        ok = false;
        break;
      }
      const componentId = readString(payload.componentId);
      const component = componentId === null ? null : ctx.lookup.getComponent(componentId);
      if (component !== null && mode === 'template' && component.params['wingMode'] === 'sections') {
        if (payload.confirmDiscardEdits !== true) {
          push(
            'E_WING_MODE_CONFIRM',
            '从截面模式退回模板会丢弃手改截面：必须带 confirmDiscardEdits:true（并提醒用户确认）',
            refs,
          );
          ok = false;
        }
      }
      break;
    }

    case 'wing.update_section':
    case 'wing.remove_section': {
      const componentId = readString(payload.componentId);
      const sid = readString(payload.sid);
      const component = componentId === null ? null : ctx.lookup.getComponent(componentId);
      if (component !== null && sid !== null) {
        const sections = component.params['sections'];
        const exists =
          Array.isArray(sections) &&
          sections.some((section) => isRecord(section) && section.sid === sid);
        if (!exists) {
          push('E_INVALID_PARAM', `截面不存在：${sid}`, refs);
          ok = false;
        }
      }
      break;
    }

    case 'link.upsert': {
      const to = payload.to;
      if (!isRecord(to) || readString(to.componentId) === null || readString(to.param) === null) {
        push('E_SCHEMA', 'to 必须是 { componentId, param }', refs);
        ok = false;
        break;
      }
      const targetId = readString(to.componentId);
      if (targetId !== null && ctx.lookup.getComponent(targetId) === null) {
        push('E_UNKNOWN_COMPONENT', `link.to.componentId 引用的部件不存在：${targetId}`, {
          ...refs,
          componentId: targetId,
        });
        ok = false;
      }
      const from = payload.from;
      if (!isRecord(from)) {
        push('E_SCHEMA', "from 必须是 { scope: 'global'|'component', ... }", refs);
        ok = false;
      } else if (from.scope === 'component') {
        const fromId = readString(from.componentId);
        if (fromId === null || ctx.lookup.getComponent(fromId) === null) {
          push('E_UNKNOWN_COMPONENT', `link.from.componentId 引用的部件不存在：${fromId ?? '(空)'}`, {
            ...refs,
            componentId: fromId ?? undefined,
          });
          ok = false;
        }
      } else if (from.scope !== 'global') {
        push('E_SCHEMA', "link.from.scope 必须是 'global' 或 'component'", refs);
        ok = false;
      }
      break;
    }

    default:
      break;
  }

  return ok;
}

function isParamValue(value: unknown): boolean {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isParamValue);
  if (!isRecord(value)) return false;
  // 与核心命令的 JSON 参数契约一致：对象数组承载截面；禁止原型污染键和非有限数。
  return Object.entries(value).every(([key, item]) => key !== '__proto__' && key !== 'prototype' && key !== 'constructor' && isParamValue(item));
}

/** 便捷包装：校验失败抛 `AI_E_PLAN_INVALID`（把第一条错误放进消息，供上层降级提示） */
export function requireValidPlan(plan: AiPlan, ctx: ValidatePlanContext): DesignCommand[] {
  const result = validatePlan(plan, ctx);
  if (!result.ok) {
    const first = result.issues.find((issue) => issue.severity === 'error');
    throw new AiError('AI_E_PLAN_INVALID', first ? `${first.code}: ${first.message}` : '计划未通过校验');
  }
  return result.commands;
}
