import type { Component, FastLDADocument } from './types'

export type DesignDataFormat = 'document-json' | 'tree-json' | 'components-csv' | 'airfoil-polars-json'

export interface DesignDataOutput {
  format: DesignDataFormat
  extension: 'json' | 'csv'
  mime: string
  text: string
}

export const COMPONENT_CSV_COLUMNS = [
  'documentId', 'projectName', 'revision', 'id', 'type', 'role', 'name', 'parentId', 'order',
  'position', 'rotationDeg', 'params', 'geometry', 'tags',
] as const

function assertDocument(document: FastLDADocument): void {
  if (!document || typeof document !== 'object' || typeof document.documentId !== 'string') {
    throw new Error('缺少有效的设计文档')
  }
  if (!document.components || typeof document.components !== 'object' || Array.isArray(document.components)) {
    throw new Error('设计文档缺少部件表')
  }
}

function compact(value: unknown): string {
  return value === undefined ? '' : JSON.stringify(value)
}

function csvCell(value: unknown): string {
  const text = typeof value === 'string' ? value : compact(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function orderedComponents(document: FastLDADocument): Component[] {
  return Object.values(document.components).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

export function designTree(document: FastLDADocument): Record<string, unknown> {
  assertDocument(document)
  const childrenOf = new Map<string, Component[]>()
  for (const component of orderedComponents(document)) {
    const key = component.parentId ?? ''
    const siblings = childrenOf.get(key) ?? []
    siblings.push(component)
    childrenOf.set(key, siblings)
  }
  const node = (component: Component, ancestors: ReadonlySet<string>): Record<string, unknown> => {
    if (ancestors.has(component.id)) return { ...component, cycle: true, children: [] }
    const nextAncestors = new Set(ancestors).add(component.id)
    return {
      ...component,
      children: (childrenOf.get(component.id) ?? []).map(child => node(child, nextAncestors)),
    }
  }
  const declaredRoots = (document.rootOrder ?? [])
    .map(id => document.components[id])
    .filter((component): component is Component => component !== undefined)
  const roots = [...declaredRoots]
  const included = new Set(declaredRoots.map(component => component.id))
  for (const component of orderedComponents(document)) {
    if (component.parentId === null && !included.has(component.id)) {
      roots.push(component)
      included.add(component.id)
    }
  }
  for (const component of orderedComponents(document)) {
    if (!included.has(component.id) && (component.parentId === null || document.components[component.parentId] === undefined)) {
      roots.push(component)
      included.add(component.id)
    }
  }
  return {
    schema: 'fastlda.design-tree/v1',
    documentId: document.documentId,
    revision: document.revision,
    meta: document.meta,
    ...(document.units === undefined ? {} : { units: document.units }),
    ...(document.axes === undefined ? {} : { axes: document.axes }),
    roots: roots.map(component => node(component, new Set())),
    relations: document.relations ?? {},
    links: document.links ?? {},
    globals: document.globals ?? {},
    assets: document.assets ?? {},
    airfoils: document.airfoils ?? {},
  }
}

export function componentsCsv(document: FastLDADocument): string {
  assertDocument(document)
  const rows = [COMPONENT_CSV_COLUMNS.join(',')]
  for (const component of orderedComponents(document)) {
    const values: unknown[] = [
      document.documentId,
      document.meta?.name ?? '',
      document.revision,
      component.id,
      component.type,
      component.role ?? '',
      component.name,
      component.parentId ?? '',
      component.order,
      component.frame.position,
      component.frame.rotationDeg,
      component.params,
      component.geometry ?? null,
      component.tags ?? [],
    ]
    rows.push(values.map(csvCell).join(','))
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`
}

export function serializeDesignData(document: FastLDADocument, format: DesignDataFormat, airfoilPolars?: unknown): DesignDataOutput {
  assertDocument(document)
  if (format === 'airfoil-polars-json') {
    if (!airfoilPolars || typeof airfoilPolars !== 'object' || Array.isArray(airfoilPolars) || Object.keys(airfoilPolars).length === 0) {
      throw new Error('没有可保存的翼型极曲线')
    }
    const airfoilBindings = Object.fromEntries(Object.values(document.airfoils ?? {}).map(airfoil => [airfoil.id, {
      name: airfoil.name, contentHash: airfoil.contentHash,
    }]))
    return {
      format, extension: 'json', mime: 'application/json;charset=utf-8',
      text: `${JSON.stringify({
        schema: 'fastlda.airfoil-polars/v1', documentId: document.documentId,
        revision: document.revision, airfoilBindings, polars: airfoilPolars,
      }, null, 2)}\n`,
    }
  }
  if (format === 'document-json') {
    return { format, extension: 'json', mime: 'application/json;charset=utf-8', text: `${JSON.stringify(document, null, 2)}\n` }
  }
  if (format === 'tree-json') {
    return { format, extension: 'json', mime: 'application/json;charset=utf-8', text: `${JSON.stringify(designTree(document), null, 2)}\n` }
  }
  if (format === 'components-csv') {
    return { format, extension: 'csv', mime: 'text/csv;charset=utf-8', text: componentsCsv(document) }
  }
  throw new Error(`不支持的设计数据格式：${String(format)}`)
}
