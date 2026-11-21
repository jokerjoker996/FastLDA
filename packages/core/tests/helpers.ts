/**
 * 内核测试夹具（**只被 `.test.ts` 引用**，不含断言）。
 *
 * 约定：所有编号与时钟都是**注入的确定性来源**，因此任意断言可逐字节复现（DT4）。
 */
import type {
  CommandBus,
  CommandResult,
  CommitOptions,
  DesignCommand,
  FastLDADocument
} from '@fastlda/contracts';
import { createSequentialIdFactory } from '@fastlda/contracts';
import { createEmptyDocument } from '../src/document.js';
import { createCommandBus, type CommandBusOptions, type FastLDACommandBus } from '../src/bus.js';

/** 固定的时钟（每次调用 +1ms，便于测 mergeKey 时间窗）。 */
export function createFakeClock(start = 0, step = 1): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => {
      const value = current;
      current += step;
      return value;
    },
    advance: (ms: number) => {
      current += ms;
    }
  };
}

/** 新建一份空文档（编号与时间确定性）。 */
export function createEmptyTestDocument(name = '测试设计'): FastLDADocument {
  const idFactory = createSequentialIdFactory();
  return createEmptyDocument({
    documentId: idFactory('doc'),
    name,
    createdAtMs: 0,
    appVersion: '0.1.0'
  });
}

/** 一条命令信封（`baseRevision` 必填，避免守卫误伤）。 */
export function cmd(
  type: string,
  payload: Record<string, unknown>,
  baseRevision: number,
  extra: Partial<DesignCommand> = {}
): DesignCommand {
  return {
    schema: 'fastlda.command/v1',
    type,
    payload,
    source: 'user',
    baseRevision,
    ...extra
  };
}

/** 测试用的精简命令描述（`baseRevision` 由 harness 自动补齐）。 */
export interface CommandInput {
  type: string;
  payload: Record<string, unknown>;
}

/** 测试壳：把"当前 revision"自动填进命令，避免每个用例都手动对齐版本号。 */
export interface Harness {
  bus: FastLDACommandBus;
  revision(): number;
  document(): FastLDADocument;
  commit(commands: CommandInput[], options?: Partial<{ source: 'user' | 'ai' | 'import' | 'system'; label: string; mergeKey: string; baseRevision: number }>): CommandResult;
  preview(commands: CommandInput[]): ReturnType<CommandBus['preview']>;
}

/** 创建测试壳。 */
export function createHarness(
  initial?: FastLDADocument,
  options: Partial<CommandBusOptions> = {}
): Harness {
  const idFactory = options.idFactory ?? createSequentialIdFactory();
  const now = options.now ?? (() => 0);
  const bus = createCommandBus(initial ?? createEmptyTestDocument(), {
    idFactory,
    now,
    historyLimit: options.historyLimit ?? 100
  });
  return {
    bus,
    revision: () => bus.revision(),
    document: () => bus.document(),
    commit(commands, commitOptions) {
      const baseRevision = commitOptions?.baseRevision ?? bus.revision();
      const opts: CommitOptions = { source: commitOptions?.source ?? 'user', baseRevision };
      if (commitOptions?.label !== undefined) opts.label = commitOptions.label;
      if (commitOptions?.mergeKey !== undefined) opts.mergeKey = commitOptions.mergeKey;
      return bus.commit(
        commands.map((item) => cmd(item.type, item.payload, baseRevision)),
        opts
      );
    },
    preview(commands) {
      const baseRevision = bus.revision();
      return bus.preview(
        commands.map((item) => cmd(item.type, item.payload, baseRevision)),
        { source: 'user', baseRevision }
      );
    }
  };
}

/** 建一个四旋翼（`quad_x_v1`），返回测试壳与常用编号。 */
export function createQuadHarness(options: Partial<CommandBusOptions> = {}): Harness & {
  bodyId: string;
  armIds: string[];
  rotorIds: string[];
} {
  const harness = createHarness(undefined, options);
  const result = harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'quad_x_v1' } }]);
  if (!result.ok) {
    throw new Error(`模板初始化失败：${result.error?.code} ${result.error?.message}`);
  }
  const document = harness.document();
  const bodyId = Object.values(document.components).find((component) => component.type === 'body')?.id ?? '';
  const armIds = Object.values(document.components)
    .filter((component) => component.type === 'arm')
    .map((component) => component.id);
  const rotorIds = Object.values(document.components)
    .filter((component) => component.type === 'rot')
    .map((component) => component.id);
  return { ...harness, bodyId, armIds, rotorIds };
}

/** 取第一个指定类型的部件编号（测试里常用）。 */
export function firstIdOf(document: FastLDADocument, type: string): string {
  for (const id of Object.keys(document.components)) {
    if (document.components[id]?.type === type) return id;
  }
  return '';
}

/** 深拷贝（测试断言用，避免持有会被替换的引用）。 */
export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
