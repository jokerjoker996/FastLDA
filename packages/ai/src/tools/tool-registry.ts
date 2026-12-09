/**
 * AI 工具注册表（04 §5.2.1 的工具 → 内核调用固定映射）
 *
 * 权限模型（04 §5.2 权限表）：
 * | 级 | 含义 | 谁能触发 |
 * |---|---|---|
 * | R0 | 只读设计上下文 | 模型（受步数上限） |
 * | R0_PRIVACY | 读取视口图像 | 用户当次同意 |
 * | W1 | 生成/丢弃预览 | 模型 |
 * | W2 | 提交预览 | **仅用户点击** |
 * | W3 | 资产写入 / 子进程 | 用户显式开启 |
 * | W4 | 文件系统写入 | 用户 |
 *
 * 两条不可绕过的规则：
 * 1. 写路径**只有一条**：`design.preview_commands` → 计划规范化 → 计划校验 → `gateway.preview`。
 *    没有"直接改文档"的工具，也没有"AI 直接提交"的工具（A29：提交不重发命令）；
 * 2. `design.apply_preview` 在 `caller === 'model'` 时**无条件拒绝**（`AI_E_PERMISSION_DENIED`）。
 */

import { AiError } from '../errors';
import { redactText } from '../redact/redactor';
import { asPreviewSession } from '../gateway-result';
import { parsePlanFromToolCall } from '../plan/plan-parser';
import { validatePlan } from '../plan/plan-validator';
import type { ParamRangePort } from '../plan/plan-validator';
import type { HarnessToolContext } from '../harness/types';
import type { CommandCatalog } from '../commands/command-catalog';
import type {
  AiContextView,
  AiPolicy,
  CommandGatewayPort,
  ComponentId,
  ContextComponent,
  DesignLookupPort,
  PreviewSessionLike,
  ToolCaller,
  ToolFieldSpec,
  ToolPermission,
  ToolSchema,
  Vec3,
} from '../types';

export interface ViewCapturePort {
  /** 只截画布区域（不含设置页），并带 camera/markers/sourceRevision（04 §5.5） */
  capture(): Promise<AiContextView>
}

type RegistryToolFieldSpec = Omit<ToolFieldSpec, 'type'> & {
  type: ToolFieldSpec['type'] | 'command[]'
}

export interface ToolDefinition {
  name: string
  permission: ToolPermission
  description: string
  fields: RegistryToolFieldSpec[]
}

export interface ToolExecutionOk {
  ok: true
  result: Record<string, unknown>
}

export interface ToolExecutionError {
  ok: false
  code: string
  message: string
}

export type ToolExecution = ToolExecutionOk | ToolExecutionError

export interface ToolRegistry {
  definitions(): ToolDefinition[]
  /** 给 `tools` 请求参数用的 JSON Schema（只含当前模式真正可调用的工具）。 */
  schemas(context?: HarnessToolContext): ToolSchema[]
  execute(caller: ToolCaller, name: string, args: Record<string, unknown>, context?: HarnessToolContext): Promise<ToolExecution>
  /** 权限查询：界面用它决定"这个按钮是不是用户才能点" */
  permissionOf(name: string): ToolPermission | null
}

