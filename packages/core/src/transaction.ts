/**
 * 事务内核（01 §5.5 / §6.3 / §6.9）。
 *
 * `applyCommands` 是**纯函数主入口**：无 I/O、无时钟、无随机、不修改入参（DT1），
 * 同一输入必得同一输出（DT2）；`CommandBus` 只是它的有状态包装。
 *
 * 执行顺序**本身就是契约**（01 §6.3），不得调整：
 * 1. 版本守卫（`baseRevision`）→ `E_REVISION_CONFLICT`
 * 2. 命令级校验（结构 + 注册表 + 事务不变量 T1/T2）
 * 3. 逐条 `validate`（只读预检，致命即失败、非致命记 warning）
 * 4. 在**深拷贝**上按数组顺序 `apply`（任一抛错 → 整体放弃，`revision` 不变）
 * 5. 关系派生 → 链接求解 → `rootOrder` 归位 → **不变量检查**（I1–I16）
 * 6. 提交：`revision + 1`（**补丁不含 revision**，见下）、汇总 `affectedIds`
 *
 * 关于 `revision` 与补丁的关系（与 01 §5.2 D9、§6.9 DT3 同时对齐）：
 * - 一次成功且有内容改动的事务，`patches` 里**包含**一条 `replace /revision`，因此
 *   `applyPatches(doc, patches)` 与返回的 `document` **逐字段深等**（DT3 字面成立），
 *   `applyPatches(next, inversePatches)` 精确回到原文档（含 revision）；
 * - 但"撤销/重做不得倒退 revision"（D9：版本号只增不减，否则版本守卫可被撤销绕过）由
 *   `CommandBus` 保证：它在应用历史补丁前过滤掉 `revision` 项，再把 `revision` 单调 +1
 *   （见 `bus.ts` 的 `withoutRevisionOps`）。补丁本身仍是完整的逆/正向状态描述，可审计。
 */
import type {
  ApplyOptions,
  ApplyResult,
  CommandError,
  CommandSource,
  CommandWarning,
  ComponentId,
  DesignCommand,
  DesignPatch,
  FastLDADocument,
  WarningCode
} from '@fastlda/contracts';
import {
  COMMAND_SCHEMA,
  FastLDAError,
  createSequentialIdFactory,
  isFastLDAError,
  toCommandError,
  warning as makeWarning
} from '@fastlda/contracts';
import { deepClone } from './structural.js';
import { diffValues } from './patches.js';
import { getCommandSpec } from './commands/index.js';
import type { CommandContext } from './commands/spec.js';
import { assertInvariants } from './invariants.js';
import { applyAllRelations } from './relations.js';
import { resolveLinks } from './links.js';
import { reconcileRootOrder } from './tree.js';
import { IMMUTABLE_COMPONENT_FIELDS } from './document.js';

/** 触发"关系需要重新派生"的命令前缀。 */
const RELATION_COMMAND_PREFIX = 'relation.';

export interface NormalizedCommand {
  type: string;
  payload: Record<string, unknown>;
  source: CommandSource;
  baseRevision: number;
  transactionId: string;
  id?: string;
  createdAtMs?: number;
  rationale?: string;
}

/** 校验命令信封（结构层面，不含注册表）。 */
export function normalizeCommands(
  commands: readonly DesignCommand[],
  fallback: { source: CommandSource; transactionId: string; baseRevision: number; createdAtMs: number }
): NormalizedCommand[] {
  const out: NormalizedCommand[] = [];
  commands.forEach((command, index) => {
    if (command === null || typeof command !== 'object') {
      throw new FastLDAError({ code: 'E_SCHEMA', message: `第 ${index + 1} 条命令不是对象` });
    }
    if (command.schema !== undefined && command.schema !== COMMAND_SCHEMA) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: `第 ${index + 1} 条命令的 schema 必须是 ${COMMAND_SCHEMA}`,
        refs: { commandId: command.id }
      });
    }
    if (typeof command.type !== 'string' || command.type.length === 0) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: `第 ${index + 1} 条命令缺少 type` });
    }
    if (command.payload === null || typeof command.payload !== 'object' || Array.isArray(command.payload)) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: `命令 ${command.type} 的 payload 必须是对象`,
        refs: { commandId: command.id }
      });
    }
    const normalized: NormalizedCommand = {
      type: command.type,
      payload: command.payload as Record<string, unknown>,
      source: command.source ?? fallback.source,
      baseRevision: typeof command.baseRevision === 'number' ? command.baseRevision : fallback.baseRevision,
      transactionId: command.transactionId ?? fallback.transactionId
    };
    if (command.id !== undefined) normalized.id = command.id;
    normalized.createdAtMs = command.createdAtMs ?? fallback.createdAtMs;
    if (command.rationale !== undefined) normalized.rationale = command.rationale;
    out.push(normalized);
  });
  return out;
}

