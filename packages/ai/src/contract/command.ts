/**
 * FastLDA 命令信封与命令注册表白名单（AI 侧只读副本）。
 *
 * 契约单一来源是 01-核心契约 §5.5 / §6.2（由 packages/contracts 落地）。
 * 本文件**刻意不 import** `@fastlda/contracts`：
 *  1. 让 AI 包保持零依赖、可单独 typecheck / 单测；
 *  2. AI 包只允许"生成命令 + 交给统一命令系统"，不得反向依赖内核实现；
 *  3. 字段名逐字对齐 01 §5.5（见下方注释），任何字段变化必须先改 01，
 *     再由本文件与 packages/contracts 同步（进度板需通报）。
 *
 * 命名空间红线（01 §5.6.1 答复 1）：
 *  - 命令 type 只能是 `<域>.<动作>`，取值闭合于 01 §6.2；
 *  - `design.*` / `parts.*` 是 **AI 工具名**，出现在命令 type 里就是 E_UNKNOWN_COMMAND。
 */

import type { ComponentId } from './ids';

export type CommandSource = 'user' | 'ai' | 'import' | 'system';

/** 逐字对齐 01 §5.5 `DesignCommand`。 */
export interface DesignCommandLike {
  schema: 'fastlda.command/v1';
  /** `cmd_...`；AI 一律省略，由 CommandBus 补齐。 */
  id?: string;
  /** 命令注册表键（01 §6.2）。 */
  type: string;
  payload: Record<string, unknown>;
  source: CommandSource;
  /** 生成命令时所见的文档版本（必填）。 */
  baseRevision: number;
  /** `tx_...`；AI 一律省略，由 CommandBus 补齐（T1/T4）。 */
  transactionId?: string;
  createdAtMs?: number;
  /** 可选一句人话意图，仅用于界面提示与审计，不参与执行。 */
  rationale?: string;
}

export interface CommandWarningLike {
  code: string;
  message: string;
  refs?: {
    componentId?: string;
    param?: string;
    linkId?: string;
    relationId?: string;
  };
}

/** 逐字对齐 01 §5.5 `CommandError`。 */
export interface CommandErrorLike {
  code: string;
  message: string;
  refs?: {
    componentId?: string;
    param?: string;
    linkId?: string;
    relationId?: string;
  };
  conflict?: {
    expectedRevision: number;
    currentRevision: number;
    previewId?: string;
    changedComponentIds?: string[];
  };
}

export interface CommandResultLike {
  ok: boolean;
  /** 成功后的新版本；失败时等于原版本。 */
  revision: number;
  transactionId?: string;
  affectedIds: ComponentId[];
  warnings: CommandWarningLike[];
  error?: CommandErrorLike;
}

/** 逐字对齐 01 §5.5 `PreviewSession`；`id` 由 CommandBus 签发，AI 只读、不构造。 */
export interface PreviewSessionLike {
  id: string;
  baseRevision: number;
  commands: DesignCommandLike[];
  affectedIds: ComponentId[];
  warnings: CommandWarningLike[];
  diff: {
    componentId: string;
    path: string[];
    before: unknown;
    after: unknown;
  }[];
}

/**
 * 01 §6.2 命令注册表（"20 条"编号里含 `link.upsert`/`link.remove` 等成对条目，
 * 展开后是 23 个可提交的键）。AI 只能提交这里的键。
 */
export const COMMAND_KEYS = [
  'doc.init_from_template',
  'component.create',
  // 内部受控派生事务；不在 AI_ALLOWED_COMMAND_KEYS 中，模型调用 design.rebuild_fairing。
  'component.update_derived',
  'component.delete',
  'component.reparent',
  'component.set_frame',
  'component.set_param',
  'component.set_params',
  'component.rename',
  'component.clone',
  'relation.upsert',
  'relation.update_rule',
  'relation.remove',
  'link.upsert',
  'link.remove',
  'asset.register',
  'asset.replace_component_asset',
  'component.set_mount',
  'wing.set_mode',
  'wing.add_section',
  'wing.update_section',
  'wing.remove_section',
  'airfoil.register',
  'airfoil.replace',
] as const;

export type CommandKey = (typeof COMMAND_KEYS)[number];

/**
 * AI 默认可生成的命令键（W1：只生成预览，不进历史）。
 * 依据 04 §5.4 `policy.allowedCommands` + 01 §6.2 新增的 wing/airfoil 命令。
 * `doc.init_from_template` 不在其中：新建项目属用户向导（04 §5.2.2 第 1 行）。
 */
