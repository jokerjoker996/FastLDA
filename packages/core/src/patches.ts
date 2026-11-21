/**
 * 补丁引擎（01 §5.2 D4 / §5.5 / §6.9 DT3）。
 *
 * 设计取舍（与报告的差异，写清楚避免误判）：
 * - 报告推荐 immer 的 `produceWithPatches`。本仓库**无 node_modules、零运行时依赖**，
 *   因此内核自带一个等价实现：`produceWithPatches` = 深拷贝 + 在副本上执行 recipe + 结构化 diff。
 *   语义与涌现补丁不同（我们产出的是"结构差异"而不是"操作轨迹"），但满足两条硬要求：
 *   ① `applyPatches(next, inversePatches)` 精确回到原文档（DT3）；
 *   ② 同一 `(before, after)` 必得同一组补丁（键序经 `sortedDefinedKeys` 固定，DT2/DT4）。
 * - 正/逆补丁都把 `replace /revision` 也带上（由事务层追加），于是
 *   `applyPatches(doc, patches)` 与 `applyCommands` 的结果**逐字段相等**（DT3 字面成立）；
 *   撤销/重做时由 `CommandBus` 过滤掉 `revision` 项，以保证版本号只增不减（D9）。
 * - `inversePatches` 已按"可直接顺序重放"的顺序产出（数组从尾部删除、对象键按排序输出），
 *   调用方**不要**再自行逆序。
 * - 补丁路径**一律是数组**（D4），只在对外导出时才转 RFC-6901（`pathToPointer`）。
 * - **禁止跨事务补丁合并**（R2）：数组下标型补丁只在"按序重放逆补丁"语义下安全。
 */
import type { DesignPatch, JsonPath } from '@fastlda/contracts';
import { deepClone, deepEqual, isPlainObject, sortedDefinedKeys } from './structural.js';

/** 生成 `before → after` 的结构差异补丁（键序稳定、数组按尾部增删）。 */
export function diffValues(before: unknown, after: unknown, basePath: JsonPath = []): DesignPatch[] {
  const patches: DesignPatch[] = [];
  diffAt(before, after, basePath, patches);
  return patches;
}

function hasDefinedKey(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined;
}

function diffAt(before: unknown, after: unknown, path: JsonPath, out: DesignPatch[]): void {
  if (Array.isArray(before) && Array.isArray(after)) {
    const shared = Math.min(before.length, after.length);
    for (let i = 0; i < shared; i += 1) {
      diffAt(before[i], after[i], [...path, i], out);
    }
    if (after.length > shared) {
      for (let i = shared; i < after.length; i += 1) {
        out.push({ op: 'add', path: [...path, i], value: deepClone(after[i]) });
      }
    } else if (before.length > shared) {
      // 从尾部删除，避免下标位移影响前面的 remove
      for (let i = before.length - 1; i >= shared; i -= 1) {
        out.push({ op: 'remove', path: [...path, i] });
      }
    }
    return;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = sortedDefinedKeys({ ...before, ...after }).filter(
      (key) => hasDefinedKey(before, key) || hasDefinedKey(after, key)
    );
    for (const key of keys) {
      const beforeHas = hasDefinedKey(before, key);
      const afterHas = hasDefinedKey(after, key);
      if (beforeHas && !afterHas) {
        out.push({ op: 'remove', path: [...path, key] });
        continue;
      }
      if (!beforeHas && afterHas) {
        out.push({ op: 'add', path: [...path, key], value: deepClone(after[key]) });
        continue;
      }
      diffAt(before[key], after[key], [...path, key], out);
    }
    return;
  }

  if (!deepEqual(before, after)) {
    out.push({ op: 'replace', path: [...path], value: deepClone(after) });
  }
}

/** 取父容器（路径为空的补丁单独处理）。 */
function resolveParent(root: unknown, path: JsonPath): unknown {
  let cursor: unknown = root;
  for (let i = 0; i < path.length - 1; i += 1) {
    const segment = path[i] as string | number;
    if (Array.isArray(cursor)) {
      const index = typeof segment === 'number' ? segment : Number(segment);
      cursor = cursor[index];
      continue;
    }
    if (!isPlainObject(cursor)) return undefined;
    cursor = cursor[String(segment)];
  }
  return cursor;
}

/**
 * 应用补丁，返回**新对象**（不修改入参，满足 DT1）。
 * 逆补丁已按"可直接顺序重放"的顺序产出（数组 remove 为尾部优先），因此这里无需再排序。
 */
export function applyPatches<T>(root: T, patches: readonly DesignPatch[]): T {
  let document: unknown = deepClone(root) as unknown;
  for (const patch of patches) {
    if (patch.path.length === 0) {
      if (patch.op === 'remove') {
        document = null;
        continue;
      }
      document = deepClone(patch.value);
      continue;
    }
    const parent = resolveParent(document, patch.path);
    const last = patch.path[patch.path.length - 1] as string | number;
    if (Array.isArray(parent)) {
      const index = typeof last === 'number' ? last : Number(last);
      if (!Number.isInteger(index) || index < 0) {
        throw new Error(`applyPatches: 非法数组下标 ${String(last)}（${patch.op}）`);
      }
      if (patch.op === 'remove') {
        parent.splice(index, 1);
      } else if (patch.op === 'add') {
        parent.splice(index, 0, deepClone(patch.value));
      } else {
        parent[index] = deepClone(patch.value);
      }
      continue;
    }
    if (!isPlainObject(parent)) {
      throw new Error(`applyPatches: 路径 ${patch.path.join('.')} 的父级不是容器`);
    }
    const key = String(last);
    if (patch.op === 'remove') {
      delete parent[key];
    } else {
      parent[key] = deepClone(patch.value);
    }
  }
  return document as T;
}

/** 单次 recipe 的结果。 */
export interface ProduceResult<T> {
  next: T;
  patches: DesignPatch[];
  inversePatches: DesignPatch[];
}

/**
 * 一次 `produce` = 一次原子事务（01 §4.2）：
 * 在深拷贝上执行 `recipe`，再对副本与原值做结构 diff 得到正/逆补丁。
 *
 * - `recipe` 抛错 → 整体放弃（调用方拿到异常，原文档不受影响）；
 * - `recipe` 不产生任何差异 → `patches` 为空数组（调用方据此判定"空事务"）。
 */
export function produceWithPatches<T>(base: T, recipe: (draft: T) => void): ProduceResult<T> {
  const draft = deepClone(base);
  recipe(draft);
  const patches = diffValues(base, draft);
  const inversePatches = diffValues(draft, base);
  return { next: draft, patches, inversePatches };
}

/** 只更新文档、不关心补丁的便捷包装。 */
export function produce<T>(base: T, recipe: (draft: T) => void): T {
  return produceWithPatches(base, recipe).next;
}

/** 逆序重放逆补丁（撤销）——与 `applyPatches` 等价，保留命名以表达意图。 */
export function revertWithPatches<T>(current: T, inversePatches: readonly DesignPatch[]): T {
  return applyPatches(current, inversePatches);
}
