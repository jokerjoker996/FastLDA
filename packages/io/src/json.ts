/**
 * 确定性序列化与文档哈希（05 §5.1 第 3、4、5 条）：
 * - 键名排序、数字定点量化、数组顺序稳定 → 同一文档必然得到同一 docHash；
 * - 未知字段原样保留（解析 → 修改 → 写回时不重建对象）；
 * - docHash 覆盖除自身与易变时间戳外的全部内容，禁止写入机器名/绝对路径/密钥。
 */

import { sha256Tag, utf8Encode } from './hash';

export const LENGTH_QUANTUM_DIGITS = 4; // 1e-4 mm
export const ANGLE_QUANTUM_DIGITS = 6; // 1e-6 deg

/** 参与哈希前必须剔除的易变字段（05 §6.4 末段：generatedAt / timing / 绝对路径剔除）。 */
const VOLATILE_KEYS = new Set([
  'docHash',
  'generatedAt',
  'generatedAtMs',
  'savedAt',
  'savedAtMs',
  'timing',
  'jobId',
  'appVersion',
]);

export function quantizeNumber(n: number, digits = LENGTH_QUANTUM_DIGITS): number {
  if (!Number.isFinite(n)) return n;
  if (n === 0) return 0;
  const factor = Math.pow(10, digits);
  const r = Math.round(n * factor) / factor;
  return Object.is(r, -0) ? 0 : r;
}

export interface StableStringifyOptions {
  digits?: number;
  /** 剔除易变字段（默认 false；docHash 计算应传 true）。 */
  dropVolatile?: boolean;
  indent?: number;
}

export function stableStringify(value: unknown, options: StableStringifyOptions = {}): string {
  const digits = options.digits ?? LENGTH_QUANTUM_DIGITS;
  const text = serialize(value, options.dropVolatile ?? false, digits, options.indent ?? 0, 0);
  return text;
}

function serialize(value: unknown, dropVolatile: boolean, digits: number, indent: number, depth: number): string {
  const pad = indent > 0 ? ' '.repeat(indent * depth) : '';
  const padIn = indent > 0 ? ' '.repeat(indent * (depth + 1)) : '';
  const nl = indent > 0 ? '\n' : '';
  const sep = indent > 0 ? ': ' : ':';

  if (value === null || value === undefined) return 'null';
  const t = typeof value;
  if (t === 'number') {
    const n = value as number;
    if (!Number.isFinite(n)) return 'null';
    return String(quantizeNumber(n, digits));
  }
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((item) => padIn + serialize(item, dropVolatile, digits, indent, depth + 1));
    return `[${nl}${items.join(`,${nl}`)}${nl}${pad}]`;
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .filter((k) => !(dropVolatile && VOLATILE_KEYS.has(k)))
      .sort();
    if (keys.length === 0) return '{}';
    const items = keys.map(
      (k) => padIn + JSON.stringify(k) + sep + serialize(obj[k], dropVolatile, digits, indent, depth + 1),
    );
    return `{${nl}${items.join(`,${nl}`)}${nl}${pad}}`;
  }
  return 'null';
}

/** 计算 `sha256:...` 形式的文档哈希（05 §5.1 第 5 条）。 */
export function computeDocHash(document: unknown): string {
  const canonical = stableStringify(document, { dropVolatile: true });
  return sha256Tag(utf8Encode(canonical));
}

/** 深拷贝（纯 JSON 语义；保留未知字段，不做字段重建）。 */
export function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => cloneJson(v)) as unknown as T;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    out[key] = cloneJson(src[key]);
  }
  return out as unknown as T;
}

export function parseJsonText(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读取数字字段（容忍字符串形式的数值，用于用户手改 JSON 的场景）。 */
export function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}
