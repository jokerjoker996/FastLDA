/**
 * 契约层测试：稳定编号、单位/轴向换算、会话状态落盘边界、后台任务判定、错误载体。
 *
 * 这些用例是"跨领域"的：几何、交换、AI、界面都依赖同样的结论，因此放在契约包内。
 */
import { describe, expect, it } from 'vitest';
import * as contractsRoot from '../src/index.js';
import {
  ANGLE_SIGN,
  COMPONENT_ID_PATTERN,
  DESIGN_SCHEMA,
  ERROR_CODES,
  FastLDAError,
  INVARIANT_ERROR_CODES,
  MM_TO_M,
  UNITS,
  applyMatrix3,
  createDefaultSessionState,
  createRandomIdFactory,
  createSequentialIdFactory,
  determinant3,
  gltfTransformMatrix,
  gltfYUpToMmZUp,
  idPrefixOf,
  isInvariantErrorCode,
  isValidComponentId,
  judgeJobResult,
  mmZUpToGltfYUp,
  toPersistedSession
} from '../src/index.js';

describe('稳定编号（D7 / AC-01 / AC-02）', () => {
  it('确定性工厂生成的编号符合 `前缀_26 位 Crockford Base32`', () => {
    const factory = createSequentialIdFactory();
    const ids = Array.from({ length: 50 }, () => factory('rot'));
    const set = new Set(ids);
    expect(set.size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(COMPONENT_ID_PATTERN);
      expect(idPrefixOf(id)).toBe('rot');
      expect(isValidComponentId(id, 'rot')).toBe(true);
      // 前缀与 type 必须一致（编号稳定性的一部分）
      expect(isValidComponentId(id, 'arm')).toBe(false);
    }
  });

  it('随机工厂在注入固定时钟下也稳定（时间戳可读）', () => {
    const idFactory = createRandomIdFactory({ now: () => 1_700_000_000_000, random: () => 0.5 });
    const first = idFactory('wing');
    expect(first).toMatch(COMPONENT_ID_PATTERN);
    expect(isValidComponentId(first, 'wing')).toBe(true);
  });

  it('非法编号被拒绝', () => {
    expect(isValidComponentId('rot_123')).toBe(false);
    expect(isValidComponentId('rot_O1J9Z8K3Q7W2X1ABCDEFGHJK')).toBe(false); // 含字母 O
    expect(isValidComponentId('x_01J9Z8K3Q7W2X1ABCDEFGHJK')).toBe(false); // 前缀太短
  });
});

describe('单位与轴向（D2 / D3 / D14）', () => {
  it('内部单位契约固定为 mm + deg', () => {
    expect(UNITS).toEqual({ length: 'mm', angle: 'deg' });
    expect(DESIGN_SCHEMA).toBe('fastlda.design/v1');
  });

  it('glTF 换算的旋转部分行列式为 +1（纯旋转，无镜像，AC-42）', () => {
    const matrix = gltfTransformMatrix();
    // 矩阵含 mm→m 缩放，所以整体行列式 = (0.001)^3
    expect(determinant3(matrix)).toBeCloseTo(MM_TO_M ** 3, 18);
    // 去掉缩放后必须是纯旋转：行列式 = +1
    const rotationOnly = matrix.map((value) => value / MM_TO_M);
    expect(determinant3(rotationOnly)).toBeCloseTo(1, 12);

    // 矩阵作用与逐分量换算必须一致
    const internal: [number, number, number] = [1000, 2000, 3000];
    const viaMatrix = applyMatrix3(matrix, internal);
    const viaFunction = mmZUpToGltfYUp(internal);
    expect(viaFunction[0]).toBeCloseTo(1, 12);
    expect(viaFunction[1]).toBeCloseTo(3, 12);
    expect(viaFunction[2]).toBeCloseTo(-2, 12);
    for (let i = 0; i < 3; i += 1) {
      expect(viaMatrix[i] as number).toBeCloseTo(viaFunction[i] as number, 12);
    }
    expect(MM_TO_M).toBe(0.001);
  });

  it('往返换算回到原值（左右不会互换）', () => {
    const internal: [number, number, number] = [300, -500, 120];
    const roundTrip = gltfYUpToMmZUp(mmZUpToGltfYUp(internal));
    expect(roundTrip[0]).toBeCloseTo(internal[0], 9);
    expect(roundTrip[1]).toBeCloseTo(internal[1], 9);
    expect(roundTrip[2]).toBeCloseTo(internal[2], 9);
    // 左右不对称的夹具：Y 分量取反后不应改变 X（镜像会让 X 变号）
    expect(mmZUpToGltfYUp([300, 0, 0])[0]).toBeCloseTo(0.3, 12);
  });

  it('角度符号表只有一处定义', () => {
    expect(ANGLE_SIGN.dihedral).toBe(1);
    expect(ANGLE_SIGN.twist).toBe(-1);
    expect(ANGLE_SIGN.incidence).toBe(-1);
  });
});

describe('会话状态（D11 / AC-34）', () => {
  it('落盘时剔除 selection，其余字段保留', () => {
    const session = createDefaultSessionState('doc_01', 3);
    session.selection = ['rot_a', 'rot_b'];
    session.hiddenIds = ['rot_c'];
    const persisted = toPersistedSession(session);
    expect('selection' in persisted).toBe(false);
    expect(persisted.hiddenIds).toEqual(['rot_c']);
    expect(persisted.basedOnRevision).toBe(3);
    // 原对象不受影响
    expect(session.selection).toHaveLength(2);
  });
});

