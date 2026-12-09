/**
 * 命令总线测试：拖动三段式、预览生命周期、撤销重做、版本守卫
 * （对应 01 §8 的 AC-03/05/06/07/08/25/31/33/35）。
 */
import { describe, expect, it } from 'vitest';
import { createSequentialIdFactory } from '@fastlda/contracts';
import { normalizeForDiff } from '../src/index.js';
import { createHarness, createQuadHarness, createFakeClock } from './helpers.js';

/** 一份设计文档（用于取部件）。 */
type Doc = ReturnType<ReturnType<typeof createQuadHarness>['document']>;

function firstRotor(document: Doc): string {
  return Object.values(document.components).find((component) => component.type === 'rot')?.id as string;
}

describe('拖动 = 一次事务（AC-03 / AC-35）', () => {
  it('60 帧 update + commitOnce 只产生 1 个历史项，一次 undo 回到起始位置', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const startPosition = harness.document().components[rotorId]?.frame.position;
    const historyBefore = harness.bus.history().length;
    const revisionBefore = harness.revision();

    const handle = harness.bus.beginDrag('拖动 前左旋翼');
    for (let frame = 0; frame < 60; frame += 1) {
      handle.update([
        {
          schema: 'fastlda.command/v1',
          type: 'component.set_frame',
          payload: { componentId: rotorId, frame: { position: [frame, frame * 2, 0] } },
          source: 'user',
          baseRevision: revisionBefore
        }
      ]);
      // 拖动期间：正式文档的 revision 与历史都不变（AC-35）
      expect(harness.revision()).toBe(revisionBefore);
      expect(harness.bus.history()).toHaveLength(historyBefore);
      expect(handle.shadowDocument().components[rotorId]?.frame.position[0]).toBe(frame);
    }

    const committed = handle.commitOnce();
    expect(committed.ok).toBe(true);
    expect(harness.bus.history()).toHaveLength(historyBefore + 1);
    expect(harness.revision()).toBe(revisionBefore + 1);
    expect(harness.document().components[rotorId]?.frame.position).toEqual([59, 118, 0]);

    harness.bus.undo();
    expect(harness.document().components[rotorId]?.frame.position).toEqual(startPosition);
  });

  it('同一部件的长宽高在拖动中分别更新，不被最后一个参数覆盖', () => {
    const harness = createHarness();
    const created = harness.commit([{
      type: 'component.create',
      payload: { type: 'body', parentId: null, clientId: 'body', params: { length: 600, width: 120, height: 100 } }
    }]);
    expect(created.ok).toBe(true);
    const bodyId = created.created?.['body'] as string;
    const historyBefore = harness.bus.history().length;
    const handle = harness.bus.beginDrag('Ctrl 等比缩放机身');
    const dimensions: Record<string, number> = { length: 600, width: 120, height: 100 };
    const update = (factor: number) => handle.update(['length', 'width', 'height'].map((param) => ({
      schema: 'fastlda.command/v1' as const,
      type: 'component.set_param' as const,
      payload: { componentId: bodyId, param, value: dimensions[param]! * factor },
      source: 'user' as const,
      baseRevision: harness.revision()
    })));
    expect(update(1.5).ok).toBe(true);
    expect(handle.shadowDocument().components[bodyId]?.params).toMatchObject({ length: 900, width: 180, height: 150 });
    expect(update(2).ok).toBe(true);
    expect(handle.shadowDocument().components[bodyId]?.params).toMatchObject({ length: 1200, width: 240, height: 200 });
    expect(handle.commitOnce().ok).toBe(true);
    expect(harness.document().components[bodyId]?.params).toMatchObject({ length: 1200, width: 240, height: 200 });
    expect(harness.bus.history()).toHaveLength(historyBefore + 1);
  });

  it('cancel 后无任何残留', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const before = normalizeForDiff(harness.document());
    const handle = harness.bus.beginDrag('拖动');
    handle.update([
      {
        schema: 'fastlda.command/v1',
        type: 'component.set_frame',
        payload: { componentId: rotorId, frame: { position: [100, 0, 0] } },
        source: 'user',
        baseRevision: harness.revision()
      }
    ]);
    handle.cancel();
    expect(normalizeForDiff(harness.document())).toBe(before);
    expect(handle.active).toBe(false);
    // 取消后再提交无效
    expect(handle.commitOnce().ok).toBe(false);
  });
});