/** 事务不变量 T1/T2（01 §5.5）。 */
export function checkTransactionInvariants(
  commands: readonly NormalizedCommand[],
  expectedBaseRevision: number
): void {
  const firstTransactionId = commands[0]?.transactionId;
  const firstBaseRevision = commands[0]?.baseRevision;
  for (let i = 1; i < commands.length; i += 1) {
    const command = commands[i] as NormalizedCommand;
    if (command.transactionId !== firstTransactionId) {
      throw new FastLDAError({
        code: 'E_INVALID_TRANSACTION',
        message: '同一事务内所有命令的 transactionId 必须相同（T1）',
        refs: { transactionId: command.transactionId, commandId: command.id }
      });
    }
    if (command.baseRevision !== firstBaseRevision) {
      throw new FastLDAError({
        code: 'E_REVISION_CONFLICT',
        message: '同一事务内所有命令的 baseRevision 必须相同（T2）',
        conflict: {
          expectedRevision: firstBaseRevision ?? expectedBaseRevision,
          currentRevision: expectedBaseRevision
        }
      });
    }
  }
  if (firstBaseRevision !== undefined && firstBaseRevision !== expectedBaseRevision) {
    throw new FastLDAError({
      code: 'E_REVISION_CONFLICT',
      message: `命令基于 revision ${firstBaseRevision}，当前为 ${expectedBaseRevision}`,
      conflict: { expectedRevision: firstBaseRevision, currentRevision: expectedBaseRevision }
    });
  }
}

/** 从补丁路径里提取被改动的部件编号（`affectedIds` 的兜底来源）。 */
export function componentIdsFromPatches(patches: readonly { path: (string | number)[] }[]): ComponentId[] {
  const ids = new Set<ComponentId>();
  for (const patch of patches) {
    const [head, second] = patch.path;
    if (head === 'components' && typeof second === 'string') ids.add(second);
    if (head === 'links' && typeof second === 'string') {
      // 链接变动本身不算部件影响面，但它的两端算（由 spec.affected 提供）
      continue;
    }
  }
  return [...ids];
}

