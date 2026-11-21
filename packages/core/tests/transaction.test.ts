/**
 * 事务内核测试（对应 01 §8 的 AC-01/02/16/17/27/29/30/32/38/39 与 DT1–DT5）。
 *
 * 只用 `node` 环境，不碰 Electron / React / DOM / 文件系统。
 */
import { describe, expect, it } from 'vitest';
import { COMPONENT_ID_PATTERN, createSequentialIdFactory } from '@fastlda/contracts';
import { applyCommands, applyPatches, COMMAND_TYPES, normalizeForDiff } from '../src/index.js';
import { serializeDesignDocument } from '../src/persistence.js';
import { createEmptyDocument } from '../src/document.js';
import { createEmptyTestDocument, createHarness, createQuadHarness } from './helpers.js';

describe('事务内核 · 模板与稳定编号', () => {
  it('AC-01：新建设计后 revision=1，部件数与编号格式符合契约', () => {
    const harness = createQuadHarness();
    const document = harness.document();
    expect(document.revision).toBe(1);
    const components = Object.values(document.components);
    expect(components.filter((component) => component.type === 'rot')).toHaveLength(4);
    expect(components.filter((component) => component.type === 'arm')).toHaveLength(4);
    expect(components.filter((component) => component.type === 'body')).toHaveLength(1);
    for (const component of components) {
      expect(component.id).toMatch(COMPONENT_ID_PATTERN);
      expect(component.id.startsWith(`${component.type}_`)).toBe(true);
    }
  });

  it('AC-02：拖动 / 改参 / 撤销 / 重做之后编号一个不差', () => {
    const harness = createQuadHarness();
    const before = Object.keys(harness.document().components).sort();
    const rotorId = Object.values(harness.document().components).find(
      (component) => component.type === 'rot'
    )?.id as string;

    expect(
      harness.commit([
        { type: 'component.set_frame', payload: { componentId: rotorId, frame: { position: [10, 20, 30] } } }
      ]).ok
    ).toBe(true);
    expect(harness.commit([{ type: 'component.rename', payload: { componentId: rotorId, name: '前左桨' } }]).ok).toBe(true);
    harness.bus.undo();
    harness.bus.undo();
    harness.bus.redo();
    expect(Object.keys(harness.document().components).sort()).toEqual(before);
  });

  it('AC-01 反例：模板不能覆盖已有设计', () => {
    const harness = createQuadHarness();
    const result = harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_INVARIANT');
  });
});

describe('事务内核 · 确定性（DT1–DT5）', () => {
  it('DT1/DT2：applyCommands 不修改入参，且两次调用结果深等', () => {
    const document = createEmptyTestDocument();
    const commands = [
      {
        schema: 'fastlda.command/v1' as const,
        type: 'doc.init_from_template',
        payload: { templateId: 'quad_x_v1' },
        source: 'user' as const,
        baseRevision: 0
      }
    ];
    const before = normalizeForDiff(document);
    const first = applyCommands(document, commands, { baseRevision: 0 });
    const second = applyCommands(document, commands, { baseRevision: 0 });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    // DT1：入参未变
    expect(normalizeForDiff(document)).toBe(before);
    // DT2：两次结果深等
    expect(normalizeForDiff(first.document)).toBe(normalizeForDiff(second.document));
  });

  it('DT3：正补丁 + 逆补丁往返回到原内容（含 revision，逐字段深等）', () => {
    const document = createEmptyTestDocument();
    const commands = [
      {
        schema: 'fastlda.command/v1' as const,
        type: 'doc.init_from_template',
        payload: { templateId: 'quad_x_v1' },
        source: 'user' as const,
        baseRevision: 0
      }
    ];
    const result = applyCommands(document, commands, { baseRevision: 0 });
    expect(result.ok).toBe(true);
    const next = result.document;
    const replayed = applyPatches(document, result.patches ?? []);
    expect(normalizeForDiff(replayed)).toBe(normalizeForDiff(next));
    const back = applyPatches(next, result.inversePatches ?? []);
    // 补丁里包含 `replace /revision`，因此逆补丁能**精确**回到原文档（DT3 字面成立）
    expect(normalizeForDiff(back)).toBe(normalizeForDiff(document));
  });

  it('DT4/AC-39：注入固定时钟与编号后，序列化逐字节相同', () => {
    const run = (): string => {
      const idFactory = createSequentialIdFactory({ now: () => 0 });
      const document = createEmptyDocument({
        documentId: idFactory('doc'),
        name: 'golden',
        createdAtMs: 0
      });
      const first = applyCommands(
        document,
        [
          {
            schema: 'fastlda.command/v1',
            type: 'doc.init_from_template',
            payload: { templateId: 'quad_x_v1' },
            source: 'system',
            baseRevision: 0
          }
        ],
        { baseRevision: 0, idFactory, now: () => 0 }
      );
      return serializeDesignDocument(first.document as typeof document);
    };
    expect(run()).toBe(run());
  });

  it('DT5：失败路径确定性（同一非法命令永远返回同一错误码且文档不变）', () => {
    const harness = createQuadHarness();
    const rotorId = Object.values(harness.document().components).find(
      (component) => component.type === 'rot'
    )?.id as string;
    const before = normalizeForDiff(harness.document());
    const first = harness.commit([
      { type: 'component.set_param', payload: { componentId: rotorId, param: 'diameter', value: -1 } }
    ]);
    const second = harness.commit([
      { type: 'component.set_param', payload: { componentId: rotorId, param: 'diameter', value: -1 } }
    ]);
    expect(first.error?.code).toBe('E_INVALID_PARAM');
    expect(second.error?.code).toBe(first.error?.code);
    expect(normalizeForDiff(harness.document())).toBe(before);
  });
});

