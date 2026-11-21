/**
 * 纯结构化工具：深拷贝 / 深相等 / 稳定序列化 / 文档指纹。
 *
 * 这些函数是"确定性契约"（01 §6.9 DT1–DT5）的地基：
 * - 不依赖 `JSON.stringify` 的键序（不同 V8 版本不保证一致）→ 用 `stableStringify`；
 * - 不依赖 `Date` / 随机 / 环境 → 指纹用非加密 FNV-1a 64（**仅供回归比对，不作安全用途**）。
 *
 * 约定：`undefined` 值一律视为"键不存在"（与 `JSON.stringify` 丢弃 undefined 的行为一致），
 * 因此补丁与相等判定不会因为 `{ a: undefined }` 与 `{}` 的差别而抖动。
 */

/** 判断是否是纯对象（排除数组、null、类实例以外的对象都算，但内核只用纯对象）。 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

/** 取一个对象上"有效"的键（排除值为 undefined 的键），**保持插入顺序**。 */
export function definedKeys(record: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const key of Object.keys(record)) {
    if (record[key] !== undefined) keys.push(key);
  }
  return keys;
}

/** 排序后的有效键（用于稳定序列化与稳定 diff 顺序）。 */
export function sortedDefinedKeys(record: Record<string, unknown>): string[] {
  return definedKeys(record).sort(compareStrings);
}

/** 稳定的字符串比较（避免依赖 locale）。 */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 深拷贝纯 JSON 数据。
 * **不接受**函数 / Date / Map / Set（文档里不允许出现它们，决策 D1）。
 */
export function deepClone<T>(value: T): T {
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) out[i] = deepClone(value[i]);
    return out as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child === undefined) continue;
      out[key] = deepClone(child);
    }
    return out as unknown as T;
  }
  return value;
}

/** 深相等（忽略值为 `undefined` 的键）。 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) || isPlainObject(b)) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const keysA = definedKeys(a);
    const keysB = definedKeys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (b[key] === undefined && a[key] !== undefined) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  // 浮点：-0 与 0 视为相等（两者 JSON 表现一致）
  if (typeof a === 'number' && typeof b === 'number') return a === b || (a === 0 && b === 0);
  return false;
}

/** 键排序后的 JSON 字符串；同一数据结构必得同一字符串。 */
export function stableStringify(value: unknown): string {
  return writeStable(value);
}

function writeStable(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) out += ',';
      out += writeStable(value[i]);
    }
    return `${out}]`;
  }
  if (isPlainObject(value)) {
    const keys = sortedDefinedKeys(value);
    let out = '{';
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i] as string;
      if (i > 0) out += ',';
      out += `${JSON.stringify(key)}:${writeStable(value[key])}`;
    }
    return `${out}}`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  // 函数 / undefined / symbol → 与 JSON.stringify 一致地视为 null
  return 'null';
}

/**
 * 非加密 64 位指纹（两个独立 32 位 FNV-1a 拼成 16 位十六进制）。
 *
 * **仅供回归比对与 golden 夹具，不作安全用途**（不做签名、不做去重凭据）。
 * 之所以不用 `crypto`：内核必须能在任何 JS 环境里同步、确定性地跑（06 §4.1 R-B）。
 */
export function fnv1a64Hex(text: string): string {
  const forward = fnv1a32(text, 0x811c_9dc5);
  // 反向遍历 + 不同种子，得到与 forward 低相关的第二段
  const backward = fnv1a32(text, 0x0100_0193, true);
  return `${forward.toString(16).padStart(8, '0')}${backward.toString(16).padStart(8, '0')}`;
}

