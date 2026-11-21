/**
 * 命令规范的形态与 payload 解析工具（01 §5.5 / §6.2）。
 *
 * 每个命令必须声明四件事（报告的要求，逐条落地）：
 * 1. `type`：注册表键，命名空间 `<域>.<动作>`；`design.*` 属于 **AI 工具层**，出现即 `E_UNKNOWN_COMMAND`；
 * 2. `parsePayload`：运行时结构校验（`E_SCHEMA`，带 `refs`）；
 * 3. `validate`：**只读预检**，致命问题抛 `FastLDAError`，非致命用 `ctx.warn`；
 * 4. `apply`：纯修改，只在 immer 风格 draft 内执行；抛错即整事务放弃；
 * 5. `affected`：影响面（选择恢复 / 增量重建 / 冲突摘要都靠它）；
 * 6. `describe`：人类可读描述（历史面板 / AI 解释 / 日志共用）。
 */
import type {
  CommandRefs,
  CommandSource,
  ComponentId,
  FastLDADocument,
  IdFactory,
  Vec3,
  WarningCode
} from '@fastlda/contracts';
import { FastLDAError, isFiniteVec3 } from '@fastlda/contracts';
import type { DerivedWingSection } from '../wing.js';

/** 命令执行上下文（把不确定源全部注入，保证可复现：DT4）。 */
export interface CommandContext {
  source: CommandSource;
  transactionId: string;
  /** epoch 毫秒。 */
  now: number;
  /** 稳定编号生成器（`(prefix) => 'rot_01J…'`）。 */
  idFactory: IdFactory;
  /** 记录非阻断警告。 */
  warn(code: WarningCode, refs?: CommandRefs, message?: string): void;
  /** `clientId → 新 id` 映射：界面可用临时引用预置选中状态（§6.2 第 2 条）。 */
  created: Map<string, ComponentId>;
  /** 翼面派生函数（07 可注入；省略用内核基线线性派生）。 */
  deriveWingSections?: (params: Record<string, unknown>) => DerivedWingSection[];
}

/** 命令规范。`P` 是**解析后**的 payload 类型。 */
export interface CommandSpec<P> {
  type: string;
  parsePayload(payload: Record<string, unknown>): P;
  validate(document: Readonly<FastLDADocument>, payload: P, ctx: CommandContext): void;
  apply(draft: FastLDADocument, payload: P, ctx: CommandContext): void;
  affected(document: Readonly<FastLDADocument>, payload: P): ComponentId[];
  describe(payload: P): string;
}

/** 任意命令规范的公共类型（注册表用）。 */
export type AnyCommandSpec = CommandSpec<Record<string, unknown>>;

// ───────────────────────────── payload 解析工具 ─────────────────────────────

function schemaError(message: string, refs?: CommandRefs): FastLDAError {
  return new FastLDAError({ code: 'E_SCHEMA', message, refs });
}

/** 必填字符串。 */
export function payloadString(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): string {
  const value = payload[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw schemaError(`payload.${key} 必须是非空字符串`, refs);
  }
  return value;
}

/** 可选字符串。 */
export function optionalString(
  payload: Record<string, unknown>,
  key: string
): string | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw schemaError(`payload.${key} 必须是字符串`);
  return value;
}

/** 必填有限数。 */
export function payloadNumber(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): number {
  const value = payload[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw schemaError(`payload.${key} 必须是有限数`, refs);
  }
  return value;
}

/** 可选有限数。 */
export function optionalNumber(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): number | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw schemaError(`payload.${key} 必须是有限数`, refs);
  }
  return value;
}

/** 可选布尔。 */
export function optionalBoolean(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): boolean | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw schemaError(`payload.${key} 必须是布尔值`, refs);
  return value;
}

/** 必填布尔（缺省取 `fallback`）。 */
export function booleanOr(payload: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = payload[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw schemaError(`payload.${key} 必须是布尔值`);
  return value;
}

/** 必填字符串数组（可要求非空）。 */
export function payloadStringArray(
  payload: Record<string, unknown>,
  key: string,
  options: { nonEmpty?: boolean; refs?: CommandRefs } = {}
): string[] {
  const value = payload[key];
  if (!Array.isArray(value)) throw schemaError(`payload.${key} 必须是数组`, options.refs);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) {
      throw schemaError(`payload.${key} 只能包含非空字符串`, options.refs);
    }
    out.push(item);
  }
  if (options.nonEmpty === true && out.length === 0) {
    throw schemaError(`payload.${key} 不能为空数组`, options.refs);
  }
  return out;
}

/** 枚举值。 */
export function payloadEnum<T extends string>(
  payload: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  options: { fallback?: T; refs?: CommandRefs } = {}
): T {
  const value = payload[key];
  if (value === undefined || value === null) {
    if (options.fallback !== undefined) return options.fallback;
    throw schemaError(`payload.${key} 必填，取值 ${allowed.join(' | ')}`, options.refs);
  }
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw schemaError(`payload.${key} 取值必须是 ${allowed.join(' | ')}`, options.refs);
  }
  return value as T;
}

/** Vec3（长度 3 的有限数元组）。 */
export function payloadVec3(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): Vec3 {
  const value = payload[key];
  if (!isFiniteVec3(value)) throw schemaError(`payload.${key} 必须是 [x, y, z] 三个有限数`, refs);
  return [value[0], value[1], value[2]];
}

/** 可选 Vec3。 */
export function optionalVec3(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): Vec3 | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (!isFiniteVec3(value)) throw schemaError(`payload.${key} 必须是 [x, y, z] 三个有限数`, refs);
  return [value[0], value[1], value[2]];
}

/** 纯对象（不含数组）。 */
export function payloadObject(
  payload: Record<string, unknown>,
  key: string,
  options: { fallbackEmpty?: boolean; refs?: CommandRefs } = {}
): Record<string, unknown> {
  const value = payload[key];
  if (value === undefined || value === null) {
    if (options.fallbackEmpty === true) return {};
    throw schemaError(`payload.${key} 必须是对象`, options.refs);
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw schemaError(`payload.${key} 必须是对象`, options.refs);
  }
  return { ...(value as Record<string, unknown>) };
}

/** 可选纯对象。 */
export function optionalObject(
  payload: Record<string, unknown>,
  key: string,
  refs?: CommandRefs
): Record<string, unknown> | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw schemaError(`payload.${key} 必须是对象`, refs);
  }
  return { ...(value as Record<string, unknown>) };
}

/** 静默浅比较（用于 `component.set_params` 判定是否为无操作）。 */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((value, index) => value === b[index]);
  }
  return false;
}

/** 解析后的 payload 里允许出现的"任意 JSON 值"。 */
export type JsonValue = unknown;