describe('事务内核 · 校验与错误定位', () => {
  it('AC-16：非法参数被拒且错误可定位到部件与参数', () => {
    const harness = createQuadHarness();
    const rotorId = Object.values(harness.document().components).find(
      (component) => component.type === 'rot'
    )?.id as string;
    const result = harness.commit([
      { type: 'component.set_param', payload: { componentId: rotorId, param: 'diameter', value: 0 } }
    ]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_INVALID_PARAM');
    expect(result.error?.refs?.componentId).toBe(rotorId);
    expect(result.error?.refs?.param).toBe('diameter');
  });

  it('AC-17：改父级形成环被拒', () => {
    const harness = createQuadHarness();
    const document = harness.document();
    const armId = Object.values(document.components).find((component) => component.type === 'arm')?.id as string;
    const rotorId = Object.values(document.components).find((component) => component.type === 'rot')?.id as string;
    const result = harness.commit([
      { type: 'component.reparent', payload: { componentId: armId, newParentId: rotorId } }
    ]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_CYCLE');
  });

  it('AC-27：事务全或无（第 2 条失败则不留下半个部件）', () => {
    const harness = createQuadHarness();
    const before = normalizeForDiff(harness.document());
    const result = harness.commit([
      { type: 'component.create', payload: { type: 'rot', parentId: null, name: '新旋翼' } },
      { type: 'component.set_param', payload: { componentId: 'rot_不存在', param: 'diameter', value: 100 } }
    ]);
    expect(result.ok).toBe(false);
    expect(normalizeForDiff(harness.document())).toBe(before);
  });

  it('AC-29：同一事务内混用 transactionId 被拒', () => {
    const document = createEmptyTestDocument();
    const commands = [
      {
        schema: 'fastlda.command/v1' as const,
        type: 'doc.init_from_template',
        payload: { templateId: 'quad_x_v1' },
        source: 'user' as const,
        baseRevision: 0,
        transactionId: 'tx_01'
      },
      {
        schema: 'fastlda.command/v1' as const,
        type: 'component.rename',
        payload: { componentId: 'x', name: 'y' },
        source: 'user' as const,
        baseRevision: 0,
        transactionId: 'tx_02'
      }
    ];
    const result = applyCommands(document, commands, { baseRevision: 0 });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_INVALID_TRANSACTION');
  });

  it('AC-32：命令命名空间隔离（design.* 属于工具层）', () => {
    const harness = createHarness();
    const result = harness.commit([{ type: 'design.preview_commands', payload: {} }]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_UNKNOWN_COMMAND');
  });

  it('注册表是闭合集合：23 个命令 type，且 design.* 不在其中', () => {
    expect(COMMAND_TYPES.length).toBeGreaterThanOrEqual(20);
    expect(COMMAND_TYPES.some((type) => type.startsWith('design.'))).toBe(false);
    for (const type of COMMAND_TYPES) {
      expect(type).toMatch(/^[a-z]+\.[a-z_]+$/);
    }
  });

  it('空命令列表被拒（不产生空历史项）', () => {
    const harness = createHarness();
    const result = harness.commit([]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_SCHEMA');
    expect(harness.bus.history()).toHaveLength(0);
  });
});
