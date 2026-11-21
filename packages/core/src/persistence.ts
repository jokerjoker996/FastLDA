/**
 * 设计文档的加载/迁移/序列化（01 §6.8；纯函数，**零 I/O**）。
 *
 * 加载顺序**固定且是契约**：
 * 读文件 → 解析 JSON（失败即进抢救模式） → 判 `schema`/MAJOR（不支持即拒绝，不做"尽力解析"）
 * → 逐级 `migrate` → **结构校验**（`@fastlda/contracts` 的 `validateDesignDocument`，唯一来源）
 * → **不变量校验**（本包 `checkInvariants`） → 交给内核。
 *
 * 任何一步失败都**不得覆盖原文件**：本模块只报告错误，不写盘（写盘归主进程/交换校验 05）。
 *
 * 迁移器契约：`migrate_<from>_to_<to>(doc) => doc` 必须是**纯函数、幂等、不丢弃未知字段、
 * 不改变 `documentId`**。首版只有 1→1 恒等迁移，其余留注册表骨架（P9）。
 */
import type { CommandError, CommandWarning, FastLDADocument } from '@fastlda/contracts';
import {
  DESIGN_SCHEMA,
  DESIGN_SCHEMA_VERSION,
  FastLDAError,
  isFastLDAError,
  toCommandError,
  validateDesignDocument
} from '@fastlda/contracts';
import { checkInvariants, collectWarnings, type InvariantViolation } from './invariants.js';
import { stableStringify } from './structural.js';

/** 一次小版本迁移。 */
export interface DesignMigration {
  from: number;
  to: number;
  /** 纯函数迁移器；**不得**丢弃未知字段，**不得**改 `documentId`。 */
  migrate(document: Record<string, unknown>): Record<string, unknown>;
}

/**
 * 迁移注册表（按 `from` 升序，逐级执行）。
 *
 * 首版：`1 → 1` 恒等（占位，证明链路可用）。新增小版本时在这里追加一项，
 * 并在 `packages/core/tests/` 加一个旧版 golden 夹具（06 §5.1 门禁）。
 */
export const DESIGN_MIGRATIONS: readonly DesignMigration[] = Object.freeze([
  Object.freeze({
    from: 1,
    to: 1,
    migrate: (document: Record<string, unknown>) => document
  })
]) as readonly DesignMigration[];

/** 加载结果。 */
export interface DocumentLoadResult {
  ok: boolean;
  /** 成功时的文档（纯 JSON）。 */
  document?: FastLDADocument;
  /** 迁移前的 `schemaVersion`（等于当前值表示未迁移）。 */
  migratedFrom?: number;
  /**
   * 文件的 `schemaVersion` **高于**当前内核支持的小版本（未来的兼容性新增）。
   *
   * 语义与交换校验（05）的 `CHK-VER-03` 对齐：**只读打开**，不降级、不"尽力解析"、
   * 不允许保存/导出覆盖原文件（读写权限由 05/主进程执行，内核只给判定）。
   */
  newerMinorVersion?: boolean;
  /** 建议进入只读模式（`newerMinorVersion` 时为 `true`）。 */
  readOnly?: boolean;
  /**
   * 文件由**更高的 MAJOR** 生成（`schema` 家族不同，如 `fastlda.design/v2`）：必须拒绝，
   * 且**不得**做任何自动转换/尽力解析。
   *
   * 提供这个结构化信号，是为了让调用方（主进程/交换校验）能把"需要升级应用"与"文件损坏"
   * 分成两种文案，而**不必去匹配错误消息文本**（跨层做字符串匹配迟早失效）。
   */
  unsupportedVersion?: boolean;
  warnings: CommandWarning[];
  /** 结构性问题（不变量）。 */
  violations: InvariantViolation[];
  error?: CommandError;
}

