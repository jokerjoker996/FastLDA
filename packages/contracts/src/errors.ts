/**
 * 错误与警告的可程序化载体（01 §5.6.5）。
 *
 * 三条硬规则：
 * 1. **没有 `refs` 的错误一律视为契约缺陷**（AC-52）：用户报错必须能定位到部件/参数/链接。
 * 2. `message` 是给人看的短句（底栏 ≤24 字建议），详细排查进帮助文档，不在底栏堆教程。
 * 3. 抛错一律用 `FastLDAError`；内核捕获未知异常必须转成 `E_INTERNAL`，**不得**静默吞掉。
 */
import type { CommandError, ErrorCode, RevisionConflict, WarningCode } from './command.js';
import type { CommandRefs } from './design.js';

/** 全部错误码（顺序与 01 §5.6.5 的表一致，供界面枚举与测试遍历）。 */
export const ERROR_CODES: readonly ErrorCode[] = Object.freeze([
  'E_SCHEMA',
  'E_UNKNOWN_COMPONENT',
  'E_UNKNOWN_COMMAND',
  'E_INVALID_PARAM',
  'E_IMMUTABLE_FIELD',
  'E_CYCLE',
  'E_DANGLING_LINK',
  'E_RELATION_MEMBER_MISSING',
  'E_INVALID_TRANSACTION',
  'E_INVARIANT',
  'E_SCALE_NOT_ALLOWED',
  'E_SCALE_NOT_UNIFORM',
  'E_WING_MODE',
  'E_WING_MODE_CONFIRM',
  'E_SECTION_ORDER',
  'E_AIRFOIL_MISSING',
  'E_AIRFOIL_LICENSE',
  'E_REVISION_CONFLICT',
  'E_PREVIEW_STALE',
  'E_PREVIEW_NOT_FOUND',
  'E_INTERNAL'
]) as readonly ErrorCode[];

/** 全部警告码（不阻断提交）。 */
export const WARNING_CODES: readonly WarningCode[] = Object.freeze([
  'W_LINK_OVERRIDDEN',
  'W_UNBOUND_MOUNT',
  'W_ANCHOR_MISMATCH',
  'W_GENERATOR_STALE',
  'W_NONUNIFORM_REJECTED',
  'W_ASSET_LICENSE_MISSING',
  'W_AUTOSAVE_FAILED',
  'W_RELATION_KEPT_PARTIAL',
  'W_TEMPLATE_ONLY_PARAM'
]) as readonly WarningCode[];

/** 错误码 → 默认短文案（底栏一行，文案最终由界面领域落地）。 */
export const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = Object.freeze({
  E_SCHEMA: '命令数据格式不正确',
  E_UNKNOWN_COMPONENT: '目标部件已不存在',
  E_UNKNOWN_COMMAND: '内部错误：未知操作',
  E_INVALID_PARAM: '参数值不合法',
  E_IMMUTABLE_FIELD: '该字段不可修改',
  E_CYCLE: '不能把部件移到自己的子级下',
  E_DANGLING_LINK: '参数链接已失效',
  E_RELATION_MEMBER_MISSING: '布局关系成员不完整',
  E_INVALID_TRANSACTION: '内部错误：事务冲突',
  E_INVARIANT: '设计数据不一致',
  E_SCALE_NOT_ALLOWED: '该部件不支持整体缩放',
  E_SCALE_NOT_UNIFORM: '只支持等比缩放',
  E_WING_MODE: '当前翼面模式不支持该操作',
  E_WING_MODE_CONFIRM: '退回模板会丢弃已改截面',
  E_SECTION_ORDER: '截面站位必须递增',
  E_AIRFOIL_MISSING: '翼型缺失',
  E_AIRFOIL_LICENSE: '该翼型缺少来源许可，无法使用',
  E_REVISION_CONFLICT: '设计已更新，请重试',
  E_PREVIEW_STALE: '预览已过期',
  E_PREVIEW_NOT_FOUND: '预览已失效',
  E_INTERNAL: '内部错误'
}) as Readonly<Record<ErrorCode, string>>;

/** 警告码 → 默认短文案。 */
export const WARNING_MESSAGES: Readonly<Record<WarningCode, string>> = Object.freeze({
  W_LINK_OVERRIDDEN: '该参数已断开链接（手工值覆盖）',
  W_UNBOUND_MOUNT: '部件未绑定安装点',
  W_ANCHOR_MISMATCH: '位置与父级安装点不一致',
  W_GENERATOR_STALE: '几何由旧版生成器产生，已按新版本重建',
  W_NONUNIFORM_REJECTED: '已按等比处理',
  W_ASSET_LICENSE_MISSING: '资产缺少许可信息，已拒绝入库',
  W_AUTOSAVE_FAILED: '自动保存失败',
  W_RELATION_KEPT_PARTIAL: '部分成员未能保持布局关系',
  W_TEMPLATE_ONLY_PARAM: '该参数在当前翼面模式下不生效'
}) as Readonly<Record<WarningCode, string>>;

export interface FastLDAErrorOptions {
  code: ErrorCode;
  /** 覆盖默认短文案（给"带具体数值"的一句，如 `直径必须大于 0`）。 */
  message?: string;
  refs?: CommandRefs;
  conflict?: RevisionConflict;
  cause?: unknown;
}

