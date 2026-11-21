/**
 * 部件树：由扁平 `components` 表 + `parentId` 派生的树操作（决策 D5）。
 *
 * **存储是扁平的**（`Record<id, Component>`），树只是派生视图。理由（01 §3.2(1)）：
 * 补丁路径按编号定位（`/components/rot_01J…/frame/position/0`），人可读、AI 可读、跨事务稳定；
 * 嵌套数组的路径会随插入/删除位移，导致逆补丁失效。
 *
 * 树顺序不再由数组顺序隐含，改由 `Component.order`（同父内升序，允许空档）表达。
 */
import type {
  Component,
  ComponentId,
  ComponentTreeNode,
  FastLDADocument,
  Vec3
} from '@fastlda/contracts';
import { FastLDAError } from '@fastlda/contracts';
import {
  composeLocal,
  eulerDegToMatrix,
  type WorldTransform
} from './transform.js';

/** 取部件；不存在返回 `undefined`（内部遍历用，不抛错）。 */
export function getComponent(document: FastLDADocument, id: ComponentId): Component | undefined {
  return document.components[id];
}

/** 取部件；不存在**抛错**（命令实现里一律用这个，保证 `error.refs` 有值，AC-52）。 */
export function requireComponent(
  document: FastLDADocument,
  id: ComponentId,
  extraRefs?: { param?: string; transactionId?: string }
): Component {
  const component = document.components[id];
  if (component === undefined) {
    throw new FastLDAError({
      code: 'E_UNKNOWN_COMPONENT',
      message: `部件 ${id} 不存在`,
      refs: { componentId: id, ...extraRefs }
    });
  }
  return component;
}

/** 部件是否存在。 */
export function hasComponent(document: FastLDADocument, id: ComponentId): boolean {
  return document.components[id] !== undefined;
}

