/**
 * 保存 / 加载 / 迁移 / 序列化（01 §6.8 / §6.9；AC-19、AC-36、AC-37、DT4）。
 *
 * 这些用例覆盖"保存恢复最小闭环"的内核侧：序列化必须逐字节稳定，加载管线必须
 * **明确拒绝**更高版本（不做尽力解析）、保留未知字段、并把结构问题与不变量问题区分开。
 */
import { describe, expect, it } from 'vitest';
import { DESIGN_SCHEMA_VERSION, FastLDAError } from '@fastlda/contracts';
import {
  DESIGN_MIGRATIONS,
  checkDesignDocumentShape,
  loadDesignDocument,
  migrateDesignDocument,
  projectMetaFormatVersion,
  serializeDesignDocument
} from '../src/persistence.js';
import { normalizeForDiff } from '../src/structural.js';
import { createEmptyTestDocument, createQuadHarness } from './helpers.js';

/** 把文档序列化后当成"原始 JSON"再解析回来，便于注入坏字段。 */
function asRaw(document: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
}

describe('序列化（DT4）', () => {
  it('同一文档两次序列化逐字节相同', () => {
    const document = createQuadHarness().document();
    expect(serializeDesignDocument(document)).toBe(serializeDesignDocument(document));
  });

  it('键序稳定：同一内容的不同键插入顺序序列化结果相同', () => {
    const document = createQuadHarness().document();
    const raw = asRaw(document);
    // 反转顶层键的插入顺序
    const reordered: Record<string, unknown> = {};
    for (const key of Object.keys(raw).reverse()) reordered[key] = raw[key];
    expect(serializeDesignDocument(reordered as unknown as typeof document)).toBe(
      serializeDesignDocument(document)
    );
  });

  it('meta.json 的 formatVersion 与 design.json 的 schema 强一致', () => {
    expect(projectMetaFormatVersion()).toBe('fastlda.design/v1');
  });
});

