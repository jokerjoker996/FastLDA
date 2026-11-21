/**
 * 部件树派生（03 §5.5）。
 *
 * 树只从 `DocumentLike` **派生**，不缓存副本：任何一次提交/撤销后重新派生即可，
 * 因此不会出现"树里显示旧父级"这种经典缺陷。`hidden` 取会话状态 `hiddenIds`（视图状态，
 * 不进设计文档、不进历史）。
 */

import type { ComponentId, ComponentLike, DocumentLike, TreeBadge, TreeItem } from '../ports'

export interface DeriveTreeOptions {
  hiddenIds?: readonly ComponentId[]
  /** AI 预览影响到的部件（未接受前在树上打 `ai-preview` 徽标）。 */
  previewIds?: readonly ComponentId[]
}

export function deriveTree(doc: DocumentLike, opts: DeriveTreeOptions = {}): TreeItem[] {
  const hidden = new Set(opts.hiddenIds ?? [])
  const preview = new Set(opts.previewIds ?? [])
  const rulesByComponent = new Map<ComponentId, string[]>()
  for (const relation of Object.values(doc.relations ?? {})) {
    for (const id of relation.memberIds) {
      const list = rulesByComponent.get(id) ?? []
      list.push(relation.kind)
      rulesByComponent.set(id, list)
    }
  }
  const linksByComponent = new Map<ComponentId, string[]>()
  for (const link of Object.values(doc.links ?? {})) {
    if (link.enabled === false) continue
    const list = linksByComponent.get(link.to.componentId) ?? []
    list.push(link.to.param)
    linksByComponent.set(link.to.componentId, list)
  }

  const comps = doc.components
  const childrenOf = new Map<ComponentId | null, ComponentLike[]>()
  for (const comp of Object.values(comps)) {
    const parentKey = comp.parentId && comps[comp.parentId] ? comp.parentId : null
    const list = childrenOf.get(parentKey) ?? []
    list.push(comp)
    childrenOf.set(parentKey, list)
  }
  for (const list of childrenOf.values()) {
    list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'zh-Hans-CN'))
  }

  const build = (comp: ComponentLike, depth: number, seen: Set<ComponentId>): TreeItem => {
    const badges: TreeBadge[] = []
    const ruleIds = rulesByComponent.get(comp.id) ?? []
    if (ruleIds.length > 0) badges.push('rule')
    const hasLinkSource = Object.values(comp.paramSources ?? {}).some((s) => s && s.kind === 'link')
    if (hasLinkSource || (linksByComponent.get(comp.id)?.length ?? 0) > 0) badges.push('linked')
    if (Object.values(doc.relations ?? {}).some((r) => r.linkPolicy === 'instance' && r.memberIds.includes(comp.id))) {
      badges.push('instance')
    }
    if (comp.mount?.unbound) badges.push('unbound')
    if (preview.has(comp.id)) badges.push('ai-preview')

    const nextSeen = new Set(seen)
    nextSeen.add(comp.id)
    const kids = (childrenOf.get(comp.id) ?? []).filter((c) => !nextSeen.has(c.id))
    const children = kids.map((c) => build(c, depth + 1, nextSeen))
    const descendantCount = children.reduce((sum, c) => sum + 1 + c.descendantCount, 0)
    return {
      id: comp.id,
      label: comp.name || comp.id,
      type: comp.type,
      role: comp.role,
      parentId: comp.parentId,
      depth,
      children,
      hidden: hidden.has(comp.id),
      badges,
      descendantCount,
    }
  }

  // 顶层：parentId 为 null，或父级已被删除（断链不能把部件藏起来）。
  const roots = (childrenOf.get(null) ?? []).map((c) => build(c, 0, new Set()))
  // 环（父级互指）会产生"没有任何根能到达"的部件：补为根，保证每个部件在树里都可见。
  const reached = new Set<ComponentId>()
  const walk = (items: TreeItem[]): void => {
    for (const item of items) {
      reached.add(item.id)
      walk(item.children)
    }
  }
  walk(roots)
  for (const comp of Object.values(comps)) {
    if (!reached.has(comp.id)) roots.push(build(comp, 0, new Set()))
  }
  return roots
}

/** 深度优先展开成表格行（树组件按可视行渲染，展开态由会话状态控制）。 */
export interface TreeRow {
  item: TreeItem
  hasChildren: boolean
  expanded: boolean
}

export function visibleRows(
  roots: readonly TreeItem[],
  expanded: readonly ComponentId[],
): TreeRow[] {
  const open = new Set(expanded)
  const rows: TreeRow[] = []
  const visit = (items: readonly TreeItem[]): void => {
    for (const item of items) {
      const hasChildren = item.children.length > 0
      const isOpen = open.has(item.id)
      rows.push({ item, hasChildren, expanded: isOpen })
      if (hasChildren && isOpen) visit(item.children)
    }
  }
  visit(roots)
  return rows
}

export function flattenTree(roots: readonly TreeItem[]): TreeItem[] {
  const out: TreeItem[] = []
  const visit = (items: readonly TreeItem[]): void => {
    for (const item of items) {
      out.push(item)
      visit(item.children)
    }
  }
  visit(roots)
  return out
}

export function findTreeItem(roots: readonly TreeItem[], id: ComponentId): TreeItem | null {
  const stack = [...roots]
  while (stack.length > 0) {
    const item = stack.pop()
    if (!item) continue
    if (item.id === id) return item
    stack.push(...item.children)
  }
  return null
}

/** 子树全部编号（含自身）：删除、隐藏、隔离都要按子树联动。 */
export function selfAndDescendants(roots: readonly TreeItem[], id: ComponentId): ComponentId[] {
  const item = findTreeItem(roots, id)
  if (!item) return [id]
  return flattenTree([item]).map((i) => i.id)
}

/** 祖先链（从根到父），用于"定位部件时自动展开"。 */
export function ancestorIds(doc: DocumentLike, id: ComponentId): ComponentId[] {
  const out: ComponentId[] = []
  let current = doc.components[id]?.parentId ?? null
  const seen = new Set<ComponentId>()
  while (current && !seen.has(current)) {
    seen.add(current)
    out.unshift(current)
    current = doc.components[current]?.parentId ?? null
  }
  return out
}