export interface ToolRegistryOptions {
  lookup: DesignLookupPort
  gateway: CommandGatewayPort
  catalog: CommandCatalog
  policy: AiPolicy
  ranges?: ParamRangePort
  view?: ViewCapturePort
}

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'design.get_state',
    permission: 'R0',
    description: '读取当前设计的版本与规模摘要（只读）',
    fields: [],
  },
  {
    name: 'design.get_selection',
    permission: 'R0',
    description: '读取当前选择（命令目标的唯一依据是件号，不是像素）',
    fields: [],
  },
  {
    name: 'design.list_parts',
    permission: 'R0',
    description: '列出部件摘要（可按父级/子树/类型过滤）',
    fields: [
      { name: 'scope', type: 'string', required: false, description: 'root | selection | all' },
      { name: 'maxDepth', type: 'number', required: false, min: 0, max: 8 },
      { name: 'limit', type: 'number', required: false, min: 1, max: 200 },
    ],
  },
  {
    name: 'design.query_spatial',
    permission: 'R0',
    description: '按空间关系查询候选部件（把"这里""左侧两个"翻译成件号）',
    fields: [
      { name: 'relation', type: 'string', required: true, values: ['near', 'children', 'parent', 'siblings'] },
      { name: 'refIds', type: 'string[]', required: true, description: '参考部件件号' },
      { name: 'toleranceMm', type: 'number', required: false, min: 0, max: 100000 },
    ],
  },
  {
    name: 'design.get_available_rules',
    permission: 'R0',
    description: '读取可用布局关系及其 rule 字段（AI 只读，不自建参数名）',
    fields: [{ name: 'forTargetIds', type: 'string[]', required: false }],
  },
  {
    name: 'design.validate',
    permission: 'R0',
    description: '只读不变量检查（不写文档、不入历史）',
    fields: [
      { name: 'scope', type: 'string', required: false, values: ['all', 'selection'] },
      { name: 'checks', type: 'string[]', required: false },
    ],
  },
  {
    name: 'design.capture_view',
    permission: 'R0_PRIVACY',
    description: '截取当前视口画布（需用户当次同意；图像只作辅助理解，不作正确性判定）',
    fields: [{ name: 'includeImage', type: 'boolean', required: false }],
  },
  {
    name: 'design.preview_commands',
    permission: 'W1',
    description:
      '提交一批设计命令生成预览（唯一写路径）。命令 type 必须是 <域>.<动作> 注册表键，不得是 design.*',
    fields: [
      { name: 'intent', type: 'string', required: true },
      { name: 'commands', type: 'command[]', required: true, description: 'DesignCommand[]（不含 id/transactionId）' },
      { name: 'assumptions', type: 'string[]', required: false },
      { name: 'needsUserConfirm', type: 'string[]', required: false },
    ],
  },
  {
    name: 'design.apply_preview',
    permission: 'W2',
    description: '接受预览并提交（**只有用户点击才允许**；模型调用一律被拒绝）',
    fields: [
      { name: 'previewId', type: 'string', required: true },
      { name: 'expectedRevision', type: 'number', required: true, min: 0 },
    ],
  },
  {
    name: 'design.reject_preview',
    permission: 'W1',
    description: '丢弃预览（不进历史、不改文档）',
    fields: [{ name: 'previewId', type: 'string', required: true }],
  },
];

function definitionOf(name: string): ToolDefinition | null {
  return DEFINITIONS.find((definition) => definition.name === name) ?? null;
}

function fieldSpecToJson(spec: RegistryToolFieldSpec): Record<string, unknown> {
  const base: Record<string, unknown> =
    spec.type === 'command[]'
      ? {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              type: { type: 'string' },
              payload: { type: 'object', additionalProperties: true },
              rationale: { type: 'string' },
            },
            required: ['type', 'payload'],
          },
        }
      : spec.type === 'string[]'
        ? { type: 'array', items: { type: 'string' } }
        : spec.type === 'object'
          ? { type: 'object' }
          : { type: spec.type };
  if (spec.description !== undefined) base.description = spec.description;
  if (spec.type === 'number') {
    if (spec.min !== undefined) base.minimum = spec.min;
    if (spec.max !== undefined) base.maximum = spec.max;
  }
  if (spec.values !== undefined && spec.type === 'string') base.enum = spec.values;
  return base;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positionOf(component: ContextComponent): Vec3 {
  const [x, y, z] = component.frame.position;
  return [x ?? 0, y ?? 0, z ?? 0];
}

