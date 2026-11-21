/**
 * 领域规则测试：布局关系、参数链接、翼面两模式、翼型许可、缩放策略、安装意图、资产替换事务
 * （对应 01 §8 的 AC-12/13/15/43/44/45/46/47/49/51）。
 */
import { describe, expect, it } from 'vitest';
import { normalizeForDiff } from '../src/index.js';
import { createHarness, createQuadHarness } from './helpers.js';

/** 一份设计文档（用于取部件）。 */
type Doc = ReturnType<ReturnType<typeof createHarness>['document']>;

function rotorIdOf(document: Doc): string {
  return Object.values(document.components).find((component) => component.type === 'rot')?.id as string;
}

describe('布局关系（AC-12 / AC-15）', () => {
  it('AC-15：共轴间距由规则派生，改规则后位置随之变化，一次 undo 回到原间距', () => {
    const harness = createQuadHarness();
    const bodyId = Object.values(harness.document().components).find((c) => c.type === 'body')?.id as string;
    const created = harness.commit([
      { type: 'component.create', payload: { type: 'rot', parentId: bodyId, name: '上桨', clientId: 'upper', params: { diameter: 300, bladeCount: 2 } } },
      { type: 'component.create', payload: { type: 'rot', parentId: bodyId, name: '下桨', clientId: 'lower', params: { diameter: 300, bladeCount: 2 } } }
    ]);
    expect(created.ok).toBe(true);
    const upper = created.created?.['upper'] as string;
    const lower = created.created?.['lower'] as string;

    const relationResult = harness.commit([
      {
        type: 'relation.upsert',
        payload: {
          kind: 'coaxial',
          memberIds: [upper, lower],
          rule: { spacingMm: 300, stackAxis: 'z' },
          linkPolicy: 'independent'
        }
      }
    ]);
    expect(relationResult.ok).toBe(true);
    expect(harness.document().components[lower]?.frame.position[2]).toBe(300);

    const relationId = Object.keys(harness.document().relations)[0] as string;
    const updated = harness.commit([
      { type: 'relation.update_rule', payload: { relationId, rulePatch: { spacingMm: 420 } } }
    ]);
    expect(updated.ok).toBe(true);
    expect(harness.document().components[lower]?.frame.position[2]).toBe(420);

    harness.bus.undo();
    expect(harness.document().components[lower]?.frame.position[2]).toBe(300);
  });

  it('AC-12：instance 策略下改一侧参数，另一侧同一事务内跟随', () => {
    const harness = createQuadHarness();
    const bodyId = Object.values(harness.document().components).find((c) => c.type === 'body')?.id as string;
    const created = harness.commit([
      { type: 'component.create', payload: { type: 'arm', parentId: bodyId, name: '左机臂', clientId: 'left', params: { diameter: 16, armLength: 300 } } },
      { type: 'component.create', payload: { type: 'arm', parentId: bodyId, name: '右机臂', clientId: 'right', params: { diameter: 16, armLength: 300 } } }
    ]);
    expect(created.ok).toBe(true);
    const left = created.created?.['left'] as string;
    const right = created.created?.['right'] as string;

    const relation = harness.commit([
      { type: 'relation.upsert', payload: { kind: 'mirror', memberIds: [left, right], rule: { plane: 'yz' }, linkPolicy: 'instance' } }
    ]);
    expect(relation.ok).toBe(true);

    const changed = harness.commit([
      { type: 'component.set_param', payload: { componentId: left, param: 'diameter', value: 22 } }
    ]);
    expect(changed.ok).toBe(true);
    expect(harness.document().components[left]?.params['diameter']).toBe(22);
    expect(harness.document().components[right]?.params['diameter']).toBe(22);
    expect(harness.document().components[right]?.paramSources['diameter']?.kind).toBe('rule');
  });
});