/** 合并并去重警告（保持首次出现的顺序，保证确定性）。 */
export function mergeWarnings(groups: readonly CommandWarning[][]): CommandWarning[] {
  const out: CommandWarning[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const item of group) {
      const key = `${item.code}|${item.refs?.componentId ?? ''}|${item.refs?.param ?? ''}|${
        item.refs?.linkId ?? ''
      }|${item.refs?.relationId ?? ''}|${item.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * 纯函数事务入口。**不修改入参 `doc`**。
 *
 * @param doc 当前已提交文档
 * @param commands 同一事务内的命令（数组顺序即执行顺序）
 * @param options 注入端口与守卫开关
 */
export function applyCommands(
  doc: FastLDADocument,
  commands: readonly DesignCommand[],
  options: ApplyOptions = {}
): ApplyResult {
  const warnings: CommandWarning[] = [];
  const source: CommandSource = options.source ?? 'user';
  const now = options.now ?? (() => 0);
  const idFactory: (prefix: string) => string = options.idFactory ?? createSequentialIdFactory();
  const transactionId = options.transactionId ?? idFactory('tx');
  const createdAtMs = now();

  try {
    if (commands.length === 0) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: '命令列表为空' });
    }

    const normalized = normalizeCommands(commands, {
      source,
      transactionId,
      baseRevision: options.baseRevision ?? doc.revision,
      createdAtMs
    });

    // ── 步骤 1：版本守卫 ──
    const strict = options.strictRevision !== false;
    const expectedBase = options.baseRevision ?? normalized[0]?.baseRevision ?? doc.revision;
    if (strict && expectedBase !== doc.revision) {
      throw new FastLDAError({
        code: 'E_REVISION_CONFLICT',
        message: `设计已更新（当前 revision ${doc.revision}，期望 ${expectedBase}）`,
        conflict: { expectedRevision: expectedBase, currentRevision: doc.revision }
      });
    }
    // ── 步骤 2：事务不变量 T1/T2 ──
    checkTransactionInvariants(normalized, options.baseRevision ?? doc.revision);

    // ── 步骤 3：命令级校验 + 预检 ──
    const affectedFromSpecs: ComponentId[] = [];
    const warn = (code: WarningCode, refs?: CommandWarning['refs'], message?: string): void => {
      warnings.push(message === undefined ? makeWarning(code, refs) : makeWarning(code, refs, message));
    };
    const created = new Map<string, ComponentId>();
    const ctx: CommandContext = {
      source,
      transactionId,
      now: createdAtMs,
      idFactory,
      warn,
      created
    };
    if (options.deriveWingSections !== undefined) {
      // 契约层把派生函数声明为 `(params) => Record<string, unknown>[]`（避免契约包依赖内核类型），
      // 内核在此收窄成 `DerivedWingSection[]`：两者都要求"物化结果 = 派生结果"，由 07 保证。
      ctx.deriveWingSections = options.deriveWingSections as unknown as (
        params: Record<string, unknown>
      ) => import('./wing.js').DerivedWingSection[];
    }

    const specs = normalized.map((command) => {
      const spec = getCommandSpec(command.type);
      const payload = spec.parsePayload(command.payload);
      spec.validate(doc, payload, ctx);
      // 影响面（在 apply 之前计算，因为 apply 之后部件可能已被删除）
      for (const id of spec.affected(doc, payload)) affectedFromSpecs.push(id);
      return { spec, payload };
    });

    // ── 步骤 4：单次 produce（深拷贝 + 顺序 apply） ──
    const draft = deepClone(doc) as FastLDADocument;
    for (const item of specs) {
      item.spec.apply(draft, item.payload, ctx);
    }

    // ── 步骤 5：关系派生 / 链接求解 / rootOrder 归位 / 不变量 ──
    const touchesRelations = normalized.some((command) =>
      command.type.startsWith(RELATION_COMMAND_PREFIX) ||
      command.type === 'component.mirror' ||
      command.type === 'component.array' ||
      command.type === 'component.coaxial'
    );
    // 帧派生只在关系命令时执行（否则用户拖不动有关系约束的部件）；
    // 参数共享（linkPolicy:'instance'）每次提交都执行（AC-12）。
    const relationResult = applyAllRelations(draft, touchesRelations ? {} : { frames: false, params: true });
    if (relationResult.warnings.length > 0) warnings.push(...relationResult.warnings);
    const linkResult = resolveLinks(draft);
    warnings.push(...linkResult.warnings);
    reconcileRootOrder(draft);

    if (options.skipInvariants !== true) {
      assertInvariants(draft);
    }

    // ── 步骤 6：内容补丁 + 汇总影响面 ──
    const contentPatches = diffValues(doc, draft);
    const contentInversePatches = diffValues(draft, doc);
    const affectedIds = [
      ...new Set<ComponentId>([...affectedFromSpecs, ...componentIdsFromPatches(contentPatches)])
    ].filter((id) => draft.components[id] !== undefined || doc.components[id] !== undefined);

    const createdRecord: Record<string, ComponentId> = {};
    for (const [key, value] of created) createdRecord[key] = value;

    if (contentPatches.length === 0) {
      // 无实际改动：不产生历史项、不递增 revision（调用方据 `patches.length` 判定）
      return {
        ok: true,
        document: doc,
        revision: doc.revision,
        transactionId,
        patches: [],
        inversePatches: [],
        affectedIds: [],
        warnings: mergeWarnings([warnings]),
        created: createdRecord
      };
    }

    // 把 revision 也写进补丁：使 DT3 的 `applyPatches(doc, patches)` 与 `document` 逐字段相等。
    // 撤销/重做时由 CommandBus 过滤掉这一项再单调 +1（D9 不被绕过）。
    const patches: DesignPatch[] = [
      ...contentPatches,
      { op: 'replace', path: ['revision'], value: doc.revision + 1 }
    ];
    const inversePatches: DesignPatch[] = [
      ...contentInversePatches,
      { op: 'replace', path: ['revision'], value: doc.revision }
    ];

    draft.revision = doc.revision + 1;

    return {
      ok: true,
      document: draft,
      revision: draft.revision,
      transactionId,
      patches,
      inversePatches,
      affectedIds,
      warnings: mergeWarnings([warnings]),
      created: createdRecord
    };
  } catch (error) {
    return {
      ok: false,
      revision: doc.revision,
      transactionId,
      affectedIds: [],
      warnings: mergeWarnings([warnings]),
      error: failureError(error, doc, options.baseRevision)
    };
  }
}

/** 把异常整理成 `CommandError`，并补上冲突摘要（AI 需要它来"只重读变动部分"）。 */
function failureError(
  error: unknown,
  doc: FastLDADocument,
  expectedBase?: number
): CommandError {
  if (isFastLDAError(error) && error.code === 'E_REVISION_CONFLICT' && error.conflict === undefined) {
    const commandError = error.toCommandError();
    commandError.conflict = {
      expectedRevision: expectedBase ?? doc.revision,
      currentRevision: doc.revision
    };
    return commandError;
  }
  return toCommandError(error);
}

/** 供 `CommandBus` 复用：把不可变字段的写尝试翻译成 `E_IMMUTABLE_FIELD`。 */
export function assertMutableField(field: string, refs?: CommandError['refs']): void {
  if (IMMUTABLE_COMPONENT_FIELDS.includes(field)) {
    throw new FastLDAError({ code: 'E_IMMUTABLE_FIELD', message: `${field} 不可修改`, refs });
  }
}