function distance(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function createToolRegistry(options: ToolRegistryOptions): ToolRegistry {
  function schemas(context?: HarnessToolContext): ToolSchema[] {
    return DEFINITIONS.filter((definition) => {
      if (definition.permission !== 'R0' && definition.permission !== 'W1') return false
      if (context?.mode === 'plan' && definition.permission !== 'R0') return false
      if (context?.enabledTools && !context.enabledTools.includes(definition.name)) return false
      return true
    }).map(
      (definition) => {
        const properties: Record<string, unknown> = {};
        for (const field of definition.fields) properties[field.name] = fieldSpecToJson(field);
        return {
          type: 'function',
          function: {
            name: definition.name,
            description: definition.description,
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties,
              required: definition.fields.filter((field) => field.required).map((field) => field.name),
            },
          },
        };
      },
    );
  }

  async function execute(
    caller: ToolCaller,
    name: string,
    args: Record<string, unknown>,
    context?: HarnessToolContext,
  ): Promise<ToolExecution> {
    const definition = definitionOf(name);
    if (definition === null) {
      return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: `未知工具：${redactText(name, 64)}` };
    }
    if (context?.mode === 'plan' && definition.permission !== 'R0') {
      return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: '计划模式为强制只读，不能执行修改工具' }
    }
    if (context?.enabledTools && !context.enabledTools.includes(name)) {
      return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: `工具已停用：${name}` }
    }
    if (caller === 'model' && (definition.permission === 'W2' || definition.permission === 'W3' || definition.permission === 'W4')) {
      // 04 §5.2：W2 只允许用户点击；W3/W4 只允许用户
      return {
        ok: false,
        code: 'AI_E_PERMISSION_DENIED',
        message: `${name} 需要用户确认，模型不得自行调用`,
      };
    }
    if (definition.permission === 'R0_PRIVACY' && !options.policy.allowImageSending) {
      return {
        ok: false,
        code: 'AI_E_IMAGE_NOT_ALLOWED',
        message: '图像发送已关闭：请在设置中允许，并在本次回合明确同意',
      };
    }

    try {
      switch (name) {
        case 'design.get_state':
          return { ok: true, result: readState(options.lookup) };
        case 'design.get_selection':
          return { ok: true, result: { selection: options.lookup.getSelection() } };
        case 'design.list_parts':
          return { ok: true, result: listParts(options.lookup, args) };
        case 'design.query_spatial':
          return { ok: true, result: querySpatial(options.lookup, args) };
        case 'design.get_available_rules':
          return { ok: true, result: { availableRules: options.lookup.listAvailableRules() } };
        case 'design.validate': {
          // `design.validate` 要给出 `ok`，而内核 `bus.validate()` **只返回非阻断警告**，
          // 悬空链接/环/翼面模式冲突的文档可能"零警告但不合法"。因此三级取数（都不写文档、不进历史）：
          //   ① validateDocument(doc) —— 权威（含 I1..I16 编号与 ErrorCode）；
          //   ② violations() + validate() —— 自行计算，口径必须与内核**完全一致**：
          //      `ok = violations.length === 0`；warnings 只作非阻断提示（`hasWarnings` 单独表达）；
          //   ③ 两者都没有 —— 只回警告，并**明确声明 ok 不可判定**，绝不谎报 ok:true。
          // ②的口径若写成"violations 与 warnings 都为空"，会让"合法但有未绑定安装点提示"的设计
          // 在没接 validateDocument 时返回 ok:false，与权威路径冲突（核心契约 2026-11 指出）。
          const document = options.lookup.validateDocument?.();
          if (document !== undefined) {
            return {
              ok: true,
              result: {
                ok: document.ok,
                violations: document.violations,
                warnings: document.warnings,
                hasWarnings: document.warnings.length > 0,
                source: 'validateDocument',
              },
            };
          }

          const warnings = options.lookup.validate(scopeFrom(args, options.lookup));
          const violations = options.lookup.violations?.();
          if (violations !== undefined) {
            return {
              ok: true,
              result: {
                // 与内核一致：ok 只由不变量违例决定；warnings 不影响合法性
                ok: violations.length === 0,
                violations,
                warnings,
                hasWarnings: warnings.length > 0,
                source: 'violations+warnings',
              },
            };
          }

          return {
            ok: true,
            result: {
              warnings,
              hasWarnings: warnings.length > 0,
              okDeterminable: false,
              note: '内核未提供不变量检查端口（validateDocument/violations）：只能返回非阻断警告，ok 无法判定',
            },
          };
        }
        case 'design.capture_view': {
          if (options.view === undefined) {
            return { ok: false, code: 'AI_E_IMAGE_NOT_ALLOWED', message: '当前没有可用的视口截图服务' };
          }
          const view = await options.view.capture();
          return {
            ok: true,
            result: {
              included: view.included,
              sourceRevision: view.sourceRevision ?? options.lookup.getRevision(),
              camera: view.camera,
              markers: view.markers,
              image: view.image === undefined ? null : { mime: view.image.mime, width: view.image.width, height: view.image.height, bytes: view.image.bytes },
            },
          };
        }
        case 'design.preview_commands':
          return await previewCommands(options, args);
        case 'design.apply_preview':
          return await applyPreview(options, args);
        case 'design.reject_preview':
          return await rejectPreview(options, args);
        default:
          return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: `未实现的工具：${name}` };
      }
    } catch (error) {
      return {
        ok: false,
        code: error instanceof AiError ? error.code : 'AI_E_SERVER',
        message: redactText(error instanceof Error ? error.message : String(error), 300),
      };
    }
  }

  return {
    definitions: () => DEFINITIONS.slice(),
    schemas,
    execute,
    permissionOf: (name) => definitionOf(name)?.permission ?? null,
  };
}

