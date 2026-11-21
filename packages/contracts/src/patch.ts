/**
 * 补丁与路径（决策 D4）：内部**一律用数组路径**（immer 原生形态），
 * 只有导出给外部时才转 RFC-6901 字符串。少一层转换就少一类 bug。
 *
 * 约定：
 * - 本项目的补丁只保证"结构替换"语义：`add` / `replace` / `remove` 三种 op，
 *   路径指向对象键或数组下标；**不做跨事务补丁合并**（01 §5.4 契约约束，R2）。
 * - `inversePatches` 由内核在记录正向补丁的同时生成，并**已按逆序排列**，
 *   因此 `applyPatches(next, inversePatches)` 直接回到上一状态（DT3）。
 */

export type JsonPath = (string | number)[];

export interface DesignPatch {
  op: 'add' | 'replace' | 'remove';
  path: JsonPath;
  value?: unknown;
}

/** RFC-6901 转义：`~` → `~0`、`/` → `~1`。 */
function escapePointerSegment(segment: string | number): string {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

function unescapePointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

export function pathToPointer(path: JsonPath): string {
  if (path.length === 0) return '';
  return `/${path.map(escapePointerSegment).join('/')}`;
}

export function pointerToPath(pointer: string): JsonPath {
  if (pointer === '' || pointer === '/') return pointer === '/' ? [''] : [];
  return pointer
    .split('/')
    .slice(1)
    .map((segment) => unescapePointerSegment(segment));
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getAtPath(root: unknown, path: JsonPath): unknown {
  let cursor: unknown = root;
  for (const segment of path) {
    if (Array.isArray(cursor)) {
      const index = typeof segment === 'number' ? segment : Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return undefined;
      cursor = cursor[index];
      continue;
    }
    if (!isObjectLike(cursor)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cursor, segment)) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

export function hasAtPath(root: unknown, path: JsonPath): boolean {
  if (path.length === 0) return true;
  const parent = getAtPath(root, path.slice(0, -1));
  const last = path[path.length - 1] as string | number;
  if (Array.isArray(parent)) {
    const index = typeof last === 'number' ? last : Number(last);
    return Number.isInteger(index) && index >= 0 && index < parent.length;
  }
  if (!isObjectLike(parent)) return false;
  return Object.prototype.hasOwnProperty.call(parent, last);
}

/** 深写：父容器缺失时按需创建（对象），数组不自动填充（越界即报错，避免静默错位）。 */
export function setAtPath(root: unknown, path: JsonPath, value: unknown): void {
  if (path.length === 0) {
    throw new Error('setAtPath: 不允许替换根对象');
  }
  const parent = getParentContainer(root, path);
  const last = path[path.length - 1] as string | number;
  if (Array.isArray(parent)) {
    const index = typeof last === 'number' ? last : Number(last);
    if (!Number.isInteger(index) || index < 0) {
      throw new Error(`setAtPath: 非法数组下标 ${String(last)}`);
    }
    parent[index] = value;
    return;
  }
  parent[String(last)] = value;
}

export function deleteAtPath(root: unknown, path: JsonPath): void {
  if (path.length === 0) throw new Error('deleteAtPath: 不允许删除根对象');
  const parent = getAtPath(root, path.slice(0, -1));
  const last = path[path.length - 1] as string | number;
  if (Array.isArray(parent)) {
    const index = typeof last === 'number' ? last : Number(last);
    if (Number.isInteger(index) && index >= 0 && index < parent.length) {
      parent.splice(index, 1);
    }
    return;
  }
  if (isObjectLike(parent)) delete parent[String(last)];
}

function getParentContainer(root: unknown, path: JsonPath): Record<string, unknown> | unknown[] {
  let cursor: unknown = root;
  for (let i = 0; i < path.length - 1; i += 1) {
    const segment = path[i] as string | number;
    if (Array.isArray(cursor)) {
      const index = typeof segment === 'number' ? segment : Number(segment);
      if (!Number.isInteger(index) || index < 0) {
        throw new Error(`setAtPath: 非法数组下标 ${String(segment)}`);
      }
      cursor = cursor[index];
      continue;
    }
    if (!isObjectLike(cursor)) {
      throw new Error(`setAtPath: 路径 ${pathToPointer(path)} 的父级不是容器`);
    }
    let next: unknown = cursor[String(segment)];
    if (next === undefined) {
      next = {};
      cursor[String(segment)] = next;
    }
    cursor = next;
  }
  if (Array.isArray(cursor)) return cursor;
  if (isObjectLike(cursor)) return cursor;
  throw new Error(`setAtPath: 路径 ${pathToPointer(path)} 的父级不是容器`);
}
