/**
 * 确定性 JSON 序列化与 `docHash`（05 §5.1 第 3–5 条 / 06 §5.2 DT4）。
 *
 * 三条硬规则，缺一条哈希就会跨机器抖动（R-12）：
 * 1. **键名排序**：与对象创建顺序无关；
 * 2. **数字量化**：浮点尾巴（`0.30000000000000004`）在写盘/哈希前按 1e-9 收敛；
 * 3. **没有时间/随机/平台信息**：`generatedAt`、绝对路径、机器名一律不进文档。
 *
 * 不修改入参（DT1）：本模块只读不写。
 */

export interface CanonicalJsonOptions {
  /** 数字保留的小数位数（默认 9：远小于 1e-4 mm，又足以吸收 IEEE754 噪声） */
  precision?: number;
  /** 缩进空格数；`0` = 紧凑（哈希用），`2` = 可读（写盘用） */
  indent?: number;
}

const DEFAULT_PRECISION = 9;

/** 量化数字：整数原样保留，浮点按位数收敛（不产生 `-0`）。 */
export function quantizeNumber(value: number, precision = DEFAULT_PRECISION): number {
  if (!Number.isFinite(value)) throw new TypeError(`不能序列化非有限数字：${String(value)}`);
  if (Number.isInteger(value)) return value === 0 ? 0 : value;
  const k = 10 ** precision;
  const rounded = Math.round(value * k) / k;
  return rounded === 0 ? 0 : rounded;
}

function sortKeys(value: Record<string, unknown>): string[] {
  // 默认 `sort` 用 UTF-16 码元序：跨平台一致（`localeCompare` 会随 ICU/平台漂移，禁止使用）
  return Object.keys(value).sort();
}

function writeValue(value: unknown, precision: number, indent: number, depth: number): string {
  if (value === null) return 'null';
  if (value === undefined) return 'null';

  const type = typeof value;
  if (type === 'number') return JSON.stringify(quantizeNumber(value as number, precision));
  if (type === 'boolean') return value === true ? 'true' : 'false';
  if (type === 'string') return JSON.stringify(value as string);
  if (type === 'bigint') throw new TypeError('JSON 不支持 bigint；设计文档必须用 number 或 string');

  if (Array.isArray(value)) {
    // 数组顺序**必须**保持稳定（05 §5.1 第 4 条：数组顺序稳定），不做任何重排
    if (value.length === 0) return '[]';
    const items = value.map((item) => writeValue(item, precision, indent, depth + 1));
    if (indent === 0) return `[${items.join(',')}]`;
    const pad = ' '.repeat(indent * (depth + 1));
    const close = ' '.repeat(indent * depth);
    return `[\n${pad}${items.join(`,\n${pad}`)}\n${close}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = sortKeys(record);
  if (keys.length === 0) return '{}';
  const parts: string[] = [];
  for (const key of keys) {
    const item = record[key];
    if (item === undefined) continue; // 与 JSON.stringify 一致：undefined 字段整体省略
    parts.push(`${JSON.stringify(key)}:${indent === 0 ? '' : ' '}${writeValue(item, precision, indent, depth + 1)}`);
  }
  if (parts.length === 0) return '{}';
  if (indent === 0) return `{${parts.join(',')}}`;
  const pad = ' '.repeat(indent * (depth + 1));
  const close = ' '.repeat(indent * depth);
  return `{\n${pad}${parts.join(`,\n${pad}`)}\n${close}}`;
}

/** 确定性紧凑序列化（哈希输入）。 */
export function canonicalJson(value: unknown, options: CanonicalJsonOptions = {}): string {
  return writeValue(value, options.precision ?? DEFAULT_PRECISION, options.indent ?? 0, 0);
}

/** 确定性可读序列化（写盘用：2 空格缩进 + 结尾换行，diff 友好）。 */
export function stableJsonText(value: unknown, options: CanonicalJsonOptions = {}): string {
  return `${canonicalJson(value, { ...options, indent: options.indent ?? 2 })}\n`;
}

/** 用于 diff/黄金样例比对的归一化：剔除易变字段 + 键排序（06 §5.2）。 */
export const DIFF_VOLATILE_KEYS: readonly string[] = ['appVersion', 'createdAtMs', 'generatedAt'];

export interface NormalizeForDiffOptions {
  /**
   * 同时剔除 `revision` 字段。
   * 用于"除版本号外应当完全一致"的比对（例如核心契约 DT3：`patches` 里必有一条
   * `path:['revision']` 的 replace，若把补丁回放后的文档与原文直接比会差这一处）。
   */
  ignoreRevision?: boolean;
}

export function normalizeForDiff(value: unknown, options: NormalizeForDiffOptions = {}): unknown {
  if (Array.isArray(value)) return value.map((item) => normalizeForDiff(item, options));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const key of sortKeys(value as Record<string, unknown>)) {
    if (DIFF_VOLATILE_KEYS.includes(key)) continue;
    if (options.ignoreRevision === true && key === 'revision') continue;
    out[key] = normalizeForDiff((value as Record<string, unknown>)[key], options);
  }
  return out;
}

/** 归一化后的字符串比较（**禁止用对象浅比较**替代：06 §5.2 末条）。 */
export function normalizeForDiffText(value: unknown, options: NormalizeForDiffOptions = {}): string {
  return stableJsonText(normalizeForDiff(value, options));
}

/** `docHash` 覆盖范围：除 `docHash` 自身外的全部内容（05 §5.1 第 5 条）。 */
export function docHashInput(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = { ...(value as Record<string, unknown>) };
  delete record['docHash'];
  return record;
}