describe('预览生命周期（AC-05 / AC-06 / AC-07 / AC-08 / AC-31）', () => {
  it('AC-05：预览不改文档、不进历史、diff 非空', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const revisionBefore = harness.revision();
    const historyBefore = harness.bus.history().length;
    const session = harness.preview([
      { type: 'component.set_frame', payload: { componentId: rotorId, frame: { position: [5, 5, 5] } } }
    ]);
    expect('shadowDocument' in session).toBe(true);
    expect(harness.revision()).toBe(revisionBefore);
    expect(harness.bus.history()).toHaveLength(historyBefore);
    if ('diff' in session) {
      expect(session.diff.length).toBeGreaterThan(0);
      expect(session.shadowDocument.components[rotorId]?.frame.position).toEqual([5, 5, 5]);
      expect(harness.document().components[rotorId]?.frame.position).not.toEqual([5, 5, 5]);
    }
  });

  it('AC-06：拒绝预览后无残留', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const before = normalizeForDiff(harness.document());
    const session = harness.preview([
      { type: 'component.set_frame', payload: { componentId: rotorId, frame: { position: [9, 9, 9] } } }
    ]);
    if (!('id' in session)) throw new Error('预览创建失败');
    const rejected = harness.bus.rejectPreview(session.id);
    expect(rejected.ok).toBe(true);
    expect(normalizeForDiff(harness.document())).toBe(before);
    expect(harness.bus.previewIds()).toHaveLength(0);
  });

  it('AC-07：接受预览即 1 个事务（revision +1、历史 +1、可撤销）', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const revisionBefore = harness.revision();
    const session = harness.preview([
      { type: 'component.set_frame', payload: { componentId: rotorId, frame: { position: [1, 2, 3] } } }
    ]);
    if (!('id' in session)) throw new Error('预览创建失败');
    const applied = harness.bus.applyPreview(session.id, revisionBefore);
    expect(applied.ok).toBe(true);
    expect(harness.revision()).toBe(revisionBefore + 1);
    expect(harness.document().components[rotorId]?.frame.position).toEqual([1, 2, 3]);
    harness.bus.undo();
    expect(harness.document().components[rotorId]?.frame.position).not.toEqual([1, 2, 3]);
  });

  it('AAA：接受预览沿用预览签发的部件 ID 和 clientId 映射', () => {
    // Arrange：递增工厂确保旧实现会在接受时换 ID。
    let sequence = 0;
    const harness = createHarness(undefined, { idFactory: prefix => `${prefix}_${++sequence}` });
    const session = harness.preview([
      { type: 'component.create', payload: { type: 'body', parentId: null, clientId: 'body', params: { length: 600, width: 120, height: 100 } } },
      { type: 'component.create', payload: { type: 'arm', parentId: null, clientId: 'arm', params: { diameter: 30, taper: 1 } } },
    ]);
    if (!('id' in session)) throw new Error('预览创建失败');
    const bodyId = Object.values(session.shadowDocument.components).find(component => component.type === 'body')?.id;
    const armId = Object.values(session.shadowDocument.components).find(component => component.type === 'arm')?.id;
    // Act
    const applied = harness.bus.applyPreview(session.id, session.baseRevision);
    // Assert
    expect(applied.ok).toBe(true);
    expect(applied.created).toMatchObject({ body: bodyId, arm: armId });
    expect(harness.document().components[bodyId!]?.id).toBe(bodyId);
    expect(harness.document().components[armId!]?.id).toBe(armId);
    expect(Object.keys(harness.document().components)).toHaveLength(2);
  });

  it('AC-08/AC-31：期间提交过后，旧预览被作废且文档不变', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const session = harness.preview([
      { type: 'component.set_frame', payload: { componentId: rotorId, frame: { position: [7, 7, 7] } } }
    ]);
    if (!('id' in session)) throw new Error('预览创建失败');
    const previewBase = session.baseRevision;

    harness.commit([{ type: 'component.rename', payload: { componentId: rotorId, name: '改名一' } }]);
    const afterFirst = normalizeForDiff(harness.document());
    const revisionAfterCommits = harness.revision();

    const applied = harness.bus.applyPreview(session.id, previewBase);
    expect(applied.ok).toBe(false);
    expect(['E_PREVIEW_STALE', 'E_REVISION_CONFLICT']).toContain(applied.error?.code);
    expect(applied.error?.conflict?.expectedRevision).toBe(previewBase);
    expect(applied.error?.conflict?.currentRevision).toBe(revisionAfterCommits);
    expect(normalizeForDiff(harness.document())).toBe(afterFirst);
  });

  it('未知 previewId → E_PREVIEW_NOT_FOUND', () => {
    const harness = createQuadHarness();
    const result = harness.bus.applyPreview('pv_不存在' as never, harness.revision());
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_PREVIEW_NOT_FOUND');
  });
});

