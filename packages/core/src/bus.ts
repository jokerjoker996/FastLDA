/**
 * `CommandBus`：内核的**唯一写入口**（01 §4.1 第 3 层 / R1）。
 *
 * 它给纯函数 `applyCommands` 加上四件有状态能力：
 * 1. 历史栈（含 `mergeKey` 合并、深度裁剪）；
 * 2. 预览生命周期（生成 → 接受/拒绝 → 新事务后作废）；
 * 3. 拖动三段式 `beginDrag → update* → commitOnce/cancel`（**一次拖动 = 一个历史项**）；
 * 4. 会话层选择（`selection`：不入历史、不落盘、不写文档，D11）。
 *
 * 两个不确定源（时钟、编号）全部由构造参数注入，保证 DT4 "逐字节可复现"。
 */
import type {
  ApplyOptions,
  ApplyResult,
  CommandBus,
  CommandResult,
  CommandSource,
  CommandWarning,
  CommitOptions,
  ComponentId,
  DesignCommand,
  DesignPatch,
  DesignSnapshot,
  DragHandle,
  FastLDADocument,
  HistoryEntry,
  PreviewId,
  PreviewSession
} from '@fastlda/contracts';
import {
  COMMAND_SCHEMA,
  FastLDAError,
  createSequentialIdFactory,
  isFastLDAError,
  toCommandError
} from '@fastlda/contracts';
import type { DerivedWingSection } from './wing.js';
import { applyCommands, mergeWarnings } from './transaction.js';
import { applyPatches } from './patches.js';
import { HistoryStack } from './history.js';
import {
  ChangeLedger,
  PreviewRegistry,
  assertPreviewFresh,
  assertRevision,
  makeConflict,
  previewNotFound,
  previewDiff
} from './guard.js';
import { collectWarnings, checkInvariants, type InvariantViolation, type ScalePolicyPort } from './invariants.js';
import { describeCommand } from './commands/index.js';
import { digestOf, type DocumentDigest } from './document.js';
import { deepClone } from './structural.js';

/** 总线构造参数（`now` / `idFactory` 是仅有的两个不确定源）。 */
export interface CommandBusOptions {
  /** 默认 `() => 0`（确定性）；生产环境注入 `Date.now`。 */
  now?: () => number;
  /** 默认确定性工厂；生产环境注入 ULID 工厂（`createRandomIdFactory`）。 */
  idFactory?: (prefix: string) => string;
  /** 历史深度上限，默认 100（`[待验证]`）。 */
  historyLimit?: number;
  /** 翼面派生函数（07 可注入；省略用内核基线）。 */
  deriveWingSections?: (params: Record<string, unknown>) => DerivedWingSection[];
  /** `frame.scale` 判定端口（02 的生成器清单）。 */
  scalePolicy?: ScalePolicyPort;
  /** 初始选择（默认空；**不落盘**）。 */
  selection?: readonly ComponentId[];
}

/** 在契约接口之上追加的便捷方法（`CommandBus` 的严格超集，可直接赋给 `CommandBus`）。 */
export interface FastLDACommandBus extends CommandBus {
  /** 只读快照（导出/校验用）。 */
  snapshot(): DesignSnapshot;
  /** 极简摘要（AI 上下文与日志用，不含整份文档）。 */
  digest(): DocumentDigest;
  /** 最近 N 条历史标签（`DesignContext` 的"最近操作摘要"）。 */
  historyLabels(limit?: number): string[];
  /** 当前登记的预览（测试/调试用）。 */
  previewIds(): PreviewId[];
  /** 只读访问一个已登记预览及其 shadowDocument；不消费、不刷新、不修改正式文档。 */
  readPreview(previewId: PreviewId): PreviewSession | null;
  /** 当前文档是否与某版本一致（版本守卫的只读形态）。 */
  matchesRevision(revision: number): boolean;
  /** 变更台账：比 `revision` 更新的变更影响了哪些部件（AI 最小重读用）。 */
  changedSince(revision: number): ComponentId[];
  /** 结构性问题（不变量 I1–I16）。`validate()` 只返回非阻断警告。 */
  violations(): InvariantViolation[];
}

type Listener = (document: FastLDADocument, meta: CommandResult) => void;

function emptyResult(revision: number, warnings: CommandWarning[] = []): CommandResult {
  return { ok: true, revision, affectedIds: [], warnings };
}