function fnv1a32(text: string, seed: number, reverse = false): number {
  let hash = seed >>> 0;
  if (reverse) {
    for (let i = text.length - 1; i >= 0; i -= 1) {
      hash ^= text.charCodeAt(i) & 0xff;
      hash = Math.imul(hash, 0x0100_0193) >>> 0;
    }
    return hash >>> 0;
  }
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i) & 0xff;
    hash = Math.imul(hash, 0x0100_0193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 内核侧文档指纹（**非加密**，16 位十六进制）= `fnv1a64Hex(normalizeForDiff(document))`。
 *
 * ⚠ 用途边界（与交换校验 05 的约定，务必遵守，否则 06 的 A21/P23 无法判定）：
 * - ✅ 内核在内存里做"同一文档两次指纹是否相同"的变化检测、golden 比对；
 * - ❌ **不要**用于项目包 `manifest` 的文件内容哈希：那是 `@fastlda/io` 的 `computeDocHash`
 *   （基于 `serializeDesign` 的键排序 + 数字量化 + 两空格缩进 + 结尾换行）。
 * - 本函数默认**忽略** `meta.appVersion` 与 `meta.createdAtMs`（见 `normalizeForDiff`），
 *   因此它与文件哈希不是同一个值；**两者不得互相比对**，只允许各自与自己比较。
 * - 名字里的 `kernel` 就是为了在调用点一眼看出"这不是文件哈希"。
 */
export function docHash(document: unknown): string {
  return fnv1a64Hex(normalizeForDiff(document));
}

/**
 * `docHash` 的显式别名：**内核指纹**，只用于内存变化检测，绝不写进 `design.json`
 * （避免哈希自指）也不当作 manifest 的内容摘要。
 */
export const kernelDocFingerprint = docHash;

export interface NormalizeOptions {
  /** 额外忽略的路径（数组路径）。 */
  ignorePaths?: (string | number)[][];
  /** 是否忽略 `revision`（默认 `false`：版本号是设计状态代数，多数断言要看它）。 */
  ignoreRevision?: boolean;
}

/** 默认忽略的易变字段：只忽略"信息性"字段，不忽略任何设计数据。 */
const DEFAULT_IGNORED_PATHS: (string | number)[][] = [
  ['meta', 'appVersion'],
  ['meta', 'createdAtMs']
];

/**
 * golden 比对用的规范化（01 §6.9）：键排序 + 剔除信息性字段。
 *
 * **不使用对象浅比较**，而是返回稳定字符串，调用方直接做字符串比较，
 * 否则"深层漂移"会被漏掉。
 */
export function normalizeForDiff(value: unknown, options: NormalizeOptions = {}): string {
  const ignorePaths = [...DEFAULT_IGNORED_PATHS, ...(options.ignorePaths ?? [])];
  if (options.ignoreRevision) ignorePaths.push(['revision']);
  const pruned = prunePaths(value, ignorePaths);
  return stableStringify(pruned);
}

function prunePaths(value: unknown, paths: (string | number)[][]): unknown {
  if (paths.length === 0) return value;
  const cloned = deepClone(value);
  for (const path of paths) {
    if (path.length === 0) continue;
    removeAtPath(cloned, path);
  }
  return cloned;
}

function removeAtPath(root: unknown, path: (string | number)[]): void {
  let cursor: unknown = root;
  for (let i = 0; i < path.length - 1; i += 1) {
    const segment = path[i] as string | number;
    if (Array.isArray(cursor)) {
      const index = typeof segment === 'number' ? segment : Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return;
      cursor = cursor[index];
      continue;
    }
    if (!isPlainObject(cursor)) return;
    if (!Object.prototype.hasOwnProperty.call(cursor, segment)) return;
    cursor = cursor[segment];
  }
  const last = path[path.length - 1] as string | number;
  if (isPlainObject(cursor)) {
    delete cursor[String(last)];
    return;
  }
  if (Array.isArray(cursor)) {
    const index = typeof last === 'number' ? last : Number(last);
    if (Number.isInteger(index) && index >= 0 && index < cursor.length) cursor.splice(index, 1);
  }
}

/** 把未知异常转成可读文本（日志/Trace 用，不参与判定）。 */
export function describeUnknown(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  try {
    return stableStringify(value);
  } catch {
    return String(value);
  }
}