/* ────────────────────────── 只读工具实现 ────────────────────────── */

function readState(lookup: DesignLookupPort): Record<string, unknown> {
  const components = lookup.listComponents();
  const byType: Record<string, number> = {};
  for (const component of components) {
    byType[component.type] = (byType[component.type] ?? 0) + 1;
  }
  return {
    revision: lookup.getRevision(),
    componentCount: components.length,
    byType,
    relationCount: lookup.listRelations().length,
    selection: lookup.getSelection(),
  };
}

function listParts(lookup: DesignLookupPort, args: Record<string, unknown>): Record<string, unknown> {
  const scope = typeof args.scope === 'string' ? args.scope : 'root';
  const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(200, Math.trunc(args.limit))) : 80;
  const all = lookup.listComponents();
  const byId = new Map<ComponentId, ContextComponent>(all.map((component) => [component.id, component]));

  let selected: ContextComponent[];
  if (scope === 'selection') {
    selected = lookup.getSelection().map((id) => byId.get(id)).filter((c): c is ContextComponent => c !== undefined);
  } else if (scope === 'all') {
    selected = all;
  } else {
    selected = all.filter((component) => component.parentId === null);
  }

  return {
    revision: lookup.getRevision(),
    scope,
    parts: selected.slice(0, limit).map((component) => ({
      id: component.id,
      type: component.type,
      role: component.role,
      name: component.name,
      parentId: component.parentId,
      position: component.frame.position,
      rotationDeg: component.frame.rotationDeg,
      assetId: component.assetId,
    })),
    truncated: selected.length > limit,
  };
}

function querySpatial(lookup: DesignLookupPort, args: Record<string, unknown>): Record<string, unknown> {
  const relation = typeof args.relation === 'string' ? args.relation : 'near';
  const refIds = Array.isArray(args.refIds) ? args.refIds.filter((id): id is string => typeof id === 'string') : [];
  const toleranceMm = typeof args.toleranceMm === 'number' ? args.toleranceMm : undefined;
  const all = lookup.listComponents();
  const byId = new Map<ComponentId, ContextComponent>(all.map((component) => [component.id, component]));
  const refs = refIds.map((id) => byId.get(id)).filter((c): c is ContextComponent => c !== undefined);

  if (refs.length === 0) {
    return { revision: lookup.getRevision(), relation, candidates: [], note: 'refIds 中没有存在的部件' };
  }

  const refSet = new Set(refs.map((ref) => ref.id));
  const candidates: { id: string; name: string; type: string; distanceMm: number | null; reason: string }[] = [];

  if (relation === 'children') {
    for (const ref of refs) {
      for (const component of all) {
        if (component.parentId === ref.id) {
          candidates.push({ id: component.id, name: component.name, type: component.type, distanceMm: null, reason: `child of ${ref.id}` });
        }
      }
    }
  } else if (relation === 'parent') {
    for (const ref of refs) {
      const parent = ref.parentId === null ? null : byId.get(ref.parentId);
      if (parent !== undefined && parent !== null) {
        candidates.push({ id: parent.id, name: parent.name, type: parent.type, distanceMm: null, reason: `parent of ${ref.id}` });
      }
    }
  } else if (relation === 'siblings') {
    for (const ref of refs) {
      for (const component of all) {
        if (component.parentId === ref.parentId && !refSet.has(component.id)) {
          candidates.push({ id: component.id, name: component.name, type: component.type, distanceMm: null, reason: `sibling of ${ref.id}` });
        }
      }
    }
  } else {
    // near：按几何中心距离排序（mm），可选容差过滤
    const scored: { component: ContextComponent; d: number }[] = [];
    for (const component of all) {
      if (refSet.has(component.id)) continue;
      let best = Number.POSITIVE_INFINITY;
      for (const ref of refs) {
        best = Math.min(best, distance(positionOf(component), positionOf(ref)));
      }
      if (toleranceMm !== undefined && best > toleranceMm) continue;
      scored.push({ component, d: best });
    }
    scored.sort((a, b) => a.d - b.d);
    for (const entry of scored.slice(0, 20)) {
      candidates.push({
        id: entry.component.id,
        name: entry.component.name,
        type: entry.component.type,
        distanceMm: Math.round(entry.d),
        reason: 'nearest by mm distance',
      });
    }
  }

  return {
    revision: lookup.getRevision(),
    relation,
    refIds,
    candidates: candidates.slice(0, 40),
    note: '命令目标必须使用这里的件号（id），不得使用像素坐标',
  };
}