/** `ApplyResult` → `CommandResult`（对外形态统一）。 */
function toCommandResult(result: ApplyResult, fallbackRevision: number): CommandResult {
  const mapped: CommandResult = {
    ok: result.ok,
    revision: result.revision ?? fallbackRevision,
    affectedIds: result.affectedIds ?? [],
    warnings: result.warnings
  };
  if (result.transactionId !== undefined) mapped.transactionId = result.transactionId;
  if (result.patches !== undefined) mapped.patches = result.patches;
  if (result.inversePatches !== undefined) mapped.inversePatches = result.inversePatches;
  if (result.error !== undefined) mapped.error = result.error;
  if (result.created !== undefined) mapped.created = result.created;
  return mapped;
}

/** 失败结果（带错误码，`revision` 保持当前值）。 */
function failure(revision: number, error: unknown, warnings: CommandWarning[] = []): CommandResult {
  const commandError = isFastLDAError(error) ? error.toCommandError() : toCommandError(error);
  return { ok: false, revision, affectedIds: [], warnings, error: commandError };
}

/** 给命令补上信封字段（`id` / `createdAtMs` / `transactionId` / `schema`）。 */
function stampCommands(
  commands: readonly DesignCommand[],
  options: { source: CommandSource; transactionId: string; now: number; idFactory: (prefix: string) => string; baseRevision: number }
): DesignCommand[] {
  return commands.map((command) => {
    const stamped: DesignCommand = {
      schema: COMMAND_SCHEMA,
      type: command.type,
      payload: deepClone(command.payload),
      source: command.source ?? options.source,
      // 命令自带的 baseRevision **优先**（AI 的守卫信息不能被调用方覆盖掉）
      baseRevision: command.baseRevision ?? options.baseRevision,
      transactionId: command.transactionId ?? options.transactionId,
      createdAtMs: command.createdAtMs ?? options.now,
      id: command.id ?? options.idFactory('cmd')
    };
    if (command.rationale !== undefined) stamped.rationale = command.rationale;
    return stamped;
  });
}

/** 从命令推断历史标签（AI 不给 `label` 时的兜底）。 */
function labelFromCommands(commands: readonly DesignCommand[]): string {
  const first = commands[0];
  if (first === undefined) return '设计修改';
  const described = describeCommand(first.type, first.payload);
  return commands.length === 1 ? described : `${described} 等 ${commands.length} 项`;
}

/**
 * 过滤掉补丁里的 `revision` 项（撤销/重做专用）。
 *
 * 为什么需要：`applyCommands` 产出的正/逆补丁**包含** `replace /revision`（这样 DT3 的
 * `applyPatches(doc, patches) === document` 逐字段成立）；但撤销/重做**不得倒退 revision**
 * （D9：版本号只增不减，否则版本守卫可被撤销绕过）。因此历史回放只应用内容补丁，
 * `revision` 由 `CommandBus` 单调 +1。
 */
function withoutRevisionOps(patches: readonly DesignPatch[]): DesignPatch[] {
  return patches.filter(
    (patch) => !(patch.path.length === 1 && patch.path[0] === 'revision')
  );
}

/** 拖动命令按操作目标去重；同一部件的不同尺寸参数必须分别保留。 */
function dragKey(command: DesignCommand): string {
  const payload = command.payload;
  const componentId = payload['componentId'];
  if (typeof componentId === 'string') {
    if (command.type === 'component.set_param') return `${command.type}|${componentId}|${String(payload['param'] ?? '')}`;
    return `${command.type}|${componentId}`;
  }
  const componentIds = payload['componentIds'];
  if (Array.isArray(componentIds)) return `${command.type}|${componentIds.join(',')}`;
  const items = payload['items'];
  if (Array.isArray(items)) {
    const ids = items
      .map((item) =>
        typeof item === 'object' && item !== null
          ? String((item as Record<string, unknown>)['componentId'] ?? '')
          : ''
      )
      .join(',');
    return `${command.type}|${ids}`;
  }
  const relationId = payload['relationId'];
  if (typeof relationId === 'string') return `${command.type}|${relationId}`;
  return `${command.type}|*`;
}

/**
 * 创建命令总线。
 *
 * ```ts
 * const bus = createCommandBus(document, { now: Date.now, idFactory: ulidFactory })
 * const result = bus.commit([{ type: 'component.set_frame', payload: {...} }], { source: 'user' })
 * ```
 */
