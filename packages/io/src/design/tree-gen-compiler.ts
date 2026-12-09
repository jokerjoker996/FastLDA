/** LLM 生成树编译器：符号引用 → 确定性正式 ID → 核心校验。 */

import {
  AXES,
  DESIGN_TREE_GEN_SCHEMA,
  DESIGN_TREE_GEN_SCHEMA_VERSION,
  UNITS,
  type DesignTreeCompileContext,
} from '@fastlda/contracts'
import { loadDesignDocument } from '@fastlda/core'
import { fnv1a64Hex } from '@fastlda/core'
import { ensureDefaultTemplates, listTemplates, type ApiParamSpec, type PartTemplate } from '@fastlda/geometry'
import { canonicalJson } from '../util/canonical-json'
import { sha256Digest } from '../util/sha256'
import type { FastLDADocument } from './types'
import { createDesignTreeGenSchema } from './tree-gen-schema'

export const DESIGN_TREE_COMPILER_VERSION = '1.0.0'
const REF_PATTERN = /^[A-Za-z][A-Za-z0-9_:-]{0,63}$/
const NODE_KEYS = new Set(['ref', 'type', 'name', 'geometry', 'params', 'frame', 'children', 'role', 'tags', 'notes'])
const ROOT_KEYS = new Set(['schema', 'name', 'roots', 'relations', 'links', 'globals', 'acceptance'])
const MAX_NODES = 512
const MAX_DEPTH = 32

type JsonRecord = Record<string, unknown>

export interface DesignCompileIssue {
  code: string
  severity: 'error' | 'warning'
  path: string
  message: string
  refs?: Record<string, unknown>
  expected?: unknown
  actual?: unknown
  repairHint?: string
}

export interface DesignCompileDefault { path: string; value: unknown }

export interface DesignTreeCompileResult {
  ok: boolean
  schema: typeof DESIGN_TREE_GEN_SCHEMA
  schemaVersion: number
  compilerVersion: string
  schemaHash: string
  seed: string
  baseRevision: number
  sourceFormat: 'design-tree-gen'
  sourceHash: string
  contentHash?: string
  document: FastLDADocument | null
  componentCount: number
  idMap: Record<string, string>
  issues: DesignCompileIssue[]
  defaultsApplied: DesignCompileDefault[]
  templateVersions: Record<string, string>
  acceptance: unknown[]
}

function record(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : null
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** 将非加密指纹物化为合法 ULID 形状；只用于本次生成的身份，不用于安全凭据。 */
function generatedId(prefix: string, material: string): string {
  let value = BigInt(`0x${fnv1a64Hex(`${material}\u0000a`)}${fnv1a64Hex(`${material}\u0000b`)}`)
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let suffix = ''
  for (let index = 0; index < 26; index += 1) {
    suffix = alphabet[Number(value % 32n)] + suffix
    value /= 32n
  }
  return `${prefix}_${suffix}`
}

function pureJson(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (depth > MAX_DEPTH) return false
  if (Array.isArray(value)) return value.every(item => pureJson(item, depth + 1))
  const source = record(value)
  if (!source) return false
  return Object.entries(source).every(([key, item]) => key !== '__proto__' && key !== 'prototype' && key !== 'constructor' && pureJson(item, depth + 1))
}

function parameterProblem(spec: ApiParamSpec, value: unknown): { expected: unknown; hint: string } | null {
  const numeric = spec.kind === 'length' || spec.kind === 'ratio' || spec.kind === 'angle' || spec.kind === 'int'
  if (numeric) {
    if (typeof value !== 'number' || !Number.isFinite(value) || (spec.kind === 'int' && !Number.isInteger(value))) return { expected: spec.kind, hint: `参数 ${spec.key} 需要${spec.kind === 'int' ? '整数' : '有限数值'}，不要写字符串或表达式` }
    if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) return { expected: { min: spec.min, max: spec.max }, hint: `请把 ${spec.key} 改为注册范围内数值；严格模式不会自动夹紧` }
    return null
  }
  if (spec.kind === 'bool' && typeof value !== 'boolean') return { expected: 'boolean', hint: `${spec.key} 只能是 true 或 false` }
  if (spec.kind === 'string' && typeof value !== 'string') return { expected: 'string', hint: `${spec.key} 需要字符串引用` }
  if (spec.kind === 'enum' && (typeof value !== 'string' || !(spec.values ?? []).includes(value))) return { expected: spec.values, hint: `${spec.key} 只能选择注册表中的枚举值` }
  if (spec.kind === 'vec3' && (!Array.isArray(value) || value.length !== 3 || !value.every(item => typeof item === 'number' && Number.isFinite(item)))) return { expected: '[number,number,number]', hint: `${spec.key} 需要三个有限数值` }
  if (spec.kind === 'sections' && (!Array.isArray(value) || !value.every(item => record(item) !== null))) return { expected: '对象数组', hint: `${spec.key} 需要截面对象数组，几何干跑会继续检查截面语义` }
  return null
}

