/**
 * 配方重放（`fastlda.recipe/v1`，01 §6.5 / P10 / AC-26）。
 *
 * 规则：
 * - 重放走**同一条 `CommandBus`**，不绕过校验、不绕过版本守卫；
 * - 按 `transactionId` 把命令**分组**（录制时一个事务就是一组），因此重放后的
 *   `revision` 增量与历史项数量与录制时一致；
 * - 版本不匹配时**默认显式失败并停止**（`ok:false` + `error`，`skipped` 为空：这是"中止"不是"跳过"）；
 * - `stopOnError:true` 才是"尽力重放 + 列出被跳过的命令"，此时 `skipped` 必须非空且可见；
 * - **禁止静默忽略**任何被拒绝的命令（01 §6.5）。
 */
import type {
  DesignCommand,
  DesignRecipe,
  DesignSnapshot,
  FastLDADocument,
  CommandError,
  CommandWarning,
  RecipeReplayOptions,
  RecipeReplayOutcome,
  RecipeSkippedCommand
} from '@fastlda/contracts';
import { FastLDAError, RECIPE_SCHEMA, toCommandError } from '@fastlda/contracts';
import { createCommandBus, type CommandBusOptions } from './bus.js';

export interface ReplayRecipeOptions extends RecipeReplayOptions {
  /** 总线注入（时钟/编号）。重放必须能逐字节复现，因此通常传确定性工厂。 */
  busOptions?: CommandBusOptions;
}

/** 把命令按 `transactionId` 分组（连续相同事务号视为一组）。 */
export function groupCommandsByTransaction(commands: readonly DesignCommand[]): DesignCommand[][] {
  const groups: DesignCommand[][] = [];
  let currentKey: string | undefined;
  let current: DesignCommand[] = [];
  commands.forEach((command, index) => {
    const key = command.transactionId ?? `__implicit_${Math.floor(index / 1)}`;
    if (current.length === 0) {
      currentKey = key;
      current.push(command);
      return;
    }
    if (key === currentKey) {
      current.push(command);
      return;
    }
    groups.push(current);
    currentKey = key;
    current = [command];
  });
  if (current.length > 0) groups.push(current);
  return groups;
}

/** 在给定文档上重放一份配方。 */
export function replayRecipe(
  base: FastLDADocument,
  recipe: DesignRecipe,
  options: ReplayRecipeOptions = {}
): RecipeReplayOutcome {
  const warnings: CommandWarning[] = [];
  const skipped: RecipeSkippedCommand[] = [];

  if (recipe === null || typeof recipe !== 'object') {
    return {
      ok: false,
      applied: 0,
      skipped,
      warnings,
      error: { code: 'E_SCHEMA', message: '配方不是对象' }
    };
  }
  if (recipe.schema !== RECIPE_SCHEMA) {
    return {
      ok: false,
      applied: 0,
      skipped,
      warnings,
      error: {
        code: 'E_SCHEMA',
        message: `不支持的配方家族 schema=${String(recipe.schema)}`
      }
    };
  }
  if (
    recipe.baseDocumentId !== undefined &&
    recipe.baseDocumentId !== base.documentId &&
    options.stopOnError !== true
  ) {
    return {
      ok: false,
      applied: 0,
      skipped,
      warnings,
      error: {
        code: 'E_INVARIANT',
        message: `配方属于文档 ${recipe.baseDocumentId}，与当前文档 ${base.documentId} 不一致`
      }
    };
  }

  const bus = createCommandBus(base, options.busOptions ?? {});
  const groups = groupCommandsByTransaction(recipe.commands ?? []);
  let applied = 0;
  let index = 0;

  for (const group of groups) {
    const selection = options.sourceOverride === undefined
      ? group
      : group.map((command) => ({ ...command, source: options.sourceOverride as DesignCommand['source'] }));
    const commands = options.overrideBaseRevision === true
      ? selection.map((command) => ({ ...command, baseRevision: bus.revision() }))
      : selection;
    const label = options.labelPrefix === undefined
      ? undefined
      : `${options.labelPrefix}${index + 1}`;
    const result = bus.commit(commands, {
      source: options.sourceOverride ?? (group[0]?.source ?? 'import'),
      baseRevision: options.overrideBaseRevision === true ? bus.revision() : (group[0]?.baseRevision),
      ...(label === undefined ? {} : { label })
    });
    warnings.push(...result.warnings);
    if (!result.ok) {
      const error: CommandError = result.error ?? { code: 'E_INTERNAL', message: '重放失败' };
      // 严格模式（默认）：**停下并返回错误**，`skipped` 保持为空——
      // "被跳过"只在"尽力重放"（`stopOnError:true`）下才有意义；
      // 严格模式若把它塞进 `skipped`，调用方会误以为"已经跳过并继续了"（01 §6.5 禁止静默忽略，
      // 但也不该把"中止"伪装成"跳过"）。
      if (options.stopOnError !== true) {
        return { ok: false, applied, skipped, warnings, error };
      }
      skipped.push({
        index: applied + skipped.length,
        command: group[0] as DesignCommand,
        error
      });
    } else {
      applied += group.length;
    }
    index += 1;
  }

  const snapshot: DesignSnapshot = { document: bus.document(), revision: bus.revision() };
  return {
    ok: skipped.length === 0,
    snapshot,
    applied,
    skipped,
    warnings
  };
}

/** 从"一次会话的历史 + 文档"生成配方骨架（录制用；补丁不导出，命令由调用方提供）。 */
export function createRecipe(input: {
  baseDocumentId?: string;
  baseRevision?: number;
  commands: DesignCommand[];
  name?: string;
  createdAtMs?: number;
  appVersion?: string;
}): DesignRecipe {
  const recipe: DesignRecipe = {
    schema: RECIPE_SCHEMA,
    schemaVersion: 1,
    commands: input.commands
  };
  if (input.baseDocumentId !== undefined) recipe.baseDocumentId = input.baseDocumentId;
  if (input.baseRevision !== undefined) recipe.baseRevision = input.baseRevision;
  const meta: NonNullable<DesignRecipe['meta']> = {};
  if (input.name !== undefined) meta.name = input.name;
  if (input.createdAtMs !== undefined) meta.createdAtMs = input.createdAtMs;
  if (input.appVersion !== undefined) meta.appVersion = input.appVersion;
  if (Object.keys(meta).length > 0) recipe.meta = meta;
  return recipe;
}

/** 供测试断言：重放失败时错误码必须可程序化处理。 */
export function replayErrorOf(outcome: RecipeReplayOutcome): CommandError | undefined {
  if (outcome.ok) return undefined;
  if (outcome.error !== undefined) return outcome.error;
  const first = outcome.skipped[0];
  if (first !== undefined) return first.error;
  return toCommandError(new FastLDAError({ code: 'E_INTERNAL', message: '重放失败' }));
}
