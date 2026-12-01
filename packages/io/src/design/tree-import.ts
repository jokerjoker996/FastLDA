/** 设计树 JSON → 完整设计文档；不读文件、不生成 ID、不猜测几何。 */

import { AXES, UNITS } from '@fastlda/contracts'
import type { FastLDADocument } from './types'

export const DESIGN_TREE_SCHEMA = 'fastlda.design-tree/v1'
const MAX_TREE_NODES = 4096
const MAX_TREE_DEPTH = 64

type JsonRecord = Record<string, unknown>

export interface NormalizedDesignImport {
  text: string
  sourceFormat: 'design-tree' | 'document' | 'unknown'
  componentCount: number | null
}

function record(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : null
}

function fail(code: string, path: string, message: string): never {
  throw new Error(`${code}: ${path}：${message}`)
}

function requiredId(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) return fail('E_TREE_COMPONENT_ID', path, '部件 id 必须是非空字符串')
  return value.trim()
}

function table(input: JsonRecord, key: string): JsonRecord {
  return record(input[key]) ?? {}
}

/** 把嵌套 roots/children 还原为 id-keyed components；嵌套层级是 parentId 的唯一来源。 */
export function designTreeToDocument(input: unknown): FastLDADocument {
  const tree = record(input)
  if (!tree) return fail('E_TREE_ROOT', '', '设计树必须是 JSON 对象')
  if (tree.schema !== DESIGN_TREE_SCHEMA) return fail('E_TREE_SCHEMA', 'schema', `需要 ${DESIGN_TREE_SCHEMA}，收到 ${String(tree.schema)}`)
  if (!Array.isArray(tree.roots)) return fail('E_TREE_ROOTS', 'roots', '设计树必须包含 roots 数组')
  if (typeof tree.documentId !== 'string' || tree.documentId.trim().length === 0) return fail('E_TREE_DOCUMENT_ID', 'documentId', '必须提供稳定的文档 ID，导入器不会暗中生成')

  const components: Record<string, unknown> = {}
  const rootOrder: string[] = []
  const seen = new Set<string>()
  let remaining = MAX_TREE_NODES

  function visit(value: unknown, parentId: string | null, depth: number, ancestors: ReadonlySet<string>, siblingIndex: number): string {
    const path = `roots.children[${siblingIndex}]`
    const node = record(value)
    if (!node) return fail('E_TREE_COMPONENT', path, '部件节点必须是对象')
    if (depth > MAX_TREE_DEPTH) return fail('E_TREE_DEPTH', path, `嵌套深度超过 ${MAX_TREE_DEPTH}`)
    if (remaining-- <= 0) return fail('E_TREE_SIZE', path, `部件数超过 ${MAX_TREE_NODES}`)
    const id = requiredId(node.id, `${path}.id`)
    if (ancestors.has(id) || node.cycle === true) return fail('E_TREE_CYCLE', path, `部件 ${id} 形成循环`)
    if (seen.has(id)) return fail('E_TREE_DUPLICATE', path, `部件 ID ${id} 重复；一个部件不能挂在多个父级下`)
    if (node.parentId !== undefined && node.parentId !== parentId) return fail('E_TREE_PARENT_MISMATCH', path, `节点 parentId=${String(node.parentId)} 与实际父级 ${String(parentId)} 矛盾`)
    seen.add(id)

    const params = record(node.params) ?? {}
    const paramSources = record(node.paramSources) ?? Object.fromEntries(Object.keys(params).map(key => [key, { kind: 'default' }]))
    const component: JsonRecord = {
      ...node,
      id,
      parentId,
      order: node.order ?? siblingIndex,
      frame: record(node.frame) ?? { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params,
      paramSources,
    }
    delete component.children
    delete component.cycle
    components[id] = component
    if (parentId === null) rootOrder.push(id)

    const children = node.children ?? []
    if (!Array.isArray(children)) return fail('E_TREE_CHILDREN', path, 'children 必须是数组')
    const nextAncestors = new Set(ancestors).add(id)
    children.forEach((child, index) => visit(child, id, depth + 1, nextAncestors, index))
    return id
  }

  tree.roots.forEach((root, index) => visit(root, null, 0, new Set(), index))
  const meta = record(tree.meta) ?? {}
  const document = {
    schema: 'fastlda.design/v1',
    schemaVersion: tree.schemaVersion ?? 1,
    revision: tree.revision ?? 0,
    documentId: tree.documentId,
    meta: {
      createdAtMs: 0,
      appVersion: 'tree-import',
      ...meta,
      name: typeof meta.name === 'string' && meta.name.trim() ? meta.name : '导入设计树',
    },
    units: record(tree.units) ?? { ...UNITS },
    axes: record(tree.axes) ?? { ...AXES },
    rootOrder,
    components,
    relations: table(tree, 'relations'),
    links: table(tree, 'links'),
    globals: table(tree, 'globals'),
    assets: table(tree, 'assets'),
    airfoils: table(tree, 'airfoils'),
  }
  return document as unknown as FastLDADocument
}

/** 普通设计 JSON 保持原字节文本；只有设计树才序列化为核心加载器需要的文档形态。 */
export function normalizeDesignImportText(text: string): NormalizedDesignImport {
  try {
    const parsed = JSON.parse(text) as unknown
    const source = record(parsed)
    if (source?.schema !== DESIGN_TREE_SCHEMA) {
      return { text, sourceFormat: source?.schema === 'fastlda.design/v1' ? 'document' : 'unknown', componentCount: null }
    }
    const document = designTreeToDocument(parsed)
    return { text: JSON.stringify(document), sourceFormat: 'design-tree', componentCount: Object.keys(document.components).length }
  } catch (error) {
    // 已知设计树的转换错误必须保留业务码；普通 JSON 语法错误交给核心加载器统一诊断。
    if (error instanceof Error && /^E_TREE_/.test(error.message)) throw error
    return { text, sourceFormat: 'unknown', componentCount: null }
  }
}