describe('参数链接（AC-13）', () => {
  it('建立带表达式的链接、断开后把当前值固化为 manual', () => {
    const harness = createQuadHarness();
    const bodyId = Object.values(harness.document().components).find((c) => c.type === 'body')?.id as string;
    const created = harness.commit([
      { type: 'component.create', payload: { type: 'rot', parentId: bodyId, name: '基准桨', clientId: 'a', params: { diameter: 300 } } },
      { type: 'component.create', payload: { type: 'rot', parentId: bodyId, name: '从属桨', clientId: 'b', params: { diameter: 300 } } }
    ]);
    expect(created.ok).toBe(true);
    const a = created.created?.['a'] as string;
    const b = created.created?.['b'] as string;

    const linked = harness.commit([
      {
        type: 'link.upsert',
        payload: {
          from: { scope: 'component', componentId: a, param: 'diameter' },
          to: { componentId: b, param: 'diameter' },
          expr: 'x * 2'
        }
      }
    ]);
    expect(linked.ok).toBe(true);
    expect(harness.document().components[b]?.params['diameter']).toBe(600);
    expect(harness.document().components[b]?.paramSources['diameter']?.kind).toBe('link');

    const linkId = Object.keys(harness.document().links)[0] as string;
    const removed = harness.commit([{ type: 'link.remove', payload: { linkId } }]);
    expect(removed.ok).toBe(true);
    expect(harness.document().components[b]?.params['diameter']).toBe(600);
    expect(harness.document().components[b]?.paramSources['diameter']?.kind).toBe('manual');

    // 断开后源变化不再影响目标
    harness.commit([{ type: 'component.set_param', payload: { componentId: a, param: 'diameter', value: 500 } }]);
    expect(harness.document().components[b]?.params['diameter']).toBe(600);

    // 撤销回到链接仍然生效的状态
    harness.bus.undo();
    harness.bus.undo();
    expect(harness.document().links[linkId]).toBeDefined();
  });

  it('表达式禁用 eval：非法表达式被拒绝', () => {
    const harness = createQuadHarness();
    const rotorId = rotorIdOf(harness.document());
    const result = harness.commit([
      {
        type: 'link.upsert',
        payload: {
          from: { scope: 'component', componentId: rotorId, param: 'diameter' },
          to: { componentId: rotorId, param: 'diameter' },
          expr: 'process.exit(1)'
        }
      }
    ]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_SCHEMA');
  });
});

describe('翼面两模式（AC-45 / AC-46 / AC-47）', () => {
  function createWingHarness(): { harness: ReturnType<typeof createHarness>; wingId: string } {
    const harness = createHarness();
    const init = harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }]);
    expect(init.ok).toBe(true);
    const wing = Object.values(harness.document().components).find(
      (component) => component.type === 'wing' && component.role === 'main_wing'
    );
    return { harness, wingId: wing?.id as string };
  }

  it('AC-45：模板 → 截面会把派生截面物化，并删除模板标量', () => {
    const { harness, wingId } = createWingHarness();
    const before = harness.document().components[wingId];
    expect(before?.params['span']).toBe(1200);
    expect(before?.params['sections']).toBeUndefined();

    const switched = harness.commit([{ type: 'wing.set_mode', payload: { componentId: wingId, mode: 'sections' } }]);
    expect(switched.ok).toBe(true);
    const after = harness.document().components[wingId];
    expect(after?.params['wingMode']).toBe('sections');
    expect(after?.params['span']).toBeUndefined();
    const sections = after?.params['sections'] as unknown[];
    expect(sections.length).toBeGreaterThanOrEqual(2);

    harness.bus.undo();
    expect(harness.document().components[wingId]?.params['span']).toBe(1200);
    expect(harness.document().components[wingId]?.params['sections']).toBeUndefined();
  });

  it('AC-46：退回模板必须显式确认', () => {
    const { harness, wingId } = createWingHarness();
    harness.commit([{ type: 'wing.set_mode', payload: { componentId: wingId, mode: 'sections' } }]);
    const revision = harness.revision();

    const rejected = harness.commit([{ type: 'wing.set_mode', payload: { componentId: wingId, mode: 'template' } }]);
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('E_WING_MODE_CONFIRM');
    expect(harness.revision()).toBe(revision);

    const confirmed = harness.commit([
      { type: 'wing.set_mode', payload: { componentId: wingId, mode: 'template', confirmDiscardEdits: true } }
    ]);
    expect(confirmed.ok).toBe(true);
    expect(harness.document().components[wingId]?.params['sections']).toBeUndefined();
  });

  it('AC-47：截面站位必须递增，且至少保留 2 个截面', () => {
    const { harness, wingId } = createWingHarness();
    harness.commit([{ type: 'wing.set_mode', payload: { componentId: wingId, mode: 'sections' } }]);
    const sections = harness.document().components[wingId]?.params['sections'] as { sid: string; stationSpan: number }[];

    const badOrder = harness.commit([
      {
        type: 'wing.add_section',
        payload: { componentId: wingId, section: { stationSpan: -10, chord: 100 } }
      }
    ]);
    expect(badOrder.ok).toBe(false);
    expect(badOrder.error?.code).toBe('E_SECTION_ORDER');

    const firstSid = sections[0]?.sid as string;
    const secondSid = sections[1]?.sid as string;
    expect(harness.commit([{ type: 'wing.remove_section', payload: { componentId: wingId, sid: secondSid } }]).ok).toBe(true);
    const last = harness.commit([{ type: 'wing.remove_section', payload: { componentId: wingId, sid: firstSid } }]);
    expect(last.ok).toBe(false);
    expect(last.error?.code).toBe('E_INVARIANT');
  });
});

