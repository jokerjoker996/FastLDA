/**
 * 配方重放（`fastlda.recipe/v1`；01 §6.5 / §6.9 DT4 / AC-26 / P10）。
 *
 * 三条要验证的行为：
 * 1. 同一份配方在**同一份空文档 + 确定性编号**下重放，结果与"当时直接操作"逐字节一致；
 * 2. 版本不匹配时**显式失败**，不静默跳过（默认 `stopOnError === false`）；
 * 3. `stopOnError: true` 时"尽力重放 + 列出被跳过的命令"，`skipped` 必须可见。
 */
import { describe, expect, it } from 'vitest';
import type { DesignCommand, DesignRecipe } from '@fastlda/contracts';
import { RECIPE_SCHEMA, createSequentialIdFactory } from '@fastlda/contracts';
import { createCommandBus } from '../src/bus.js';
import { createRecipe, groupCommandsByTransaction, replayRecipe } from '../src/replay.js';
import { normalizeForDiff } from '../src/structural.js';
import { createEmptyTestDocument, firstIdOf } from './helpers.js';

/** 与"当时直接操作"完全同构的两条命令（显式事务号，便于分组）。 */
function commandsFor(rotorId: string): DesignCommand[] {
  return [
    {
      schema: 'fastlda.command/v1',
      type: 'doc.init_from_template',
      payload: { templateId: 'quad_x_v1' },
      source: 'user',
      baseRevision: 0,
      transactionId: 'tx_0001'
    },
    {
      schema: 'fastlda.command/v1',
      type: 'component.rename',
      payload: { componentId: rotorId, name: '前左桨' },
      source: 'user',
      baseRevision: 1,
      transactionId: 'tx_0002'
    }
  ];
}

function recipeOf(commands: DesignCommand[]): DesignRecipe {
  return {
    schema: RECIPE_SCHEMA,
    schemaVersion: 1,
    commands
  };
}

/** 确定性总线选项：编号与时钟都固定，保证重放可逐字节复现。 */
function deterministicBusOptions(): { idFactory: (prefix: string) => string; now: () => number } {
  return { idFactory: createSequentialIdFactory(), now: () => 0 };
}

describe('配方重放（AC-26 / DT4）', () => {
  it('按 transactionId 分组：一个事务一组', () => {
    const groups = groupCommandsByTransaction(commandsFor('rot_x'));
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(1);
    expect(groups[1]).toHaveLength(1);
  });

  it('在空文档重放得到与"当时直接操作"相同的设计', () => {
    // ① 真实操作：命令对象与配方里**完全同一批**（显式事务号），因此两条路径的
    //    编号工厂调用序列一致 → 编号可复现（DT4）。
    const templateCommand = commandsFor('placeholder')[0] as DesignCommand;
    const liveBus = createCommandBus(createEmptyTestDocument('录制'), deterministicBusOptions());
    expect(liveBus.commit([templateCommand], { source: 'user' }).ok).toBe(true);
    const rotorId = firstIdOf(liveBus.document(), 'rot');
    expect(rotorId.length).toBeGreaterThan(0);
    const renameCommand = commandsFor(rotorId)[1] as DesignCommand;
    expect(liveBus.commit([renameCommand], { source: 'user' }).ok).toBe(true);
    const liveNormalized = normalizeForDiff(liveBus.document());

    // ② 另一份空文档 + 全新编号工厂，重放同一份配方
    const outcome = replayRecipe(createEmptyTestDocument('录制'), recipeOf(commandsFor(rotorId)), {
      overrideBaseRevision: true,
      busOptions: deterministicBusOptions()
    });

    expect(outcome.skipped).toHaveLength(0);
    expect(outcome.ok).toBe(true);
    expect(outcome.applied).toBe(2);
    expect(outcome.snapshot?.revision).toBe(liveBus.revision());
    expect(normalizeForDiff(outcome.snapshot?.document)).toBe(liveNormalized);
  });

  it('版本不匹配时显式失败（默认不尽力重放）', () => {
    const baseDocument = createEmptyTestDocument('已被改过');
    const bus = createCommandBus(baseDocument, deterministicBusOptions());
    const moved = bus.commit(
      [
        {
          schema: 'fastlda.command/v1',
          type: 'doc.init_from_template',
          payload: { templateId: 'quad_x_v1' },
          source: 'user',
          baseRevision: 0
        }
      ],
      { source: 'user' }
    );
    expect(moved.ok).toBe(true);
    const rotorId = firstIdOf(bus.document(), 'rot');

    // 文档已是 revision 1，配方第一条基于 revision 0 → 守卫必须拦截
    const outcome = replayRecipe(bus.document(), recipeOf(commandsFor(rotorId)), {
      busOptions: deterministicBusOptions()
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe('E_REVISION_CONFLICT');
    expect(outcome.skipped).toHaveLength(0);
    // 文档必须没被改动
    expect(bus.revision()).toBe(1);
  });

  it('stopOnError:true 时尽力重放并列出被跳过的命令（禁止静默忽略）', () => {
    const baseDocument = createEmptyTestDocument('尽力重放');
    const bus = createCommandBus(baseDocument, deterministicBusOptions());
    bus.commit(
      [
        {
          schema: 'fastlda.command/v1',
          type: 'doc.init_from_template',
          payload: { templateId: 'quad_x_v1' },
          source: 'user',
          baseRevision: 0
        }
      ],
      { source: 'user' }
    );
    const rotorId = firstIdOf(bus.document(), 'rot');
    const outcome = replayRecipe(bus.document(), recipeOf(commandsFor(rotorId)), {
      stopOnError: true,
      overrideBaseRevision: true,
      busOptions: deterministicBusOptions()
    });
    // 第一条命令要往"非空文档"里套模板 → 必然失败，但必须被记录而不是静默跳过
    expect(outcome.skipped.length).toBeGreaterThan(0);
    expect(outcome.ok).toBe(false);
    expect(outcome.skipped[0]?.error.code).toBeDefined();
  });

  it('拒绝未知家族与空配方', () => {
    const baseDocument = createEmptyTestDocument();
    const unknown = replayRecipe(
      baseDocument,
      { schema: 'fastlda.recipe/v9', schemaVersion: 1, commands: [] } as unknown as DesignRecipe,
      { busOptions: deterministicBusOptions() }
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('E_SCHEMA');

    const empty = replayRecipe(baseDocument, recipeOf([]), { busOptions: deterministicBusOptions() });
    expect(empty.ok).toBe(true);
    expect(empty.applied).toBe(0);
  });

  it('createRecipe 产出合法配方信封（schema/schemaVersion 固定）', () => {
    const recipe = createRecipe({
      commands: commandsFor('rot_x'),
      baseRevision: 0,
      name: '四旋翼基线',
      createdAtMs: 0
    });
    expect(recipe.schema).toBe(RECIPE_SCHEMA);
    expect(recipe.schemaVersion).toBe(1);
    expect(recipe.commands).toHaveLength(2);
    expect(recipe.meta?.name).toBe('四旋翼基线');
  });
});