/** 同父内排序：`order` 升序，其次按 `id`（保证确定性）。 */
export function compareComponents(a: Component, b: Component): number {
  if (a.order !== b.order) return a.order - b.order;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** 某个父级下的子部件（已排序）。`parentId === null` 时返回顶层部件。 */
export function listChildren(document: FastLDADocument, parentId: ComponentId | null): Component[] {
  const result: Component[] = [];
  for (const id of Object.keys(document.components)) {
    const component = document.components[id];
    if (component === undefined) continue;
    if (component.parentId === parentId) result.push(component);
  }
  result.sort(compareComponents);
  return result;
}

/** 某个父级下的子部件编号（已排序）。 */
export function childIdsOf(document: FastLDADocument, parentId: ComponentId | null): ComponentId[] {
  return listChildren(document, parentId).map((component) => component.id);
}

/** 顶层部件（`parentId === null`）按排序规则排列。 */
export function topLevelComponents(document: FastLDADocument): Component[] {
  return listChildren(document, null);
}

/** 全部部件编号（按树的深度优先顺序，确定性）。 */
export function allComponentIds(document: FastLDADocument): ComponentId[] {
  const out: ComponentId[] = [];
  const visit = (parentId: ComponentId | null): void => {
    for (const component of listChildren(document, parentId)) {
      out.push(component.id);
      visit(component.id);
    }
  };
  visit(null);
  // 兜底：环或孤儿（不应出现，由 I1/I2 保证）也不会被静默漏掉
  for (const id of Object.keys(document.components)) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** 父链（不含自身），从直接父级向上。 */
export function ancestorIdsOf(document: FastLDADocument, id: ComponentId): ComponentId[] {
  const out: ComponentId[] = [];
  const seen = new Set<ComponentId>([id]);
  let cursorId: ComponentId | null = document.components[id]?.parentId ?? null;
  for (let guard = 0; guard < 10000; guard += 1) {
    const nextId: ComponentId | null = cursorId;
    if (nextId === null) break;
    if (seen.has(nextId)) break; // 防御环
    seen.add(nextId);
    out.push(nextId);
    cursorId = document.components[nextId]?.parentId ?? null;
  }
  return out;
}

/** 后代编号（深度优先，含全部层级）。 */
export function descendantIdsOf(document: FastLDADocument, id: ComponentId): ComponentId[] {
  const out: ComponentId[] = [];
  const walk = (parentId: ComponentId): void => {
    for (const component of listChildren(document, parentId)) {
      out.push(component.id);
      walk(component.id);
    }
  };
  walk(id);
  return out;
}

/** 子树编号（自身 + 全部后代）。 */
export function subtreeIdsOf(document: FastLDADocument, id: ComponentId): ComponentId[] {
  return [id, ...descendantIdsOf(document, id)];
}

/** 是否是某部件的后代（严格）。 */
export function isDescendantOf(
  document: FastLDADocument,
  candidate: ComponentId,
  ancestor: ComponentId
): boolean {
  return ancestorIdsOf(document, candidate).includes(ancestor);
}

/** 该部件是否有子级。 */
export function hasChildren(document: FastLDADocument, id: ComponentId): boolean {
  return childIdsOf(document, id).length > 0;
}

/**
 * 环检测（不变量 I2）：把 `componentId` 挂到 `newParentId` 下之后是否形成环。
 * `newParentId === null` 恒安全。
 */
export function wouldCreateCycle(
  document: FastLDADocument,
  componentId: ComponentId,
  newParentId: ComponentId | null
): boolean {
  if (newParentId === null) return false;
  if (newParentId === componentId) return true;
  return isDescendantOf(document, newParentId, componentId);
}

/** 同父内下一个可用的 `order`（追加到末尾）。 */
export function nextOrderIn(
  document: FastLDADocument,
  parentId: ComponentId | null,
  excludeIds: readonly ComponentId[] = []
): number {
  const exclude = new Set(excludeIds);
  let max = -1;
  for (const component of listChildren(document, parentId)) {
    if (exclude.has(component.id)) continue;
    if (component.order > max) max = component.order;
  }
  return max + 1;
}

/**
 * 把某个父级下的 `order` 压实成 `0..n-1`（保持现有相对顺序）。
 * 只在"界面显式要求整理顺序"或夹具构造时使用；删除/新建**不**自动重排，以减少补丁噪声。
 */
export function compactOrder(document: FastLDADocument, parentId: ComponentId | null): void {
  const children = listChildren(document, parentId);
  children.forEach((component, index) => {
    component.order = index;
  });
}

/** 派生树（供界面渲染与 AI 上下文使用；不含世界坐标）。 */
export function buildComponentTree(document: FastLDADocument): ComponentTreeNode[] {
  const build = (parentId: ComponentId | null): ComponentTreeNode[] =>
    listChildren(document, parentId).map((component) => ({
      component,
      children: build(component.id)
    }));
  return build(null);
}

/** 世界变换（父链复合）。根级部件的父级是整机坐标系（平移 0、旋转 0）。 */
export function worldTransformOf(document: FastLDADocument, id: ComponentId): WorldTransform | null {
  const chain: Component[] = [];
  const seen = new Set<ComponentId>();
  let cursorId: ComponentId | null = id;
  for (let guard = 0; guard < 10000; guard += 1) {
    const nextId: ComponentId | null = cursorId;
    if (nextId === null) break;
    if (seen.has(nextId)) return null; // 防御环
    seen.add(nextId);
    const node: Component | undefined = document.components[nextId];
    if (node === undefined) break;
    chain.push(node);
    cursorId = node.parentId;
  }
  let world: WorldTransform = { position: [0, 0, 0], rotation: eulerDegToMatrix([0, 0, 0]), scale: 1 };
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const component = chain[i] as Component;
    const scale = component.frame.scale?.[0] ?? 1;
    world = composeLocal(world, component.frame.position, component.frame.rotationDeg, scale);
  }
  return world;
}

/** 世界位置（mm）。 */
export function worldPositionOf(document: FastLDADocument, id: ComponentId): Vec3 | null {
  const world = worldTransformOf(document, id);
  return world === null ? null : world.position;
}

/**
 * 让 `rootOrder` 与"`parentId === null` 的部件集合"一致（不变量 I9）。
 * 每次可能改变父子关系的命令提交前都要调用；返回是否发生改动。
 */
export function reconcileRootOrder(document: FastLDADocument): boolean {
  const roots = listChildren(document, null).map((component) => component.id);
  const current = document.rootOrder;
  const same =
    current.length === roots.length && current.every((id, index) => roots[index] === id);
  document.rootOrder = roots;
  return !same;
}

/** 收集整棵子树（深拷贝，用于 `component.clone`）。 */
export function snapshotSubtree(document: FastLDADocument, id: ComponentId): Component[] {
  const ids = subtreeIdsOf(document, id);
  const out: Component[] = [];
  for (const childId of ids) {
    const component = document.components[childId];
    if (component === undefined) continue;
    out.push({
      ...component,
      frame: {
        position: [...component.frame.position] as Vec3,
        rotationDeg: [...component.frame.rotationDeg] as Vec3,
        ...(component.frame.scale ? { scale: [...component.frame.scale] as Vec3 } : {})
      },
      params: JSON.parse(JSON.stringify(component.params)) as Component['params'],
      paramSources: JSON.parse(JSON.stringify(component.paramSources)) as Component['paramSources']
    });
  }
  return out;
}