describe('翼型与资产（AC-49 / AC-43）', () => {
  it('AC-49：无来源许可的翼型被拒绝入库', () => {
    const harness = createQuadHarness();
    const result = harness.commit([
      {
        type: 'airfoil.register',
        payload: {
          airfoil: {
            id: 'af_test',
            name: '来路不明',
            source: 'selig',
            contentHash: 'hash:test',
            upperPts: [[0, 0], [1, 0]],
            lowerPts: [[0, 0], [1, 0]]
          }
        }
      }
    ]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('E_AIRFOIL_LICENSE');
  });

  it('AC-43：资产替换与参数修改在同一事务内，一次 undo 全部回退', () => {
    const harness = createQuadHarness();
    const rotorId = rotorIdOf(harness.document());
    const originalDiameter = harness.document().components[rotorId]?.params['diameter'];
    const asset = {
      id: 'ast_imported01',
      category: 'rot',
      source: 'user',
      modelUri: 'asset://user/xxx.glb',
      units: 'mm',
      originPolicy: 'hub_center',
      anchors: { hub_center: [0, 0, 0] },
      license: { name: 'CC0-1.0' },
      contentHash: 'sha256:deadbeef'
    };
    const replaced = harness.commit([
      {
        type: 'asset.replace_component_asset',
        payload: {
          componentId: rotorId,
          assetId: asset.id,
          asset,
          params: { diameter: 610 }
        }
      }
    ]);
    expect(replaced.ok).toBe(true);
    expect(harness.document().components[rotorId]?.assetId).toBe(asset.id);
    expect(harness.document().components[rotorId]?.params['diameter']).toBe(610);
    expect(harness.document().components[rotorId]?.geometry).toBeUndefined();

    harness.bus.undo();
    expect(harness.document().components[rotorId]?.assetId).toBeUndefined();
    expect(harness.document().components[rotorId]?.params['diameter']).toBe(originalDiameter);
    expect(harness.document().assets[asset.id]).toBeUndefined();
  });
});

describe('缩放与安装意图（AC-44 / AC-51）', () => {
  it('AC-51：参数化部件禁止网格缩放，导入部件允许等比或单轴缩放', () => {
    const harness = createQuadHarness();
    const rotorId = rotorIdOf(harness.document());

    const parametric = harness.commit([
      { type: 'component.set_frame', payload: { componentId: rotorId, frame: { scale: [2, 2, 2] } } }
    ]);
    expect(parametric.ok).toBe(false);
    expect(parametric.error?.code).toBe('E_SCALE_NOT_ALLOWED');

    const created = harness.commit([
      { type: 'component.create', payload: { type: 'misc', parentId: null, name: '导入件', clientId: 'imported' } }
    ]);
    expect(created.ok).toBe(true);
    const importedId = created.created?.['imported'] as string;

    const nonUniform = harness.commit([
      { type: 'component.set_frame', payload: { componentId: importedId, frame: { scale: [1, 2, 3] } } }
    ]);
    expect(nonUniform.ok).toBe(true);
    expect(harness.document().components[importedId]?.frame.scale).toEqual([1, 2, 3]);

    const uniform = harness.commit([
      { type: 'component.set_frame', payload: { componentId: importedId, frame: { scale: [2, 2, 2] } } }
    ]);
    expect(uniform.ok).toBe(true);
    expect(harness.document().components[importedId]?.frame.scale).toEqual([2, 2, 2]);
  });

  it('AC-44：改安装意图不移动任何几何', () => {
    const harness = createQuadHarness();
    const rotorId = rotorIdOf(harness.document());
    const before = normalizeForDiff(harness.document().components[rotorId]?.frame);
    const result = harness.commit([
      {
        type: 'component.set_mount',
        payload: { componentId: rotorId, mount: { mode: 'anchored', parentAnchor: 'tip', toleranceMm: 5 } }
      }
    ]);
    expect(result.ok).toBe(true);
    expect(normalizeForDiff(harness.document().components[rotorId]?.frame)).toBe(before);
    expect(harness.document().components[rotorId]?.mount?.mode).toBe('anchored');
  });
});