describe('版本守卫', () => {
  it('baseRevision 过期 → E_REVISION_CONFLICT，且带 changedComponentIds', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const staleRevision = harness.revision();
    harness.commit([{ type: 'component.rename', payload: { componentId: rotorId, name: '改名' } }]);
    const before = normalizeForDiff(harness.document());
    const result = harness.commit(
      [{ type: 'component.rename', payload: { componentId: rotorId, name: '再次改名' } }],
      { baseRevision: staleRevision }
    );
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_REVISION_CONFLICT');
    expect(result.error?.conflict?.expectedRevision).toBe(staleRevision);
    expect(result.error?.conflict?.currentRevision).toBe(staleRevision + 1);
    expect(normalizeForDiff(harness.document())).toBe(before);
  });

  it('AC-30：重复 transactionId 视为重复提交', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const revision = harness.revision();
    const first = harness.bus.commit(
      [
        {
          schema: 'fastlda.command/v1',
          type: 'component.rename',
          payload: { componentId: rotorId, name: 'A' },
          source: 'user',
          baseRevision: revision,
          transactionId: 'tx_duplicate'
        }
      ],
      { source: 'user' }
    );
    expect(first.ok).toBe(true);
    const revisionAfterFirst = harness.revision();
    const second = harness.bus.commit(
      [
        {
          schema: 'fastlda.command/v1',
          type: 'component.rename',
          payload: { componentId: rotorId, name: 'B' },
          source: 'user',
          baseRevision: revisionAfterFirst,
          transactionId: 'tx_duplicate'
        }
      ],
      { source: 'user' }
    );
    expect(second.ok).toBe(false);
    expect(second.error?.code).toBe('E_INVALID_TRANSACTION');
    expect(harness.revision()).toBe(revisionAfterFirst);
  });
});

describe('历史栈（AC-25 / AC-33 / 撤销恢复选择）', () => {
  it('撤销/重做不倒退 revision（D9）：补丁含 revision 项，但历史回放会过滤它', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    const beforeCommit = harness.revision();
    expect(
      harness.commit([
        { type: 'component.rename', payload: { componentId: rotorId, name: '改名甲' } }
      ]).ok
    ).toBe(true);
    const afterCommit = harness.revision();
    expect(afterCommit).toBe(beforeCommit + 1);

    // 补丁里确实带 revision（DT3 需要），但撤销不能把版本号退回去
    const top = harness.bus.history()[harness.bus.history().length - 1];
    expect(top?.forwardPatches.some((patch) => patch.path.join('.') === 'revision')).toBe(true);

    const undone = harness.bus.undo();
    expect(undone).not.toBeNull();
    expect(harness.revision()).toBe(afterCommit + 1);

    harness.bus.redo();
    expect(harness.revision()).toBe(afterCommit + 2);
  });

  it('AC-25：limit=20 时最多只能撤销 20 步，越界返回 null 且不改文档', () => {
    const harness = createQuadHarness({ historyLimit: 20 });
    const rotorId = firstRotor(harness.document());
    for (let i = 0; i < 100; i += 1) {
      const result = harness.commit([
        { type: 'component.set_frame', payload: { componentId: rotorId, frame: { position: [i, 0, 0] } } }
      ]);
      expect(result.ok).toBe(true);
    }
    const before = normalizeForDiff(harness.document());
    let undone = 0;
    while (harness.bus.undo() !== null) undone += 1;
    expect(undone).toBe(20);
    expect(harness.bus.undo()).toBeNull();
    // 越界 undo 不应改文档
    const after = normalizeForDiff(harness.document());
    expect(harness.bus.undo()).toBeNull();
    expect(normalizeForDiff(harness.document())).toBe(after);
    expect(before).not.toBe(after);
  });

  it('AC-33：同 mergeKey 的连续提交合并为 1 个历史项，但 revision 只增不减', () => {
    const clock = createFakeClock(0, 10);
    const harness = createQuadHarness({ now: clock.now, idFactory: createSequentialIdFactory() });
    const rotorId = firstRotor(harness.document());
    const historyBefore = harness.bus.history().length;
    const revisionBefore = harness.revision();
    const original = harness.document().components[rotorId]?.params['diameter'];

    for (let i = 0; i < 5; i += 1) {
      const result = harness.commit(
        [{ type: 'component.set_param', payload: { componentId: rotorId, param: 'diameter', value: 300 + i } }],
        { mergeKey: 'param:直径' }
      );
      expect(result.ok).toBe(true);
    }
    expect(harness.revision()).toBe(revisionBefore + 5);
    expect(harness.bus.history()).toHaveLength(historyBefore + 1);

    harness.bus.undo();
    // 一次 undo 必须回到"首次输入前"的值
    expect(harness.document().components[rotorId]?.params['diameter']).toBe(original);
  });

  it('撤销恢复选择（D11：selection 只在会话层，但不代表它进文档）', () => {
    const harness = createQuadHarness();
    const rotorId = firstRotor(harness.document());
    harness.bus.setSelection([rotorId]);
    const entry = harness.bus.undo();
    expect(entry).not.toBeNull();
    expect(entry?.selectionBefore).toEqual([]);
    expect(harness.bus.selection()).toEqual([]);
  });
});