function scopeFrom(args: Record<string, unknown>, lookup: DesignLookupPort): { componentIds?: ComponentId[] } | undefined {
  if (args.scope === 'selection') {
    return { componentIds: lookup.getSelection() };
  }
  return undefined;
}

/* ────────────────────────── 写路径：预览 / 提交 / 丢弃 ────────────────────────── */

async function previewCommands(
  options: ToolRegistryOptions,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
  const revision = options.lookup.getRevision();
  const parsed = parsePlanFromToolCall(
    'design.preview_commands',
    JSON.stringify(args),
    revision,
  );
  if (parsed === null) {
    return { ok: false, code: 'AI_E_PLAN_INVALID', message: '没有可预览的命令' };
  }

  const validation = validatePlan(parsed.plan, {
    revision,
    reportedRevision: revision,
    lookup: options.lookup,
    catalog: options.catalog,
    policy: options.policy,
    ...(options.ranges === undefined ? {} : { ranges: options.ranges }),
  });

  if (!validation.ok) {
    return {
      ok: false,
      code: 'AI_E_PLAN_INVALID',
      message: validation.issues
        .filter((issue) => issue.severity === 'error')
        .map((issue) => `${issue.code}: ${issue.message}`)
        .slice(0, 5)
        .join(' | '),
    };
  }

  if (validation.commands.length === 0) {
    return { ok: true, result: { previewId: null, note: '计划没有命令，未生成预览' } };
  }

  // 内核失败时**返回** CommandResult 而不抛异常 → 统一在这里解包（失败抛 AiError，带 kernelCode/conflict）
  const session: PreviewSessionLike = asPreviewSession(
    await options.gateway.preview(validation.commands, {
      source: 'ai',
      baseRevision: revision,
      label: parsed.plan.intent,
    }),
    '内核拒绝生成预览',
  );

  // 只回传"预览摘要"给模型：命令副本不给回去（省 token），提交时内核会重放自己那份（A29）
  return {
    ok: true,
    result: {
      previewId: session.id,
      baseRevision: session.baseRevision,
      affectedIds: session.affectedIds,
      warnings: session.warnings,
      diff: session.diff.slice(0, 40),
      note: '预览已生成，等待用户点击接受；模型不得自行提交',
    },
  };
}

async function applyPreview(options: ToolRegistryOptions, args: Record<string, unknown>): Promise<ToolExecution> {
  const previewId = typeof args.previewId === 'string' ? args.previewId : '';
  const expectedRevision = typeof args.expectedRevision === 'number' ? args.expectedRevision : -1;
  if (previewId.length === 0 || expectedRevision < 0) {
    return { ok: false, code: 'E_SCHEMA', message: 'previewId 与 expectedRevision 必填' };
  }
  const result = await options.gateway.applyPreview(previewId, expectedRevision);
  if (!result.ok) {
    return {
      ok: false,
      code: result.error?.code ?? 'E_INTERNAL',
      message: result.error?.message ?? '提交失败',
    };
  }
  return {
    ok: true,
    result: {
      revision: result.revision,
      transactionId: result.transactionId,
      affectedIds: result.affectedIds,
      warnings: result.warnings,
    },
  };
}

async function rejectPreview(options: ToolRegistryOptions, args: Record<string, unknown>): Promise<ToolExecution> {
  const previewId = typeof args.previewId === 'string' ? args.previewId : '';
  if (previewId.length === 0) {
    return { ok: false, code: 'E_SCHEMA', message: 'previewId 必填' };
  }
  await options.gateway.rejectPreview(previewId);
  return { ok: true, result: { rejected: true } };
}

/** 供上层判断"参数是不是对象"（工具通道入参校验） */
export function isToolArgs(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}