describe('后台任务版本守卫（§6.7 / AC-09）', () => {
  const job = {
    id: 'job_1',
    kind: 'export' as const,
    baseRevision: 5,
    startedAtMs: 0,
    cancel: () => undefined
  };

  it('版本一致时接受结果', () => {
    expect(judgeJobResult(job, 5, { ok: true }, false)).toEqual({ kind: 'accept', result: { ok: true } });
  });

  it('版本不一致时只能转为预览或丢弃', () => {
    const verdict = judgeJobResult(job, 7, { ok: true }, false);
    expect(verdict.kind).toBe('offer_as_preview');
  });

  it('取消与失败路径', () => {
    expect(judgeJobResult(job, 5, { ok: true }, true)).toEqual({ kind: 'discard', reason: 'cancelled' });
    expect(judgeJobResult(job, 5, null, false)).toEqual({ kind: 'discard', reason: 'failed' });
  });
});

describe('错误载体（§5.6.5 / AC-52）', () => {
  it('错误码清单自洽：不变量类必须是 ERROR_CODES 的子集（防手抄错码）', () => {
    expect(INVARIANT_ERROR_CODES).toHaveLength(12);
    const all = new Set(ERROR_CODES as readonly string[]);
    for (const code of INVARIANT_ERROR_CODES) {
      expect({ code, known: all.has(code) }).toEqual({ code, known: true });
    }
    expect(new Set(INVARIANT_ERROR_CODES).size).toBe(INVARIANT_ERROR_CODES.length);
    // 分类函数与清单同源：不会出现"清单里有但函数判 false"的漂移
    for (const code of ERROR_CODES) {
      expect(isInvariantErrorCode(code)).toBe(INVARIANT_ERROR_CODES.includes(code));
    }
  });

  it('isInvariantErrorCode 必须接受任意 string（下游从 JSON 窄化出的 code 是 string）', () => {
    // 这条用例同时是**编译期守卫**：若有人把参数收窄成 `ErrorCode`，
    // 下面传 `string` 的三行会在 tsc 阶段失败，而不是等运行期才发现下游要写 `as`。
    const fromJson: string = 'E_SOMETHING_FROM_JSON';
    const knownInvariant: string = 'E_CYCLE';
    const blank: string = '';
    expect(isInvariantErrorCode(fromJson)).toBe(false);
    expect(isInvariantErrorCode(knownInvariant)).toBe(true);
    expect(isInvariantErrorCode(blank)).toBe(false);
    // 未知码不得抛错（码可能来自更新版本的文件）
    expect(() => isInvariantErrorCode('E_FROM_FUTURE_VERSION')).not.toThrow();
  });

  it('错误必须可程序化处理且能定位', () => {
    const error = new FastLDAError({
      code: 'E_INVALID_PARAM',
      refs: { componentId: 'rot_x', param: 'diameter' }
    });
    const commandError = error.toCommandError();
    expect(commandError.code).toBe('E_INVALID_PARAM');
    expect(commandError.message.length).toBeGreaterThan(0);
    expect(commandError.refs?.componentId).toBe('rot_x');
    expect(commandError.refs?.param).toBe('diameter');
  });

  it('冲突信息结构化（AI 只需重读变动部分）', () => {
    const error = new FastLDAError({
      code: 'E_REVISION_CONFLICT',
      conflict: { expectedRevision: 3, currentRevision: 5, changedComponentIds: ['rot_x'] }
    });
    expect(error.toCommandError().conflict).toEqual({
      expectedRevision: 3,
      currentRevision: 5,
      changedComponentIds: ['rot_x']
    });
  });
});

/**
 * 公共出口的**自动守卫**（"公共面 11 项"这条承诺靠断言保，而不是靠注释）。
 *
 * 两个方向都守：
 * - 负向：`validation.ts` 的四个内部 helper 不得泄漏到根入口（新增公开导出不会让它变红）；
 * - 正向：8 个公开校验函数必须仍可从根入口取到（防止改名后下游静默 TS2305）。
 */
describe('公共出口守卫（validation 族）', () => {
  const INTERNAL_HELPERS = ['validateLink', 'validateRelation', 'validateAsset', 'validateAirfoil'];
  const PUBLIC_VALIDATORS = [
    'contractError',
    'validateComponent',
    'validateDesignDocument',
    'isDesignDocument',
    'parseDesignDocumentJson',
    'validateDesignCommand',
    'validateRelationReferences',
    'validateLinkReferences'
  ];

  it('内部 helper 不得出现在公共出口（负向断言）', () => {
    for (const name of INTERNAL_HELPERS) {
      expect(Object.prototype.hasOwnProperty.call(contractsRoot, name)).toBe(false);
    }
  });

  it('8 个公开校验函数仍可从根入口取到', () => {
    for (const name of PUBLIC_VALIDATORS) {
      const value = (contractsRoot as unknown as Record<string, unknown>)[name];
      expect(typeof value).toBe('function');
    }
  });
});