export function createCommandBus(
  initial: FastLDADocument,
  options: CommandBusOptions = {}
): FastLDACommandBus {
  let document = initial;
  const now = options.now ?? (() => 0);
  const idFactory = options.idFactory ?? createSequentialIdFactory();
  const history = new HistoryStack(options.historyLimit);
  const previews = new PreviewRegistry();
  const ledger = new ChangeLedger();
  const listeners = new Set<Listener>();
  const seenTransactions = new Set<string>();
  let selection: ComponentId[] = [...(options.selection ?? [])];
  let sessionCounter = 0;
  /** 预览接受沿用已经签发的部件 ID；WeakMap 不延长已消费预览的生命周期。 */
  const previewComponentIds = new WeakMap<PreviewSession, ReadonlyMap<string, readonly string[]>>();

  const notify = (meta: CommandResult): void => {
    for (const listener of listeners) listener(document, meta);
  };

  const baseApplyOptions = (source: CommandSource, replayIds?: ReadonlyMap<string, readonly string[]>): ApplyOptions => {
    const queues = replayIds === undefined ? undefined : new Map([...replayIds].map(([prefix, ids]) => [prefix, [...ids]]));
    const applyOptions: ApplyOptions = { source, now, idFactory: (prefix: string) => {
      const next = queues?.get(prefix)?.shift();
      return next ?? idFactory(prefix);
    } };
    if (options.deriveWingSections !== undefined) {
      applyOptions.deriveWingSections = options.deriveWingSections;
    }
    return applyOptions;
  };

  /** 提交后的公共收尾：历史 + 台账 + 预览作废 + 通知。 */
  const afterCommit = (entry: HistoryEntry, mergeWindowMs?: number): void => {
    history.push(entry, mergeWindowMs === undefined ? {} : { mergeWindowMs });
    seenTransactions.add(entry.transactionId);
    ledger.record(entry.revisionAfter, entry.affectedIds);
    previews.invalidateOlderThan(entry.revisionAfter);
  };

  const commit = (commands: readonly DesignCommand[], opts: CommitOptions, replayIds?: ReadonlyMap<string, readonly string[]>): CommandResult => {
    const currentRevision = document.revision;
    if (commands.length === 0) {
      return failure(currentRevision, new FastLDAError({ code: 'E_SCHEMA', message: '命令列表为空' }));
    }
    // T4：调用方指定的 transactionId 必须全局唯一（重复提交视为错误，AC-30）
    for (const command of commands) {
      if (command.transactionId !== undefined && seenTransactions.has(command.transactionId)) {
        return failure(
          currentRevision,
          new FastLDAError({
            code: 'E_INVALID_TRANSACTION',
            message: `transactionId ${command.transactionId} 已被提交过（重复提交）`,
            refs: { transactionId: command.transactionId, commandId: command.id }
          })
        );
      }
    }

    const transactionId = commands.find((command) => command.transactionId !== undefined)?.transactionId
      ?? idFactory('tx');
    const stamped = stampCommands(commands, {
      source: opts.source,
      transactionId,
      now: now(),
      idFactory,
      baseRevision: opts.baseRevision ?? currentRevision
    });

    const applyOptions = baseApplyOptions(opts.source, replayIds);
    applyOptions.transactionId = transactionId;
    if (opts.baseRevision !== undefined) applyOptions.baseRevision = opts.baseRevision;
    const result = applyCommands(document, stamped, applyOptions);
    if (!result.ok || result.document === undefined) {
      return toCommandResult(result, currentRevision);
    }
    const patches = result.patches ?? [];
    if (patches.length === 0 || result.revision === undefined || result.revision === currentRevision) {
      // 无实际改动：不进历史、不递增 revision（避免"点一下也占一个历史项"）
      return toCommandResult(result, currentRevision);
    }

    const selectionBefore = [...selection];
    document = result.document;
    const entry: HistoryEntry = {
      transactionId: result.transactionId ?? transactionId,
      label: opts.label ?? labelFromCommands(stamped),
      source: opts.source,
      revisionBefore: currentRevision,
      revisionAfter: document.revision,
      forwardPatches: patches,
      inversePatches: result.inversePatches ?? [],
      affectedIds: result.affectedIds ?? [],
      selectionBefore,
      selectionAfter: [...selection],
      atMs: now()
    };
    if (opts.mergeKey !== undefined) entry.mergeKey = opts.mergeKey;
    const pushOptions: { mergeWindowMs?: number; allowMerge?: boolean } = {};
    if (opts.mergeWindowMs !== undefined) pushOptions.mergeWindowMs = opts.mergeWindowMs;
    afterCommit(entry, pushOptions.mergeWindowMs);

    const commandResult = toCommandResult(result, currentRevision);
    notify(commandResult);
    return commandResult;
  };

  const preview = (commands: readonly DesignCommand[], opts: CommitOptions): PreviewSession | CommandResult => {
    const currentRevision = document.revision;
    if (commands.length === 0) {
      return failure(currentRevision, new FastLDAError({ code: 'E_SCHEMA', message: '命令列表为空' }));
    }
    const transactionId = idFactory('tx');
    const stamped = stampCommands(commands, {
      source: opts.source,
      transactionId,
      now: now(),
      idFactory,
      baseRevision: opts.baseRevision ?? currentRevision
    });
    const applyOptions = baseApplyOptions(opts.source);
    applyOptions.transactionId = transactionId;
    if (opts.baseRevision !== undefined) applyOptions.baseRevision = opts.baseRevision;
    const result = applyCommands(document, stamped, applyOptions);
    if (!result.ok || result.document === undefined) {
      return toCommandResult(result, currentRevision);
    }
    const session: PreviewSession = {
      id: idFactory('pv'),
      baseRevision: opts.baseRevision ?? currentRevision,
      source: opts.source,
      label: opts.label ?? labelFromCommands(stamped),
      commands: stamped,
      affectedIds: result.affectedIds ?? [],
      warnings: result.warnings,
      diff: previewDiff(document, result.document, result.patches ?? []),
      shadowDocument: result.document,
      createdAtMs: now()
    };
    const createdIds = new Map<string, string[]>();
    for (const component of Object.values(result.document.components)) {
      if (document.components[component.id] !== undefined) continue;
      const ids = createdIds.get(component.type) ?? [];
      ids.push(component.id);
      createdIds.set(component.type, ids);
    }
    previewComponentIds.set(session, createdIds);
    previews.add(session);
    sessionCounter += 1;
    return session;
  };

  const applyPreview = (
    previewId: PreviewId,
    expectedRevision: number,
    applyOptions?: { label?: string }
  ): CommandResult => {
    const currentRevision = document.revision;
    const session = previews.get(previewId);
    if (session === undefined) {
      return failure(currentRevision, previewNotFound(previewId, currentRevision));
    }
    // 预览已被新事务作废 → E_PREVIEW_STALE（带结构化冲突信息）。
    // 注：01 的 AC-08 与 AC-31 对"期间提交过事务"分别写了 CONFLICT 与 STALE；
    // 两者都要求"文档不变 + 错误可定位 + 带 conflict 信息"，这里统一返回更具体的 STALE。
    if (previews.isStale(previewId)) {
      return failure(
        currentRevision,
        new FastLDAError({
          code: 'E_PREVIEW_STALE',
          message: `预览 ${previewId} 基于 revision ${session.baseRevision}，当前已是 ${currentRevision}`,
          conflict: makeConflict(expectedRevision, currentRevision, {
            previewId,
            changedComponentIds: ledger.changedSince(session.baseRevision)
          })
        })
      );
    }
    if (expectedRevision !== currentRevision) {
      return failure(
        currentRevision,
        new FastLDAError({
          code: 'E_REVISION_CONFLICT',
          message: `设计已更新（当前 revision ${currentRevision}，期望 ${expectedRevision}）`,
          conflict: makeConflict(expectedRevision, currentRevision, {
            previewId,
            changedComponentIds: ledger.changedSince(expectedRevision)
          })
        })
      );
    }
    try {
      assertRevision(expectedRevision, currentRevision, { previewId });
      assertPreviewFresh(previewId, session.baseRevision, currentRevision);
    } catch (error) {
      return failure(currentRevision, error);
    }

    const commitOptions: CommitOptions = {
      source: session.source,
      baseRevision: expectedRevision,
      label: applyOptions?.label ?? session.label
    };
    const result = commit(session.commands, commitOptions, previewComponentIds.get(session));
    if (result.ok) previews.consume(previewId);
    return result;
  };

  const rejectPreview = (previewId: PreviewId): CommandResult => {
    const existed = previews.reject(previewId);
    if (!existed) return failure(document.revision, previewNotFound(previewId, document.revision));
    return emptyResult(document.revision);
  };

  /** 用正/逆补丁整体换掉文档内容（撤销/重做只改内容，`revision` 单调递增）。 */
  const swapContent = (
    patches: readonly DesignPatch[],
    entry: HistoryEntry,
    nextSelection: readonly ComponentId[]
  ): void => {
    const next = applyPatches(document, withoutRevisionOps(patches));
    next.revision = document.revision + 1;
    document = next;
    selection = [...nextSelection];
    ledger.record(document.revision, entry.affectedIds);
    previews.invalidateOlderThan(document.revision);
    notify(emptyResult(document.revision));
  };

  const undo = (): HistoryEntry | null => {
    const entry = history.undo();
    if (entry === null) return null;
    swapContent(entry.inversePatches, entry, entry.selectionBefore);
    return entry;
  };

  const redo = (): HistoryEntry | null => {
    const entry = history.redo();
    if (entry === null) return null;
    swapContent(entry.forwardPatches, entry, entry.selectionAfter);
    return entry;
  };

  const beginDrag = (label: string): DragHandle => {
    let pending = new Map<string, DesignCommand>();
    let shadow = document;
    let active = true;
    let lastResult: CommandResult = emptyResult(document.revision);
    const baseRevision = document.revision;
    const transactionId = idFactory('tx');

    const recompute = (): CommandResult => {
      const commands = [...pending.values()];
      if (commands.length === 0) {
        shadow = document;
        lastResult = emptyResult(document.revision);
        return lastResult;
      }
      const applyOptions = baseApplyOptions('user');
      applyOptions.strictRevision = false;
      applyOptions.baseRevision = baseRevision;
      const result = applyCommands(document, commands, applyOptions);
      if (result.ok && result.document !== undefined) {
        shadow = result.document;
        lastResult = toCommandResult(result, document.revision);
      } else {
        shadow = document;
        lastResult = toCommandResult(result, document.revision);
      }
      return lastResult;
    };

    const handle: DragHandle = {
      label,
      get active() {
        return active;
      },
      update(commands: DesignCommand[]): CommandResult {
        if (!active) {
          return failure(document.revision, new FastLDAError({
            code: 'E_INVALID_TRANSACTION',
            message: '拖动已结束，不能再更新'
          }));
        }
        for (const command of commands) {
          pending.set(dragKey(command), {
            ...command,
            schema: COMMAND_SCHEMA,
            source: command.source ?? 'user',
            baseRevision: command.baseRevision ?? baseRevision,
            transactionId: command.transactionId ?? transactionId
          });
        }
        return recompute();
      },
      commitOnce(): CommandResult {
        if (!active) {
          return failure(document.revision, new FastLDAError({
            code: 'E_INVALID_TRANSACTION',
            message: '本次拖动已提交或已取消'
          }));
        }
        active = false;
        const commands = [...pending.values()];
        pending = new Map();
        if (commands.length === 0) return emptyResult(document.revision);
        return commit(commands, { source: 'user', baseRevision, label });
      },
      cancel(): void {
        active = false;
        pending = new Map();
        shadow = document;
        lastResult = emptyResult(document.revision);
      },
      shadowDocument(): FastLDADocument {
        return shadow;
      }
    };
    return handle;
  };

  /**
   * 只读校验（`design.validate`）：**不写文档、不入历史**。
   *
   * 返回的是"非阻断警告"（悬挂安装意图、未绑定安装点…）。结构性问题（不变量 I1–I16）
   * 走 `violations()`，避免把"数据不一致"伪装成 warning。
   */
  const validate = (): CommandWarning[] => collectWarnings(document);

  const violations = (): InvariantViolation[] =>
    checkInvariants(
      document,
      options.scalePolicy === undefined ? {} : { scalePolicy: options.scalePolicy }
    );

  const bus: FastLDACommandBus = {
    document: () => document,
    revision: () => document.revision,
    selection: () => [...selection],
    setSelection(ids: readonly ComponentId[]): void {
      const next: ComponentId[] = [];
      for (const id of ids) {
        if (document.components[id] !== undefined && !next.includes(id)) next.push(id);
      }
      selection = next;
    },
    preview,
    commit,
    applyPreview,
    rejectPreview,
    beginDrag,
    undo,
    redo,
    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    history: () => history.all(),
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    validate,
    snapshot: () => ({ document, revision: document.revision }),
    digest: () => digestOf(document),
    historyLabels: (limit?: number) => history.labels(limit),
    previewIds: () => previews.ids(),
    readPreview: (previewId: PreviewId) => previews.get(previewId) ?? null,
    matchesRevision: (revision: number) => document.revision === revision,
    changedSince: (revision: number) => ledger.changedSince(revision),
    violations
  };

  return bus;
}