export function compileDesignTreeGen(
  input: unknown,
  context: DesignTreeCompileContext,
  templates?: readonly PartTemplate[],
): DesignTreeCompileResult {
  templates ??= (ensureDefaultTemplates(), listTemplates())
  const schemaInfo = createDesignTreeGenSchema(templates)
  const issues: DesignCompileIssue[] = []
  const defaultsApplied: DesignCompileDefault[] = []
  const idMap: Record<string, string> = {}
  const templateVersions: Record<string, string> = {}
  const components: Record<string, unknown> = {}
  const rootOrder: string[] = []
  const siblingOrders = new Map<string, number>()
  let nodeCount = 0
  const add = (code: string, path: string, message: string, extra: Partial<DesignCompileIssue> = {}): void => {
    issues.push({ code, severity: 'error', path, message, ...extra })
  }
  const addDefault = (path: string, value: unknown): void => { defaultsApplied.push({ path, value: clone(value) }) }
  const allocate = (ref: unknown, prefix: string, path: string): string | null => {
    if (typeof ref !== 'string' || !REF_PATTERN.test(ref)) {
      add('E_REF_INVALID', path, 'ref 需要匹配 ^[A-Za-z][A-Za-z0-9_:-]{0,63}$', { actual: ref, repairHint: '使用短 ASCII 标识，例如 body、arm_front、rotor_1' })
      return null
    }
    if (idMap[ref] !== undefined) {
      add('E_REF_DUPLICATE', path, `符号引用 ${ref} 重复`, { refs: { ref }, repairHint: '为每个节点、关系或链接使用唯一 ref' })
      return null
    }
    const id = generatedId(prefix, `${context.seed}\n${prefix}\n${ref}`)
    idMap[ref] = id
    return id
  }

  if (typeof context.seed !== 'string' || !context.seed) add('E_COMPILE_CONTEXT', 'seed', '编译上下文需要非空 seed')
  if (typeof context.appVersion !== 'string' || !context.appVersion.trim()) add('E_COMPILE_CONTEXT', 'appVersion', '宿主必须提供 appVersion')
  const tree = record(input)
  if (!tree) add('E_SCHEMA', '', '生成树必须是 JSON 对象')
  if (tree) {
    for (const key of Object.keys(tree)) if (!ROOT_KEYS.has(key)) add('E_SCHEMA_UNKNOWN_FIELD', key, `生成树不允许字段 ${key}`, { repairHint: '删除拼写错误；文档 ID、时间、revision 和哈希由宿主生成' })
    if (tree.schema !== DESIGN_TREE_GEN_SCHEMA) add('E_SCHEMA', 'schema', `需要 ${DESIGN_TREE_GEN_SCHEMA}`, { actual: tree.schema })
  }
  const roots = tree?.roots
  if (!Array.isArray(roots)) add('E_TREE_ROOTS', 'roots', 'roots 必须是数组')

  function compileNode(value: unknown, parentId: string | null, depth: number, path: string): void {
    if (depth > MAX_DEPTH) { add('E_LLM_TOO_DEEP', path, `生成树深度超过 ${MAX_DEPTH}`); return }
    if (++nodeCount > MAX_NODES) { add('E_LLM_TOO_MANY_NODES', path, `生成树部件超过 ${MAX_NODES}`); return }
    const node = record(value)
    if (!node) { add('E_TREE_COMPONENT', path, '节点必须是对象'); return }
    for (const key of Object.keys(node)) if (!NODE_KEYS.has(key)) add('E_SCHEMA_UNKNOWN_FIELD', `${path}.${key}`, `节点不允许字段 ${key}`, { repairHint: '使用 ref 表示引用；不要提供 id、parentId、mesh 或事务字段' })
    const ref = node.ref
    const type = typeof node.type === 'string' ? node.type : ''
    const id = allocate(ref, type || 'misc', `${path}.ref`)
    const name = node.name ?? (typeof ref === 'string' ? ref : '未命名部件')
    if (node.name === undefined) addDefault(`${path}.name`, name)
    if (node.children === undefined) addDefault(`${path}.children`, [])
    const frame = record(node.frame)
    if (!frame) addDefault(`${path}.frame`, { position: [0, 0, 0], rotationDeg: [0, 0, 0] })
    else {
      if (frame.position === undefined) addDefault(`${path}.frame.position`, [0, 0, 0])
      if (frame.rotationDeg === undefined) addDefault(`${path}.frame.rotationDeg`, [0, 0, 0])
    }
    if (node.params === undefined) addDefault(`${path}.params`, {})

    const geometry = record(node.geometry)
    const templateId = geometry?.templateId
    const template = typeof templateId === 'string' ? templates!.find(item => item.templateId === templateId) : undefined
    if (!template) {
      add('TEMPLATE_UNKNOWN', `${path}.geometry.templateId`, `未知模板 ${String(templateId)}`, { expected: templates!.map(item => item.templateId), actual: templateId, refs: { ref, templateId }, repairHint: '从当前模板注册表选择 templateId，不要自定义模板名称' })
    } else {
      if (!template.types.includes(type as never)) add('E_COMPONENT_TYPE', `${path}.type`, `模板 ${template.templateId} 不支持部件类型 ${type}`, { expected: template.types, actual: type, refs: { ref, templateId } })
      const version = geometry?.generatorVersion ?? template.generatorVersion
      if (geometry?.generatorVersion === undefined) addDefault(`${path}.geometry.generatorVersion`, version)
      if (version !== template.generatorVersion) add('E_GENERATOR_VERSION', `${path}.geometry.generatorVersion`, `模板 ${template.templateId} 当前版本为 ${template.generatorVersion}`, { expected: template.generatorVersion, actual: version })
      templateVersions[template.templateId] = template.generatorVersion
    }

    const params = record(node.params) ?? {}
    const specs = template?.parameters ?? []
    for (const key of Object.keys(params)) if (!specs.some(spec => spec.key === key)) add('PARAM_UNKNOWN', `${path}.params.${key}`, `模板 ${String(templateId)} 没有参数 ${key}`, { refs: { ref, templateId, param: key }, repairHint: '删除该参数或改用模板 schema 中列出的参数' })
    const materialParams: Record<string, unknown> = {}
    for (const spec of specs) {
      const provided = Object.prototype.hasOwnProperty.call(params, spec.key)
      const raw = provided ? params[spec.key] : clone(spec.default)
      if (!provided) addDefault(`${path}.params.${spec.key}`, raw)
      if (!pureJson(raw)) {
        add('E_INVALID_PARAM', `${path}.params.${spec.key}`, '参数必须是有限、纯 JSON 值', { refs: { ref, templateId, param: spec.key } })
        continue
      }
      const problem = parameterProblem(spec, raw)
      if (problem) add(problem.hint.includes('范围') ? 'PARAM_OUT_OF_RANGE' : 'PARAM_TYPE_MISMATCH', `${path}.params.${spec.key}`, problem.hint, { refs: { ref, templateId, param: spec.key }, expected: problem.expected, actual: raw, repairHint: problem.hint })
      materialParams[spec.key] = raw
    }
    if (id) {
      const siblingKey = parentId ?? ''
      const order = siblingOrders.get(siblingKey) ?? 0
      siblingOrders.set(siblingKey, order + 1)
      components[id] = {
        id, type, name, parentId,
        order,
        frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0], ...(frame ?? {}) },
        params: materialParams,
        paramSources: Object.fromEntries(Object.keys(materialParams).map(key => [key, { kind: 'default' }])),
        geometry: { templateId: String(templateId ?? ''), generatorVersion: template?.generatorVersion ?? '' },
        ...(node.role === undefined ? {} : { role: node.role }),
        ...(node.tags === undefined ? {} : { tags: clone(node.tags) }),
        ...(node.notes === undefined ? {} : { notes: clone(node.notes) }),
      }
      if (parentId === null) rootOrder.push(id)
    }
    const children = node.children ?? []
    if (!Array.isArray(children)) { add('E_TREE_CHILDREN', `${path}.children`, 'children 必须是数组'); return }
    children.forEach((child, index) => compileNode(child, id, depth + 1, `${path}.children[${index}]`))
  }
  if (Array.isArray(roots)) roots.forEach((root, index) => compileNode(root, null, 0, `roots[${index}]`))

  const globals = record(tree?.globals) ?? {}
  for (const [key, value] of Object.entries(globals)) if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') add('E_SCHEMA', `globals.${key}`, '全局变量只能是 number/string/boolean', { actual: value })

  const relations: Record<string, unknown> = {}
  const relationInput = tree?.relations ?? []
  if (!Array.isArray(relationInput)) add('E_SCHEMA', 'relations', 'relations 必须是数组')
  else relationInput.forEach((value, index) => {
    const path = `relations[${index}]`
    const relation = record(value)
    if (!relation) { add('E_SCHEMA', path, '关系必须是对象'); return }
    const id = allocate(relation.ref, 'rel', `${path}.ref`)
    const members = relation.members ?? relation.memberIds
    if (!Array.isArray(members)) { add('E_SCHEMA', `${path}.members`, 'members 必须是 ref 数组'); return }
    const memberIds = members.map((ref, memberIndex) => {
      if (typeof ref !== 'string' || idMap[ref] === undefined) { add('E_REF_UNKNOWN', `${path}.members[${memberIndex}]`, `未知部件引用 ${String(ref)}`, { refs: { ref }, repairHint: '先声明对应节点，再引用其 ref' }); return null }
      return idMap[ref]
    })
    if (relation.linkPolicy === undefined) addDefault(`${path}.linkPolicy`, 'independent')
    if (relation.rule === undefined) addDefault(`${path}.rule`, {})
    if (id) relations[id] = { id, kind: relation.kind, memberIds, rule: clone(relation.rule ?? {}), linkPolicy: relation.linkPolicy ?? 'independent' }
  })

  const links: Record<string, unknown> = {}
  const linkInput = tree?.links ?? []
  if (!Array.isArray(linkInput)) add('E_SCHEMA', 'links', 'links 必须是数组')
  else linkInput.forEach((value, index) => {
    const path = `links[${index}]`
    const link = record(value)
    if (!link) { add('E_SCHEMA', path, '链接必须是对象'); return }
    const id = allocate(link.ref, 'lnk', `${path}.ref`)
    const compileEndpoint = (value: unknown, endpointPath: string): JsonRecord | null => {
      const endpoint = record(value)
      if (!endpoint) { add('E_SCHEMA', endpointPath, '链接端点必须是对象'); return null }
      if (endpoint.scope === 'global') {
        if (typeof endpoint.key !== 'string' || globals[endpoint.key] === undefined) { add('E_REF_UNKNOWN', endpointPath, `全局变量 ${String(endpoint.key)} 不存在`, { repairHint: '在 globals 中声明，或改用部件 ref + param' }); return null }
        return { scope: 'global', key: endpoint.key }
      }
      if (typeof endpoint.ref !== 'string' || typeof endpoint.param !== 'string' || idMap[endpoint.ref] === undefined) {
        add('E_REF_UNKNOWN', endpointPath, `链接端点需要已声明的 ref 和 param`, { actual: endpoint, repairHint: '使用 {ref:"部件引用",param:"参数名"}；不要生成正式 ID' })
        return null
      }
      return { scope: 'component', componentId: idMap[endpoint.ref], param: endpoint.param }
    }
    const from = compileEndpoint(link.from, `${path}.from`)
    const to = compileEndpoint(link.to, `${path}.to`)
    if (link.enabled === undefined) addDefault(`${path}.enabled`, true)
    if (id && from && to) {
      links[id] = { id, from, to, enabled: link.enabled ?? true, ...(link.expr === undefined ? {} : { expr: link.expr }) }
      const targetId = typeof to.componentId === 'string' ? to.componentId : ''
      const target = record(components[targetId])
      if (target && typeof to.param === 'string') {
        const sources = record(target.paramSources) ?? {}
        sources[to.param] = { kind: 'link', linkId: id }
        target.paramSources = sources
      }
    }
  })

  const metaName = typeof tree?.name === 'string' && tree.name.trim() ? tree.name : 'LLM 生成设计'
  if (tree?.name === undefined) addDefault('name', metaName)
  const document = {
    schema: 'fastlda.design/v1', schemaVersion: 1, revision: 0,
    documentId: context.documentId ?? generatedId('doc', `${context.seed}\ndocument`),
    units: { ...UNITS }, axes: { ...AXES },
    meta: { name: metaName, createdAtMs: context.createdAtMs ?? 0, appVersion: context.appVersion },
    rootOrder, components, relations, links, globals, assets: {}, airfoils: {},
  } as unknown as FastLDADocument

  if (!issues.some(issue => issue.severity === 'error')) {
    const loaded = loadDesignDocument(document)
    for (const warning of loaded.warnings) issues.push({ code: warning.code, severity: 'warning', path: 'document', message: warning.message })
    if (!loaded.ok) {
      const error = loaded.error
      add(error?.code ?? 'E_SCHEMA', error?.refs?.componentId ? `components.${String(error.refs.componentId)}` : 'document', error?.message ?? '核心加载失败', { refs: error?.refs as Record<string, unknown> | undefined, repairHint: '修正引用或参数后重新编译；不要绕过核心不变量' })
    }
  }
  const ok = !issues.some(issue => issue.severity === 'error')
  return {
    ok,
    schema: DESIGN_TREE_GEN_SCHEMA,
    schemaVersion: DESIGN_TREE_GEN_SCHEMA_VERSION,
    compilerVersion: DESIGN_TREE_COMPILER_VERSION,
    schemaHash: schemaInfo.schemaHash,
    seed: context.seed,
    baseRevision: context.baseRevision ?? 0,
    sourceFormat: 'design-tree-gen',
    sourceHash: context.sourceHash ?? sha256Digest(canonicalJson(input)),
    ...(ok ? { contentHash: sha256Digest(canonicalJson(document)) } : {}),
    document: ok ? document : null,
    componentCount: Object.keys(components).length,
    idMap,
    issues,
    defaultsApplied,
    templateVersions: { ...schemaInfo.templateVersions, ...templateVersions },
    acceptance: Array.isArray(tree?.acceptance) ? clone(tree.acceptance) : [],
  }
}