function schemaFailure(message: string): FastLDAError {
  return new FastLDAError({ code: 'E_SCHEMA', message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 结构校验（委托给契约包的唯一实现，避免"两套真相"）。
 *
 * 只检查**结构**；语义规则由 `checkInvariants` 负责。
 */
export function checkDesignDocumentShape(raw: unknown): void {
  const result = validateDesignDocument(raw);
  if (result.ok) return;
  const first = result.errors[0];
  throw new FastLDAError({
    code: first?.code ?? 'E_SCHEMA',
    message: first?.message ?? '设计文档结构不合法',
    ...(first?.refs === undefined ? {} : { refs: first.refs })
  });
}

/** 家族/大版本判定：不支持的家族必须**明确拒绝**，不做尽力解析（AC-36）。 */
function classifySchemaFamily(raw: unknown): { unsupportedVersion: boolean; error?: FastLDAError } {
  if (!isRecord(raw)) {
    return { unsupportedVersion: false, error: schemaFailure('设计文档必须是 JSON 对象') };
  }
  const schema = raw['schema'];
  if (typeof schema !== 'string') {
    return { unsupportedVersion: false, error: schemaFailure('设计文档缺少 schema 字段') };
  }
  if (schema === DESIGN_SCHEMA) return { unsupportedVersion: false };
  if (schema.startsWith('fastlda.design/')) {
    return {
      unsupportedVersion: true,
      error: schemaFailure(
        `该设计由更高版本的应用生成（schema=${schema}），请升级 FastLDA 后再打开；本版本不做尽力解析`
      )
    };
  }
  return { unsupportedVersion: false, error: schemaFailure(`未知的设计文档家族 schema=${schema}`) };
}

/** 逐级迁移到当前 `DESIGN_SCHEMA_VERSION`；返回迁移后的对象与起始版本。 */
export function migrateDesignDocument(raw: Record<string, unknown>): {
  document: Record<string, unknown>;
  migratedFrom: number;
} {
  const startVersion = typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : 1;
  let current = raw;
  let version = startVersion;
  let guard = 0;
  while (version < DESIGN_SCHEMA_VERSION) {
    const step = DESIGN_MIGRATIONS.find((candidate) => candidate.from === version);
    if (step === undefined) {
      throw schemaFailure(`缺少从 schemaVersion ${version} 到下一版本的迁移器`);
    }
    current = step.migrate(current);
    version = step.to;
    guard += 1;
    if (guard > 32) throw schemaFailure('迁移链出现环');
  }
  if (typeof current['schemaVersion'] !== 'number') current['schemaVersion'] = DESIGN_SCHEMA_VERSION;
  return { document: current, migratedFrom: startVersion };
}

/**
 * 完整加载管线：解析 → 家族/MAJOR → 迁移 → 结构校验 → 不变量。
 *
 * 入参可以是 JSON 文本或已解析对象。**不写盘、不覆盖原文件**（写盘与"只读打开"的开关归 05/主进程）。
 *
 * 与 `@fastlda/io` 的 `parseDesign` 分工：本函数是**内核侧的纯预检**（可被 `node` 直跑、不依赖 io），
 * 顺序与 io 的文件入口完全一致；`schemaVersion` 高于内核时只给出 `newerMinorVersion/readOnly`
 * 判定，由 05 映射成 `CHK-VER-03` 并决定是否只读打开——内核不替它做文件层决定。
 */
export function loadDesignDocument(raw: unknown): DocumentLoadResult {
  const warnings: CommandWarning[] = [];
  try {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch (error) {
        throw schemaFailure(
          `design.json 解析失败（${error instanceof Error ? error.message : '未知错误'}）；应进入只读抢救模式`
        );
      }
    }
    // 家族/MAJOR 判定先于一切：不支持即拒绝，并给出结构化信号（调用方不必匹配错误文案）
    const family = classifySchemaFamily(parsed);
    if (family.error !== undefined) {
      return {
        ok: false,
        ...(family.unsupportedVersion ? { unsupportedVersion: true } : {}),
        warnings,
        violations: [],
        error: family.error.toCommandError()
      };
    }
    const rawRecord = parsed as Record<string, unknown>;
    const declaredVersion =
      typeof rawRecord['schemaVersion'] === 'number'
        ? (rawRecord['schemaVersion'] as number)
        : DESIGN_SCHEMA_VERSION;
    const versionFlags: { newerMinorVersion?: boolean; readOnly?: boolean } =
      declaredVersion > DESIGN_SCHEMA_VERSION
        ? { newerMinorVersion: true, readOnly: true }
        : {};

    const migrated = migrateDesignDocument(rawRecord);
    checkDesignDocumentShape(migrated.document);
    const document = migrated.document as unknown as FastLDADocument;
    const violations = checkInvariants(document);
    if (violations.length > 0) {
      const first = violations[0] as InvariantViolation;
      return {
        ok: false,
        migratedFrom: migrated.migratedFrom,
        ...versionFlags,
        warnings,
        violations,
        error: {
          code: first.code,
          message: `[不变量 ${first.invariant}] ${first.message}`,
          ...(first.refs === undefined ? {} : { refs: first.refs })
        }
      };
    }
    warnings.push(...collectWarnings(document));
    return {
      ok: true,
      document,
      migratedFrom: migrated.migratedFrom,
      ...versionFlags,
      warnings,
      violations: []
    };
  } catch (error) {
    const commandError: CommandError = isFastLDAError(error)
      ? error.toCommandError()
      : toCommandError(error);
    return { ok: false, warnings, violations: [], error: commandError };
  }
}

/**
 * 序列化（DT4：同一文档必得**逐字节相同**的字符串）。
 *
 * ⚠ 这是**内核的紧凑稳定串**（`key:value`、无空白），用途仅限：
 * ① DT4/golden 逐字节比对；② 需要"同一内存文档两次序列化相同"的断言。
 *
 * **不要**用它写 `design.json`：项目文件由交换校验（05）的 `serializeDesign` 产出
 * （键排序 + 两空格缩进 + 数字量化 + 结尾换行），`manifest` 的 `docHash` 也只认 05 的
 * `computeDocHash`。两个串服务于两个目标，**不得互相比对**。
 */
export function serializeDesignDocument(document: FastLDADocument): string {
  return stableStringify(document);
}

/** 供 05 的 `meta.json` 使用：与 `design.json` 强一致的格式版本。 */
export function projectMetaFormatVersion(): string {
  return DESIGN_SCHEMA;
}