export const AI_ALLOWED_COMMAND_KEYS = [
  'component.create',
  'component.delete',
  'component.reparent',
  'component.set_frame',
  'component.set_param',
  'component.set_params',
  'component.rename',
  'component.clone',
  'component.set_mount',
  'relation.upsert',
  'relation.update_rule',
  'relation.remove',
  'link.upsert',
  'link.remove',
  'wing.set_mode',
  'wing.add_section',
  'wing.update_section',
  'wing.remove_section',
  'asset.register',
  'asset.replace_component_asset',
  'airfoil.register',
  'airfoil.replace',
] as const;

export type AiAllowedCommandKey = (typeof AI_ALLOWED_COMMAND_KEYS)[number];

/**
 * AI 明确不可用的行为（04 §5.2.2 末段 + §5.2.3）。
 * 这些不是命令键，出现即拒绝——它们不是"命令"，而是工具/宿主能力。
 */
export const AI_FORBIDDEN_ACTIONS = [
  'save_project',
  'open_project',
  'run_script',
  'set_export_options',
  'export',
  'read_secret',
  'apply_preview',
  'execute_shell',
  'write_file',
] as const;

/** 工具命名空间前缀：出现在命令 type 里即为越权（01 §5.6.1 答复 1 / AC-32）。 */
export const FORBIDDEN_COMMAND_PREFIXES = ['design.', 'parts.'] as const;

/** 04 §5.2.3 列出的历史草案名，一律非法。 */
export const LEGACY_P1_COMMAND_NAMES = [
  'import_asset',
  'generate_custom_part',
  'apply_layout_rule',
  'update_component_parameters',
  'update_component_transform',
  'set_component_parent',
  'copy_components',
  'set_parameter_links',
  'update_global_parameters',
] as const;

const COMMAND_KEY_SET: ReadonlySet<string> = new Set<string>(COMMAND_KEYS);
const AI_ALLOWED_SET: ReadonlySet<string> = new Set<string>(AI_ALLOWED_COMMAND_KEYS);
const LEGACY_SET: ReadonlySet<string> = new Set<string>(LEGACY_P1_COMMAND_NAMES);

export function isRegisteredCommandKey(type: string): boolean {
  return COMMAND_KEY_SET.has(type);
}

export function isAiAllowedCommandKey(type: string): boolean {
  return AI_ALLOWED_SET.has(type);
}

export function isForbiddenCommandType(type: string): boolean {
  if (typeof type !== 'string' || type.length === 0) return true;
  for (const prefix of FORBIDDEN_COMMAND_PREFIXES) {
    if (type.startsWith(prefix)) return true;
  }
  return LEGACY_SET.has(type);
}

export type CommandTypeCheck =
  | { ok: true; type: CommandKey }
  | { ok: false; code: 'E_UNKNOWN_COMMAND'; reason: string };

/**
 * 提交前的命令名判定（在发给内核之前拦截，不依赖内核兜底）。
 * 不通过时返回 `E_UNKNOWN_COMMAND`——与内核错误码一致，界面与日志用同一套码。
 */
export function checkCommandType(type: unknown): CommandTypeCheck {
  if (typeof type !== 'string' || type.length === 0) {
    return { ok: false, code: 'E_UNKNOWN_COMMAND', reason: '命令 type 缺失或不是字符串' };
  }
  if (isForbiddenCommandType(type)) {
    return {
      ok: false,
      code: 'E_UNKNOWN_COMMAND',
      reason: `type="${type}" 属于工具名或已废弃草案名，命令只接受 <域>.<动作> 注册表键`,
    };
  }
  if (!isRegisteredCommandKey(type)) {
    return {
      ok: false,
      code: 'E_UNKNOWN_COMMAND',
      reason: `type="${type}" 不在 01 §6.2 命令注册表内`,
    };
  }
  if (!isAiAllowedCommandKey(type)) {
    return {
      ok: false,
      code: 'E_UNKNOWN_COMMAND',
      reason: `type="${type}" 属于用户/宿主路径，AI 不得生成`,
    };
  }
  return { ok: true, type: type as CommandKey };
}

/** 生成 AI 命令：AI 恒填 `source:'ai'`，且**不填** id/transactionId/createdAtMs。 */
export function createAiCommand(input: {
  type: string;
  payload: Record<string, unknown>;
  baseRevision: number;
  rationale?: string;
}): DesignCommandLike {
  const command: DesignCommandLike = {
    schema: 'fastlda.command/v1',
    type: input.type,
    payload: input.payload,
    source: 'ai',
    baseRevision: input.baseRevision,
  };
  if (typeof input.rationale === 'string' && input.rationale.length > 0) {
    command.rationale = input.rationale;
  }
  return command;
}