/**
 * 不变量（I1–I16）可能抛出的错误码。
 *
 * 这些错误**属于程序缺陷**而非用户输入问题（01 §6.3 明说"不变量失败属于程序缺陷"），
 * 因此加载/校验路径应当把它们单独归为一类（"设计数据不一致"），
 * 而不是和"文件损坏 / 版本不兼容"混在一起报。
 *
 * 本常量是**唯一真相**：其他包**不要手抄这份名单**——手抄错一个就会产生"死分支"，
 * 或把真缺陷误报成文件损坏（`packages/io` 已经踩过一次）。
 * 取自 `checkInvariants` 实际能产出的 12 个码；新增不变量时同步这里。
 */
export const INVARIANT_ERROR_CODES: readonly ErrorCode[] = Object.freeze([
  'E_INVARIANT', // I6/I7/I8/I9/I11/I14
  'E_UNKNOWN_COMPONENT', // I1
  'E_CYCLE', // I2
  'E_DANGLING_LINK', // I3
  'E_RELATION_MEMBER_MISSING', // I4
  'E_INVALID_PARAM', // I5（尺寸 ≤0 / 非有限数）
  'E_SCALE_NOT_UNIFORM', // I15
  'E_SCALE_NOT_ALLOWED', // I16
  'E_WING_MODE', // I13
  'E_SECTION_ORDER', // I10
  'E_AIRFOIL_MISSING', // I12（引用不存在）
  'E_AIRFOIL_LICENSE' // I12（缺来源/许可/指纹）
]) as readonly ErrorCode[];

/**
 * 该错误码是否属于"不变量类"（= 程序缺陷，应报缺陷而不是让用户改输入）。
 *
 * **对外契约（勿破坏）**——有两个下游依赖点（`packages/io` 的
 * `apps/desktop/src/main/io/project-handlers.ts` 与宿主侧三分文案）：
 * 1. 名字就是 `isInvariantErrorCode`，**不要改名**、**不要改成导出 `Set`**；
 * 2. 参数类型必须是 `string`（**不得收窄成 `ErrorCode`**）：调用方从 JSON 窄化出的 `code`
 *    本来就是 `string`，收窄会逼他们在调用点写 `as` —— 那正是要避免的口子。
 *
 * 这两条不是仅靠注释的承诺：`packages/contracts/tests/contracts.test.ts` 里有
 * "接受任意 string"的用例，签名一旦被收窄会在 **tsc 阶段失败**。
 */
export function isInvariantErrorCode(code: string): boolean {
  return (INVARIANT_ERROR_CODES as readonly string[]).includes(code);
}

/**
 * 内核唯一允许抛出的错误类型。
 * `code` 给程序、`message` 给人、`refs` 给界面跳转、`conflict` 给 AI 判断"该重读上下文"。
 */
export class FastLDAError extends Error {
  readonly code: ErrorCode;
  readonly refs?: CommandRefs;
  readonly conflict?: RevisionConflict;

  constructor(options: FastLDAErrorOptions) {
    super(options.message ?? ERROR_MESSAGES[options.code]);
    this.name = 'FastLDAError';
    this.code = options.code;
    if (options.refs !== undefined) this.refs = options.refs;
    if (options.conflict !== undefined) this.conflict = options.conflict;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  /** 转成可序列化的 `CommandError`（跨 IPC / 日志 / AI 回传都用这个形态）。 */
  toCommandError(): CommandError {
    const error: CommandError = { code: this.code, message: this.message };
    if (this.refs !== undefined) error.refs = this.refs;
    if (this.conflict !== undefined) error.conflict = this.conflict;
    return error;
  }
}

/** 便捷构造 + 抛出。 */
export function fastldaError(options: FastLDAErrorOptions): FastLDAError {
  return new FastLDAError(options);
}

/** 只带 code 与 refs 的快捷构造。 */
export function errorWithRefs(code: ErrorCode, refs?: CommandRefs, message?: string): FastLDAError {
  return new FastLDAError({ code, refs, message });
}

/** 类型守卫（跨包 catch 用）。 */
export function isFastLDAError(value: unknown): value is FastLDAError {
  return value instanceof FastLDAError;
}

/**
 * 任意异常 → `CommandError`。**白名单式**：非 `FastLDAError` 一律转 `E_INTERNAL`，
 * 并在 message 里保留原始信息，便于"报缺陷并附 revision"。
 */
export function toCommandError(value: unknown, fallbackRefs?: CommandRefs): CommandError {
  if (isFastLDAError(value)) {
    const error = value.toCommandError();
    if (error.refs === undefined && fallbackRefs !== undefined) error.refs = fallbackRefs;
    return error;
  }
  const detail =
    value instanceof Error ? value.message : typeof value === 'string' ? value : JSON.stringify(value);
  const error: CommandError = {
    code: 'E_INTERNAL',
    message: `${ERROR_MESSAGES.E_INTERNAL}${detail ? `：${detail}` : ''}`
  };
  if (fallbackRefs !== undefined) error.refs = fallbackRefs;
  return error;
}

/** 组装一条 warning（统一走这里，避免各处漏填 message）。 */
export function warning(code: WarningCode, refs?: CommandRefs, message?: string): {
  code: WarningCode;
  message: string;
  refs?: CommandRefs;
} {
  const value: { code: WarningCode; message: string; refs?: CommandRefs } = {
    code,
    message: message ?? WARNING_MESSAGES[code]
  };
  if (refs !== undefined) value.refs = refs;
  return value;
}
