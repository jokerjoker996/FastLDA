/**
 * 配方（`fastlda.recipe/v1`）—— 可重放的命令脚本（01 §6.5 / §6.8）。
 *
 * 用途：AI 生成方案、教学回放、缺陷复现**共用同一条 `CommandBus`**，不绕过校验。
 * 重放规则（01 §6.5）：
 * - 默认要求在一份**空文档**或 `baseRevision` 匹配的文档上重放；
 * - `baseRevision` 不匹配时退化为"尽力重放 + 列出被跳过的命令"，**禁止静默忽略**。
 */
import type { DesignCommand } from './command.js';
import type { DesignSnapshot } from './design.js';
import type { DocumentId } from './ids.js';
import type { CommandError, CommandWarning } from './command.js';
// 版本常量只在 `design.ts` 定义一次（家族 + 小版本），这里只引用不重述。
import { RECIPE_SCHEMA } from './design.js';

export const RECIPE_SCHEMA_VERSION = 1 as const;

/** 一条被跳过的命令 + 原因（必须回传，不得静默）。 */
export interface RecipeSkippedCommand {
  index: number;
  command: DesignCommand;
  error: CommandError;
}

/** 重放结果。 */
export interface RecipeReplayOutcome {
  ok: boolean;
  /** 全部成功时的最终快照。 */
  snapshot?: DesignSnapshot;
  /** 成功应用的命令条数。 */
  applied: number;
  /** 被跳过的命令（`stopOnError:false` 时可能非空）。 */
  skipped: RecipeSkippedCommand[];
  warnings: CommandWarning[];
  /** 整份配方被拒绝时的原因（如 schema 家族不支持）。 */
  error?: CommandError;
}

/** 配方对象。 */
export interface DesignRecipe {
  schema: typeof RECIPE_SCHEMA;
  schemaVersion: number;
  /** 录制时所在文档（可选；给出时用于校验"是否同一份设计"）。 */
  baseDocumentId?: DocumentId;
  /** 录制时的基准版本（可选；给出时用于判定能否直接重放）。 */
  baseRevision?: number;
  /** 录制元信息，纯信息性，不参与执行。 */
  meta?: {
    name?: string;
    createdAtMs?: number;
    appVersion?: string;
    description?: string;
  };
  /** 按数组顺序重放的命令。 */
  commands: DesignCommand[];
}

/** 重放选项。 */
export interface RecipeReplayOptions {
  /** 允许"尽力重放"：遇到失败命令时跳过并继续（默认 false = 遇错即停）。 */
  stopOnError?: boolean;
  /** 强制覆盖命令里的 `baseRevision`（重启版本守卫用；默认 false 表示按配方原样重放）。 */
  overrideBaseRevision?: boolean;
  /** 覆盖命令来源标记（默认保持配方里的 `source`）。 */
  sourceOverride?: DesignCommand['source'];
  /** 历史标签前缀（便于在历史面板里认出"这是一次重放"）。 */
  labelPrefix?: string;
}

/** 判断一个未知值是否像配方（供加载器做早期拒绝，不做完整校验）。 */
export function isRecipeLike(value: unknown): value is DesignRecipe {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record['schema'] === RECIPE_SCHEMA && Array.isArray(record['commands']);
}