describe('加载管线（AC-19 / AC-36 / AC-37）', () => {
  it('AC-19：序列化 → 解析 → 加载后文档深等', () => {
    const document = createQuadHarness().document();
    const loaded = loadDesignDocument(serializeDesignDocument(document));
    expect(loaded.ok).toBe(true);
    expect(loaded.migratedFrom).toBe(DESIGN_SCHEMA_VERSION);
    expect(normalizeForDiff(loaded.document)).toBe(normalizeForDiff(document));
  });

  it('AC-36：更高的 MAJOR（v2）被明确拒绝，不做尽力解析，并给出结构化信号', () => {
    const raw = asRaw(createQuadHarness().document());
    raw['schema'] = 'fastlda.design/v2';
    const loaded = loadDesignDocument(raw);
    expect(loaded.ok).toBe(false);
    expect(loaded.error?.code).toBe('E_SCHEMA');
    expect(loaded.error?.message).toContain('更高版本');
    // 结构化信号：调用方据此把"需要升级应用"与"文件损坏"分成两种文案，**不必匹配消息文本**
    expect(loaded.unsupportedVersion).toBe(true);
    // 未知家族同样拒绝，但不属于"版本更高"
    const unknown = loadDesignDocument({ ...raw, schema: 'other.format/v1' });
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('E_SCHEMA');
    expect(unknown.unsupportedVersion).toBeUndefined();
  });

  it('JSON 解析失败 → E_SCHEMA（应进入只读抢救模式），不抛异常', () => {
    const loaded = loadDesignDocument('{ 这不是 JSON');
    expect(loaded.ok).toBe(false);
    expect(loaded.error?.code).toBe('E_SCHEMA');
    expect(loaded.document).toBeUndefined();
  });

  it('AC-37：未知字段原样保留，迁移幂等', () => {
    const raw = asRaw(createQuadHarness().document());
    raw['x_vendor'] = { owner: 'vendor', note: '不要丢' };
    raw['schemaVersion'] = DESIGN_SCHEMA_VERSION;

    const first = migrateDesignDocument(raw);
    expect(first.migratedFrom).toBe(DESIGN_SCHEMA_VERSION);
    expect(first.document['x_vendor']).toEqual({ owner: 'vendor', note: '不要丢' });

    const second = migrateDesignDocument(first.document);
    expect(normalizeForDiff(second.document)).toBe(normalizeForDiff(first.document));

    const loaded = loadDesignDocument(raw);
    expect(loaded.ok).toBe(true);
    expect((loaded.document as unknown as Record<string, unknown>)['x_vendor']).toEqual({
      owner: 'vendor',
      note: '不要丢'
    });
  });

  it('迁移注册表覆盖当前版本（1→1 恒等占位，链路可用）', () => {
    expect(DESIGN_MIGRATIONS.length).toBeGreaterThan(0);
    const target = DESIGN_MIGRATIONS[DESIGN_MIGRATIONS.length - 1];
    expect(target?.to).toBe(DESIGN_SCHEMA_VERSION);
  });

  it('结构问题 → E_SCHEMA（缺 rootOrder / documentId 不合规）', () => {
    const missingRootOrder = asRaw(createQuadHarness().document());
    delete missingRootOrder['rootOrder'];
    expect(loadDesignDocument(missingRootOrder).error?.code).toBe('E_SCHEMA');

    const badDocumentId = asRaw(createQuadHarness().document());
    badDocumentId['documentId'] = 'not-a-doc-id';
    expect(loadDesignDocument(badDocumentId).error?.code).toBe('E_SCHEMA');
  });

  it('AC-18：悬空链接属于不变量问题（E_DANGLING_LINK），并拒绝进入可编辑态', () => {
    const raw = asRaw(createQuadHarness().document());
    // 合法编号格式但**不存在**的部件：结构校验能过，不变量必须拦住
    const danglingLinkId = 'lnk_01J9Z8K3Q7W2X1ABCDEFGHJKMN';
    raw['links'] = {
      [danglingLinkId]: {
        id: danglingLinkId,
        from: { scope: 'global', key: '不存在的全局变量' },
        to: { componentId: 'rot_01J9Z8K3Q7W2X1ABCDEFGHJKMN', param: 'diameter' },
        enabled: true
      }
    };
    const loaded = loadDesignDocument(raw);
    expect(loaded.ok).toBe(false);
    expect(loaded.document).toBeUndefined();
    expect(loaded.error?.code).toBe('E_DANGLING_LINK');
    // 不变量违反必须带可定位信息（AC-52）
    expect(loaded.violations.some((violation) => violation.invariant === 'I3')).toBe(true);
  });

  it('更高的小版本（schemaVersion > 当前）→ 可读但标记为只读（对齐 05 的 CHK-VER-03）', () => {
    const raw = asRaw(createQuadHarness().document());
    raw['schemaVersion'] = DESIGN_SCHEMA_VERSION + 1;
    raw['x_future_field'] = { from: 'future' };
    const loaded = loadDesignDocument(raw);
    expect(loaded.ok).toBe(true);
    expect(loaded.newerMinorVersion).toBe(true);
    expect(loaded.readOnly).toBe(true);
    expect(loaded.migratedFrom).toBe(DESIGN_SCHEMA_VERSION + 1);
  });

  it('当前小版本 → 不携带只读标志（可正常编辑保存）', () => {
    const loaded = loadDesignDocument(asRaw(createQuadHarness().document()));
    expect(loaded.ok).toBe(true);
    expect(loaded.newerMinorVersion).toBeUndefined();
    expect(loaded.readOnly).toBeUndefined();
  });

  it('checkDesignDocumentShape 失败时抛 FastLDAError（供主进程装配用）', () => {
    expect(() => checkDesignDocumentShape({})).toThrow(FastLDAError);
    const empty = createEmptyTestDocument();
    expect(() => checkDesignDocumentShape(empty)).not.toThrow();
  });
});
