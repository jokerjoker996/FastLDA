/**
 * 面向 Step 的只读建模投影。
 *
 * - 只读当前文档，不写文档、不发整份文档、不依赖 UI / Electron / three。
 * - 几何只复用 @fastlda/geometry 的生成与测量门面；世界父链只复用 @fastlda/core。
 * - 所有不可判定项都显式返回 null / unknown / skipped，不用参数猜几何。
 */

import { matrixToEulerDeg, validateDocument, worldTransformOf } from '@fastlda/core'
import {
  airfoilGeometryFromAsset,
  computeAirfoilMetrics,
  ensureDefaultTemplates,
  generatePart,
  getTemplate,
  isClosedManifold,
  measureBodies,
  transformAabb,
  type AabbMm,
  type FramePose,
  type GeneratedPart,
  type MeasureResult,
  type PartTemplate,
} from '@fastlda/geometry'
import type { Airfoil, Component, FastLDADocument, Vec3 } from './types'

export const MODELING_CONTEXT_INCLUDES = [
  'params', 'frame', 'geometry', 'links', 'relations', 'airfoils', 'rules', 'templates', 'validation',
] as const
export const GEOMETRY_METRICS = ['bbox', 'topology', 'volume', 'mass'] as const
export const GEOMETRY_SPACES = ['local', 'world', 'both'] as const
export const MODELING_SCOPES = ['targets', 'selection', 'all'] as const

export type ModelingContextInclude = (typeof MODELING_CONTEXT_INCLUDES)[number]
export type GeometryMetric = (typeof GEOMETRY_METRICS)[number]
export type GeometrySpace = (typeof GEOMETRY_SPACES)[number]
export type ModelingScope = (typeof MODELING_SCOPES)[number]

export interface ModelingTargetInput {
  scope?: ModelingScope
  targetIds?: string[]
  depth?: number
  limit?: number
}

export interface ModelingContextInput extends ModelingTargetInput {
  include?: ModelingContextInclude[]
}

export interface GeometryMeasureInput extends ModelingTargetInput {
  metrics?: GeometryMetric[]
  space?: GeometrySpace
  /** 仅用于把实测体积换算质量；没有它时质量保持 null，绝不猜材料密度。 */
  densityKgPerM3?: number
}

export interface ReadonlySessionState {
  selection?: readonly string[]
}

export interface ProjectionNotice {
  kind: string
  id?: string
  reason: string
}

export interface WorldFrameProjection {
  position: Vec3
  rotationDeg: Vec3
  scale: Vec3
}

export interface ModelingPartProjection {
  id: string
  type: string
  role: string | null
  name: string
  parentId: string | null
  order: number
  depth: number
  params?: Record<string, unknown>
  paramSources?: Component['paramSources']
  truncatedParams?: string[]
  invalidParams?: string[]
  frame?: Component['frame']
  worldFrame?: WorldFrameProjection | null
  geometry?: {
    source: 'document' | 'legacy-type' | 'persistent-mesh' | 'none'
    templateId: string | null
    generatorVersion: string | null
    meshAvailable: boolean
  } | null
  mount?: Component['mount'] | null
  assetId?: string | null
  tags?: string[]
  notes?: string
  truncatedFields: string[]
}

export interface RuleFieldProjection {
  name: string
  type: 'number' | 'string' | 'boolean' | 'vec3' | 'enum' | 'number[2]' | 'enum[2]' | 'object[]'
  default?: unknown
  min?: number
  max?: number
  values?: string[]
}

export interface AvailableRuleProjection {
  kind: 'mirror' | 'array' | 'coaxial' | 'tilt'
  fields: RuleFieldProjection[]
  memberCount: { exact?: number; min?: number }
  notes: string
}

export interface TemplateProjection {
  templateId: string
  documentGeneratorVersions: string[]
  registration: 'registered' | 'missing'
  displayName: string | null
  registeredGeneratorVersion: string | null
  versionStatus: 'match' | 'mismatch' | 'unknown'
  types: string[]
  originPolicy: string | null
  declaredWatertight: boolean | null
  requiredAnchors: string[]
  parameters: PartTemplate['parameters'] | null
}

export interface AirfoilProjection {
  id: string
  status: 'available' | 'missing'
  name: string | null
  source: string | null
  contentHash: string | null
  license: Airfoil['license'] | null
  upperPointCount: number | null
  lowerPointCount: number | null
  metrics: ReturnType<typeof computeAirfoilMetrics> | null
}

export interface ValidationProjection {
  source: '@fastlda/core.validateDocument'
  scope: 'document'
  ok: boolean | null
  violations: ReturnType<typeof validateDocument>['violations']
  warnings: ReturnType<typeof validateDocument>['warnings']
  error: string | null
}

export interface ModelingContextResult {
  revision: number
  scope: ModelingScope
  rootIds: string[]
  depth: number
  include: ModelingContextInclude[]
  parts: ModelingPartProjection[]
  links: FastLDADocument['links'][string][]
  relations: FastLDADocument['relations'][string][]
  airfoils: AirfoilProjection[]
  availableRules: AvailableRuleProjection[]
  templates: TemplateProjection[]
  globals: Record<string, number | string | boolean>
  validation: ValidationProjection | null
  unknown: ProjectionNotice[]
  skipped: ProjectionNotice[]
  truncated: boolean
  truncatedFields: string[]
}

export interface AabbProjection {
  min: Vec3
  max: Vec3
}

export interface GeometryIssueProjection {
  code: string
  severity: string
  locator: string | null
  detail: string
}

export interface GeometryPartMeasurement {
  id: string
  status: 'ok' | 'degraded' | 'skipped' | 'error'
  source: 'template' | 'persistent-mesh' | null
  templateId: string | null
  documentGeneratorVersion: string | null
  actualGeneratorVersion: string | null
  versionStatus: 'match' | 'mismatch' | 'unknown' | 'not-applicable'
  localBBox: AabbProjection | null
  worldBBox: AabbProjection | null
  worldFrame: WorldFrameProjection | null
  watertight: boolean | null
  bodyCount: number | null
  composite: boolean | null
  genus: number | null
  vertexCount: number | null
  triCount: number | null
  boundaryEdgeCount: number | null
  nonManifoldEdgeCount: number | null
  inconsistentWindingCount: number | null
  degenerateTriangleCount: number | null
  localVolumeMm3: number | null
  /** 父链等比缩放后的实际体积；无缩放时与 localVolumeMm3 相同。 */
  volumeMm3: number | null
  volumeQuality: MeasureResult['volumeQuality'] | null
  densityKgPerM3: number | null
  massKg: number | null
  massG: number | null
  massStatus: 'computed' | 'unknown' | 'skipped'
  massSource: 'volume-density' | null
  declaredMassG: number | null
  issues: GeometryIssueProjection[]
  notes: string[]
  error: { code: string; message: string } | null
}

export interface GeometryMeasureResult {
  revision: number
  scope: ModelingScope
  rootIds: string[]
  depth: number
  metrics: GeometryMetric[]
  space: GeometrySpace
  densityKgPerM3: number | null
  units: { length: 'mm'; volume: 'mm^3'; mass: 'kg'; density: 'kg/m^3' }
  measurements: GeometryPartMeasurement[]
  unknown: ProjectionNotice[]
  skipped: ProjectionNotice[]
  truncated: boolean
  truncatedFields: string[]
}

const DEFAULT_CONTEXT_INCLUDE = [...MODELING_CONTEXT_INCLUDES]
const DEFAULT_METRICS = [...GEOMETRY_METRICS]
const MAX_TARGET_IDS = 128
const MAX_PROJECTION_NOTICES = 128
const MAX_PARAM_BYTES = 12_000
const MAX_SINGLE_PARAM_BYTES = 6_000

function asRecord(value: unknown): Record<string, unknown> {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('参数必须是对象')
  }
  return value as Record<string, unknown>
}

function invalid(message: string): Error {
  return new Error(`E_INVALID_ARGUMENT: ${message}`)
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], fallback: T, name: string): T {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw invalid(`${name} 必须是 ${allowed.join(' | ')}`)
  }
  return value as T
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${name} 必须是 ${min}..${max} 的整数`)
  }
  return value
}

function stringList(value: unknown, name: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_TARGET_IDS || value.some(item => typeof item !== 'string' || item.length === 0)) {
    throw invalid(`${name} 必须是最多 ${MAX_TARGET_IDS} 个非空字符串`)
  }
  return [...new Set(value as string[])]
}

function enumList<T extends string>(value: unknown, allowed: readonly T[], fallback: readonly T[], name: string): T[] {
  if (value === undefined) return [...fallback]
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !allowed.includes(item as T))) {
    throw invalid(`${name} 只能包含 ${allowed.join(' | ')}`)
  }
  return [...new Set(value as T[])]
}

interface NormalizedTargets {
  scope: ModelingScope
  requestedIds: string[]
  depth: number
  limit: number
}

function normalizeTargets(raw: Record<string, unknown>, defaultDepth: number, defaultLimit: number, maxLimit: number): NormalizedTargets {
  const scope = enumValue(raw.scope, MODELING_SCOPES, 'targets', 'scope')
  const requestedIds = stringList(raw.targetIds, 'targetIds')
  if (scope !== 'targets' && requestedIds.length > 0) throw invalid('targetIds 只能与 scope=targets 一起使用')
  const depth = boundedInteger(raw.depth, scope === 'all' ? 8 : defaultDepth, 0, 8, 'depth')
  const limit = boundedInteger(raw.limit, defaultLimit, 1, maxLimit, 'limit')
  return { scope, requestedIds, depth, limit }
}

interface ResolvedTargets {
  ids: string[]
  rootIds: string[]
  depths: Map<string, number>
  matchedCount: number
  unknown: ProjectionNotice[]
  truncated: boolean
}

function compareComponents(a: Component, b: Component): number {
  return a.order === b.order ? a.id.localeCompare(b.id) : a.order - b.order
}

function resolveTargets(document: FastLDADocument, input: NormalizedTargets, selection: readonly string[]): ResolvedTargets {
  const unknown: ProjectionNotice[] = []
  const requestedRoots = input.scope === 'targets'
    ? input.requestedIds
    : input.scope === 'selection'
      ? [...new Set(selection)]
      : [
          ...document.rootOrder,
          ...Object.values(document.components).filter(component => component.parentId === null).map(component => component.id),
        ]
  const rootIds = [...new Set(requestedRoots)]
  const existingRoots = rootIds.filter(id => {
    if (document.components[id]) return true
    unknown.push({ kind: 'target', id, reason: 'UNKNOWN_COMPONENT' })
    return false
  })
  const childrenOf = new Map<string, Component[]>()
  for (const component of Object.values(document.components)) {
    if (component.parentId === null) continue
    const siblings = childrenOf.get(component.parentId) ?? []
    siblings.push(component)
    childrenOf.set(component.parentId, siblings)
  }
  for (const siblings of childrenOf.values()) siblings.sort(compareComponents)

  const ordered: string[] = []
  const depths = new Map<string, number>()
  const visited = new Set<string>()
  let truncated = false
  const visit = (id: string, depth: number, ancestors: ReadonlySet<string>): void => {
    if (visited.has(id)) return
    const component = document.components[id]
    if (!component) return
    if (ancestors.has(id)) {
      unknown.push({ kind: 'cycle', id, reason: 'PARENT_CYCLE' })
      return
    }
    visited.add(id)
    depths.set(id, depth)
    ordered.push(id)
    const children = childrenOf.get(id) ?? []
    if (depth >= input.depth) {
      if (children.length > 0) truncated = true
      return
    }
    const nextAncestors = new Set(ancestors)
    nextAncestors.add(id)
    for (const child of children) visit(child.id, depth + 1, nextAncestors)
  }
  for (const id of existingRoots) visit(id, 0, new Set())
  if (input.scope === 'all') {
    for (const id of Object.keys(document.components).sort()) visit(id, 0, new Set())
  }
  const matchedCount = ordered.length
  if (matchedCount > input.limit) truncated = true
  return {
    ids: ordered.slice(0, input.limit), rootIds: existingRoots, depths, matchedCount, unknown, truncated,
  }
}

function pushBounded(target: ProjectionNotice[], notice: ProjectionNotice): void {
  if (target.length < MAX_PROJECTION_NOTICES) target.push(notice)
}

function validParentChain(document: FastLDADocument, id: string): boolean {
  const seen = new Set<string>()
  let cursor: string | null = id
  while (cursor !== null) {
    if (seen.has(cursor)) return false
    seen.add(cursor)
    const component: Component | undefined = document.components[cursor]
    if (!component) return false
    cursor = component.parentId
  }
  return true
}

interface WorldPose {
  frame: WorldFrameProjection
  pose: FramePose
  scale: number
}

function worldPoseOf(document: FastLDADocument, id: string): WorldPose | null {
  if (!validParentChain(document, id)) return null
  const world = worldTransformOf(document, id)
  if (!world || !Number.isFinite(world.scale) || world.scale <= 0) return null
  const rotationDeg = matrixToEulerDeg(world.rotation)
  if (![...world.position, ...rotationDeg].every(Number.isFinite)) return null
  return {
    frame: { position: [...world.position], rotationDeg, scale: [world.scale, world.scale, world.scale] },
    pose: { position: [...world.position], rotationDeg },
    scale: world.scale,
  }
}

function jsonSize(value: unknown): number | null {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? null : text.length
  } catch {
    return null
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasNonFiniteNumber(value: unknown, depth = 0): boolean {
  if (typeof value === 'number') return !Number.isFinite(value)
  if (depth > 16 || value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(item => hasNonFiniteNumber(item, depth + 1))
  return Object.values(value as Record<string, unknown>).some(item => hasNonFiniteNumber(item, depth + 1))
}

function projectParams(component: Component): { params: Record<string, unknown>; truncatedParams: string[]; invalidParams: string[] } {
  const params: Record<string, unknown> = {}
  const truncatedParams: string[] = []
  const invalidParams: string[] = []
  let bytes = 0
  for (const key of Object.keys(component.params).sort()) {
    const value = component.params[key]
    const size = jsonSize(value)
    if (size === null || hasNonFiniteNumber(value)) {
      invalidParams.push(key)
      continue
    }
    if (size > MAX_SINGLE_PARAM_BYTES || bytes + size > MAX_PARAM_BYTES) {
      truncatedParams.push(key)
      continue
    }
    params[key] = cloneJson(value)
    bytes += size
  }
  return { params, truncatedParams, invalidParams }
}

function projectParamSources(component: Component): { sources: Component['paramSources']; truncated: boolean } {
  const entries = Object.entries(component.paramSources ?? {}).slice(0, 128)
  return { sources: Object.fromEntries(entries.map(([key, source]) => [key, cloneJson(source)])), truncated: Object.keys(component.paramSources ?? {}).length > entries.length }
}

function legacyTemplateId(component: Component): string | null {
  if (component.assetId || component.mesh) return null
  if (component.type === 'body') return 'fastlda.body'
  if (component.type === 'arm') return 'fastlda.arm'
  if (component.type === 'rot' || component.type === 'prop') return 'fastlda.rot.prop'
  if (component.type === 'duct') return 'fastlda.duct'
  if (component.type === 'wing') return component.params.wingMode === 'sections' ? 'fastlda.wing.sections' : 'fastlda.wing.template'
  return null
}

function templateFor(component: Component): { templateId: string | null; source: 'document' | 'legacy-type' | 'none' } {
  if (component.geometry?.templateId) return { templateId: component.geometry.templateId, source: 'document' }
  const templateId = legacyTemplateId(component)
  return { templateId, source: templateId ? 'legacy-type' : 'none' }
}

function text(value: string, max: number): { value: string; truncated: boolean } {
  return { value: value.slice(0, max), truncated: value.length > max }
}

function projectPart(document: FastLDADocument, component: Component, depth: number, includes: ReadonlySet<ModelingContextInclude>, unknown: ProjectionNotice[]): ModelingPartProjection {
  const truncatedFields: string[] = []
  const name = text(component.name, 256)
  if (name.truncated) truncatedFields.push('name')
  const result: ModelingPartProjection = {
    id: component.id,
    type: component.type,
    role: component.role ?? null,
    name: name.value,
    parentId: component.parentId,
    order: component.order,
    depth,
    truncatedFields,
  }
  if (includes.has('params')) {
    const projected = projectParams(component)
    result.params = projected.params
    result.truncatedParams = projected.truncatedParams
    result.invalidParams = projected.invalidParams
    if (projected.truncatedParams.length > 0) truncatedFields.push('params')
    if (projected.invalidParams.length > 0) truncatedFields.push('invalidParams')
    const sources = projectParamSources(component)
    result.paramSources = sources.sources
    if (sources.truncated) truncatedFields.push('paramSources')
  }
  if (includes.has('frame')) {
    result.frame = cloneJson(component.frame)
    const world = worldPoseOf(document, component.id)
    result.worldFrame = world?.frame ?? null
    if (!world) pushBounded(unknown, { kind: 'worldFrame', id: component.id, reason: 'PARENT_CHAIN_INVALID' })
  }
  if (includes.has('geometry')) {
    const template = templateFor(component)
    result.geometry = {
      source: component.mesh ? 'persistent-mesh' : template.source,
      templateId: component.mesh ? null : template.templateId,
      generatorVersion: component.geometry?.generatorVersion ?? null,
      meshAvailable: Boolean(component.mesh),
    }
    result.assetId = component.assetId ?? null
    result.mount = component.mount ? cloneJson(component.mount) : null
    result.tags = (component.tags ?? []).slice(0, 16).map(tag => tag.slice(0, 64))
    if ((component.tags ?? []).length > 16 || (component.tags ?? []).some(tag => tag.length > 64)) truncatedFields.push('tags')
    if (component.notes !== undefined) {
      const notes = text(component.notes, 500)
      result.notes = notes.value
      if (notes.truncated) truncatedFields.push('notes')
    }
  }
  return result
}

/**
 * 规则描述与 core 的 relation.upsert 解析器保持一致；这里只声明字段，不实现第二套规则。
 * 数值范围仍由核心命令校验最终裁决。
 */
export function buildAvailableRules(): AvailableRuleProjection[] {
  return [
    {
      kind: 'mirror', memberCount: { exact: 2 }, notes: 'plane 缺省 yz；space 缺省 parent。',
      fields: [
        { name: 'plane', type: 'enum', values: ['yz', 'xz', 'xy'], default: 'yz' },
        { name: 'space', type: 'enum', values: ['world', 'parent'], default: 'parent' },
        { name: 'origin', type: 'vec3', default: [0, 0, 0] },
        { name: 'toleranceMm', type: 'number' },
      ],
    },
    {
      kind: 'array', memberCount: { min: 1 }, notes: 'layoutMode=circular 使用 radiusMm/center/axis；linear 使用 direction/spacingMm，rotateMembers 恒为 false。',
      fields: [
        { name: 'layoutMode', type: 'enum', values: ['circular', 'linear'], default: 'circular' },
        { name: 'count', type: 'number', default: 1, min: 1 },
        { name: 'radiusMm', type: 'number', default: 0 },
        { name: 'startAngleDeg', type: 'number', default: 0 },
        { name: 'center', type: 'vec3', default: [0, 0, 0] },
        { name: 'axis', type: 'enum', values: ['x', 'y', 'z'], default: 'z' },
        { name: 'direction', type: 'vec3', default: [1, 0, 0] },
        { name: 'spacingMm', type: 'number', default: 0 },
        { name: 'rotateMembers', type: 'boolean', default: true },
      ],
    },
    {
      kind: 'coaxial', memberCount: { exact: 2 }, notes: 'spacingMm 必须大于 0；diametersMm 与 spinDirs 都是长度为 2 的可选数组。',
      fields: [
        { name: 'spacingMm', type: 'number' },
        { name: 'stackAxis', type: 'enum', values: ['z'], default: 'z' },
        { name: 'diametersMm', type: 'number[2]' },
        { name: 'spinDirs', type: 'enum[2]', values: ['cw', 'ccw'] },
      ],
    },
    {
      kind: 'tilt', memberCount: { min: 1 }, notes: 'tiltAxis 会归一化且不能为零向量；tiltAngleDeg 必须位于 minDeg..maxDeg。',
      fields: [
        { name: 'tiltAxis', type: 'vec3', default: [0, 1, 0] },
        { name: 'pivotLocal', type: 'vec3', default: [0, 0, 0] },
        { name: 'tiltAngleDeg', type: 'number', default: 0 },
        { name: 'neutralDeg', type: 'number', default: 0 },
        { name: 'minDeg', type: 'number', default: -90 },
        { name: 'maxDeg', type: 'number', default: 90 },
        { name: 'states', type: 'object[]' },
      ],
    },
  ]
}

function versionStatus(documentVersions: string[], registeredVersion: string | null): TemplateProjection['versionStatus'] {
  if (!registeredVersion || documentVersions.length === 0) return 'unknown'
  return documentVersions.every(version => version === registeredVersion) ? 'match' : 'mismatch'
}

function templateProjection(templateId: string, documentVersions: string[]): TemplateProjection {
  const template = getTemplate(templateId)
  return {
    templateId,
    documentGeneratorVersions: documentVersions,
    registration: template ? 'registered' : 'missing',
    displayName: template?.displayName ?? null,
    registeredGeneratorVersion: template?.generatorVersion ?? null,
    versionStatus: versionStatus(documentVersions, template?.generatorVersion ?? null),
    types: template ? [...template.types] : [],
    originPolicy: template?.originPolicy ?? null,
    declaredWatertight: template?.declaredWatertight ?? null,
    requiredAnchors: template ? [...template.requiredAnchors] : [],
    parameters: template ? cloneJson(template.parameters) : null,
  }
}

function airfoilReferences(components: readonly Component[]): string[] {
  const ids = new Set<string>()
  for (const component of components) {
    const params = component.params
    if (typeof params.airfoilId === 'string' && params.airfoilId.trim()) ids.add(params.airfoilId)
    if (!Array.isArray(params.sections)) continue
    for (const section of params.sections) {
      if (typeof section !== 'object' || section === null || Array.isArray(section)) continue
      const id = (section as Record<string, unknown>).airfoilId
      if (typeof id === 'string' && id.trim()) ids.add(id)
    }
  }
  return [...ids].sort()
}

function projectAirfoil(id: string, asset: Airfoil | undefined): AirfoilProjection {
  if (!asset) return { id, status: 'missing', name: null, source: null, contentHash: null, license: null, upperPointCount: null, lowerPointCount: null, metrics: null }
  let metrics: ReturnType<typeof computeAirfoilMetrics> | null = null
  try { metrics = computeAirfoilMetrics(asset.upperPts, asset.lowerPts) } catch { metrics = null }
  return {
    id, status: 'available', name: asset.name, source: asset.source, contentHash: asset.contentHash,
    license: cloneJson(asset.license), upperPointCount: asset.upperPts.length, lowerPointCount: asset.lowerPts.length, metrics,
  }
}

function boundedValidation(document: FastLDADocument): { validation: ValidationProjection; truncated: boolean } {
  try {
    const result = validateDocument(document)
    const truncated = result.violations.length > 100 || result.warnings.length > 100
    return {
      validation: {
        source: '@fastlda/core.validateDocument', scope: 'document', ok: result.ok,
        violations: result.violations.slice(0, 100), warnings: result.warnings.slice(0, 100), error: null,
      },
      truncated,
    }
  } catch (error) {
    return {
      validation: {
        source: '@fastlda/core.validateDocument', scope: 'document', ok: null,
        violations: [], warnings: [], error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
      },
      truncated: false,
    }
  }
}

export function getModelingContext(
  document: FastLDADocument,
  rawInput: unknown = {},
  session: ReadonlySessionState = {},
): ModelingContextResult {
  const raw = asRecord(rawInput)
  const targets = normalizeTargets(raw, 2, 64, 128)
  const include = enumList(raw.include, MODELING_CONTEXT_INCLUDES, DEFAULT_CONTEXT_INCLUDE, 'include')
  const includes = new Set(include)
  const resolved = resolveTargets(document, targets, session.selection ?? [])
  const unknown = [...resolved.unknown]
  const skipped: ProjectionNotice[] = []
  const truncatedFields = new Set<string>()
  if (resolved.truncated) truncatedFields.add('parts')
  const parts = resolved.ids.map(id => projectPart(document, document.components[id]!, resolved.depths.get(id) ?? 0, includes, unknown))
  const includedIds = new Set(parts.map(part => part.id))
  if (parts.some(part => part.truncatedFields.length > 0)) truncatedFields.add('parts')

  let links: ModelingContextResult['links'] = []
  let relations: ModelingContextResult['relations'] = []
  const globals: ModelingContextResult['globals'] = {}
  if (includes.has('links')) {
    const allLinks = Object.values(document.links).filter(link => includedIds.has(link.to.componentId) || (link.from.scope === 'component' && includedIds.has(link.from.componentId)))
    links = allLinks.slice(0, 128).map(link => {
      const projected = cloneJson(link)
      if (projected.expr && projected.expr.length > 512) {
        projected.expr = projected.expr.slice(0, 512)
        truncatedFields.add('links.expr')
      }
      if (projected.from.scope === 'global') {
        const value = document.globals[projected.from.key]
        if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') globals[projected.from.key] = value
      }
      return projected
    })
    if (allLinks.length > links.length) truncatedFields.add('links')
  }
  if (includes.has('relations')) {
    const allRelations = Object.values(document.relations).filter(relation => relation.memberIds.some(id => includedIds.has(id)))
    relations = allRelations.slice(0, 64).map(relation => {
      const projected = cloneJson(relation)
      if ((jsonSize(projected.rule) ?? MAX_SINGLE_PARAM_BYTES + 1) > MAX_SINGLE_PARAM_BYTES) {
        projected.rule = null as never
        truncatedFields.add('relations.rule')
      }
      return projected
    })
    if (allRelations.length > relations.length) truncatedFields.add('relations')
  }

  let airfoils: AirfoilProjection[] = []
  if (includes.has('airfoils')) {
    const references = airfoilReferences(resolved.ids.map(id => document.components[id]!))
    airfoils = references.slice(0, 32).map(id => {
      const projected = projectAirfoil(id, document.airfoils[id])
      if (projected.status === 'missing') pushBounded(unknown, { kind: 'airfoil', id, reason: 'AIRFOIL_MISSING' })
      else if (!projected.metrics) pushBounded(unknown, { kind: 'airfoilMetrics', id, reason: 'AIRFOIL_METRICS_UNAVAILABLE' })
      return projected
    })
    if (references.length > airfoils.length) truncatedFields.add('airfoils')
  }

  let templates: TemplateProjection[] = []
  if (includes.has('templates')) {
    ensureDefaultTemplates()
    const versions = new Map<string, Set<string>>()
    for (const part of parts) {
      const component = document.components[part.id]!
      const templateId = component.mesh ? null : templateFor(component).templateId
      if (!templateId) continue
      const set = versions.get(templateId) ?? new Set<string>()
      if (component.geometry?.generatorVersion) set.add(component.geometry.generatorVersion)
      versions.set(templateId, set)
    }
    const entries = [...versions.entries()].sort(([a], [b]) => a.localeCompare(b))
    templates = entries.slice(0, 32).map(([id, documentVersions]) => templateProjection(id, [...documentVersions].sort()))
    if (entries.length > templates.length) truncatedFields.add('templates')
    for (const template of templates) if (template.registration === 'missing') pushBounded(unknown, { kind: 'template', id: template.templateId, reason: 'TEMPLATE_UNKNOWN' })
  }

  let validation: ValidationProjection | null = null
  if (includes.has('validation')) {
    const projected = boundedValidation(document)
    validation = projected.validation
    if (validation.ok === null) pushBounded(unknown, { kind: 'validation', reason: 'VALIDATION_UNAVAILABLE' })
    if (projected.truncated) truncatedFields.add('validation')
  }

  return {
    revision: document.revision,
    scope: targets.scope,
    rootIds: resolved.rootIds,
    depth: targets.depth,
    include,
    parts,
    links,
    relations,
    airfoils,
    availableRules: includes.has('rules') ? buildAvailableRules() : [],
    templates,
    globals,
    validation,
    unknown: unknown.slice(0, MAX_PROJECTION_NOTICES),
    skipped,
    truncated: truncatedFields.size > 0 || unknown.length > MAX_PROJECTION_NOTICES,
    truncatedFields: [...truncatedFields].sort(),
  }
}

function aabbProjection(aabb: AabbMm | null): AabbProjection | null {
  if (!aabb || !aabb.every(Number.isFinite)) return null
  return { min: [aabb[0], aabb[1], aabb[2]], max: [aabb[3], aabb[4], aabb[5]] }
}

function mirrorAabb(aabb: AabbMm, plane: Component['mirrorPlane']): AabbMm {
  const out = [...aabb] as AabbMm
  const axis: 0 | 1 | 2 | null = plane === 'yz' ? 0 : plane === 'xz' ? 1 : plane === 'xy' ? 2 : null
  if (axis !== null) {
    const min = out[axis]
    out[axis] = -out[axis + 3]!
    out[axis + 3] = -min
  }
  return out
}

function scaleAabb(aabb: AabbMm, scale: number): AabbMm {
  return [aabb[0] * scale, aabb[1] * scale, aabb[2] * scale, aabb[3] * scale, aabb[4] * scale, aabb[5] * scale]
}

function emptyMeasurement(component: Component): GeometryPartMeasurement {
  return {
    id: component.id, status: 'skipped', source: null, templateId: null,
    documentGeneratorVersion: component.geometry?.generatorVersion ?? null,
    actualGeneratorVersion: null, versionStatus: component.geometry ? 'unknown' : 'not-applicable',
    localBBox: null, worldBBox: null, worldFrame: null, watertight: null, bodyCount: null,
    composite: null, genus: null, vertexCount: null, triCount: null, boundaryEdgeCount: null,
    nonManifoldEdgeCount: null, inconsistentWindingCount: null, degenerateTriangleCount: null,
    localVolumeMm3: null, volumeMm3: null, volumeQuality: null,
    densityKgPerM3: null, massKg: null, massG: null, massStatus: 'skipped', massSource: null,
    declaredMassG: typeof component.params.massG === 'number' && Number.isFinite(component.params.massG) ? component.params.massG : null,
    issues: [], notes: [], error: null,
  }
}

function derivedNumber(part: GeneratedPart, key: string): number | null {
  const value = part.derived[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

type MeasurementValues = Omit<MeasureResult, 'boundaryEdgeCount' | 'inconsistentWindingCount'> & {
  boundaryEdgeCount: number | null
  inconsistentWindingCount: number | null
}

function generatedMeasure(part: GeneratedPart): MeasurementValues {
  return {
    bboxAabbMm: [...part.bboxAabbMm],
    bboxWorldAabbMm: null,
    anchors: part.anchors as unknown as MeasureResult['anchors'],
    axis: part.spinAxis,
    tipPathRadiusMm: part.tipPathRadius,
    innerRadiusMm: part.innerRadiusMm,
    triCount: part.metrics.triCount,
    vertexCount: part.metrics.vertexCount,
    watertight: part.metrics.watertight,
    volumeMm3: part.metrics.volumeMm3,
    volumeQuality: part.metrics.volumeQuality,
    hullVolumeMm3: part.metrics.hullVolumeMm3,
    composite: part.metrics.composite,
    bodyCount: part.metrics.bodyCount,
    genus: derivedNumber(part, 'genus'),
    boundaryEdgeCount: derivedNumber(part, 'boundaryEdgeCount'),
    nonManifoldEdgeCount: part.metrics.nonManifoldEdgeCount,
    inconsistentWindingCount: derivedNumber(part, 'inconsistentWindingCount'),
    degenerateTriangleCount: part.metrics.degenerateTriangleCount,
  }
}

function persistentMeshMeasure(component: Component): MeasurementValues | null {
  if (!component.mesh) return null
  const mesh = { positions: [...component.mesh.positions], indices: [...component.mesh.indices] }
  return measureBodies([{ name: 'mesh', mesh, closed: isClosedManifold(mesh) }], { anchors: {} }, null)
}

function projectIssues(part: GeneratedPart | null): GeometryIssueProjection[] {
  return (part?.issues ?? []).slice(0, 32).map(issue => ({
    code: issue.code, severity: issue.severity, locator: issue.locator ?? null, detail: issue.detail.slice(0, 500),
  }))
}

function geometryError(error: unknown): { code: string; message: string } {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : null
  return {
    code: typeof record?.code === 'string' ? record.code : 'E_GEOMETRY_BUILD_FAILED',
    message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
  }
}

export function measureGeometry(
  document: FastLDADocument,
  rawInput: unknown = {},
  session: ReadonlySessionState = {},
): GeometryMeasureResult {
  const raw = asRecord(rawInput)
  const targets = normalizeTargets(raw, 0, 16, 64)
  const metrics = enumList(raw.metrics, GEOMETRY_METRICS, DEFAULT_METRICS, 'metrics')
  const metricSet = new Set(metrics)
  const space = enumValue(raw.space, GEOMETRY_SPACES, 'both', 'space')
  let densityKgPerM3: number | null = null
  if (raw.densityKgPerM3 !== undefined) {
    if (typeof raw.densityKgPerM3 !== 'number' || !Number.isFinite(raw.densityKgPerM3) || raw.densityKgPerM3 <= 0 || raw.densityKgPerM3 > 1e9) {
      throw invalid('densityKgPerM3 必须是 (0, 1000000000] 的有限数')
    }
    densityKgPerM3 = raw.densityKgPerM3
  }
  const resolved = resolveTargets(document, targets, session.selection ?? [])
  const unknown = [...resolved.unknown]
  const skipped: ProjectionNotice[] = []
  const truncatedFields = new Set<string>()
  if (resolved.truncated) truncatedFields.add('measurements')
  ensureDefaultTemplates()
  const airfoils = Object.fromEntries(Object.values(document.airfoils).map(asset => [asset.id, airfoilGeometryFromAsset(asset)]))

  const measurements = resolved.ids.map(id => {
    const component = document.components[id]!
    const output = emptyMeasurement(component)
    const world = worldPoseOf(document, id)
    output.worldFrame = world?.frame ?? null
    if (!world && (space === 'world' || space === 'both') && metricSet.has('bbox')) {
      pushBounded(skipped, { kind: 'bbox-world', id, reason: 'PARENT_CHAIN_INVALID' })
    }

    let measure: MeasurementValues | null = null
    let generated: GeneratedPart | null = null
    try {
      if (component.mesh) {
        output.source = 'persistent-mesh'
        measure = persistentMeshMeasure(component)
        output.versionStatus = 'not-applicable'
      } else {
        const resolvedTemplate = templateFor(component)
        output.templateId = resolvedTemplate.templateId
        if (!resolvedTemplate.templateId) {
          output.error = { code: component.assetId ? 'ASSET_MESH_UNAVAILABLE' : 'NO_MEASURABLE_GEOMETRY', message: component.assetId ? '外部资产没有文档内网格，不能猜测测量值' : '部件没有参数化模板或持久网格' }
          pushBounded(skipped, { kind: 'geometry', id, reason: output.error.code })
          return output
        }
        output.source = 'template'
        generated = generatePart({ templateId: resolvedTemplate.templateId, params: component.params, airfoils })
        output.actualGeneratorVersion = generated.generatorVersion
        output.versionStatus = versionStatus(component.geometry?.generatorVersion ? [component.geometry.generatorVersion] : [], generated.generatorVersion)
        measure = generatedMeasure(generated)
        output.issues = projectIssues(generated)
        output.notes = (generated.notes ?? []).slice(0, 8).map(note => note.slice(0, 500))
        if (generated.issues.length > 32) truncatedFields.add('measurements.issues')
        if ((generated.notes ?? []).length > 8) truncatedFields.add('measurements.notes')
        output.status = generated.issues.some(issue => issue.severity === 'error') || output.versionStatus === 'mismatch' ? 'degraded' : 'ok'
      }
    } catch (error) {
      output.status = 'error'
      output.error = geometryError(error)
      output.issues = projectIssues(generated)
      pushBounded(skipped, { kind: 'geometry', id, reason: output.error.code })
      return output
    }

    if (!measure) {
      output.status = 'error'
      output.error = { code: 'MEASURE_UNAVAILABLE', message: '几何门面没有返回测量结果' }
      pushBounded(skipped, { kind: 'geometry', id, reason: 'MEASURE_UNAVAILABLE' })
      return output
    }
    if (output.source === 'persistent-mesh') output.status = 'ok'
    const localAabb = mirrorAabb(measure.bboxAabbMm, component.mirrorPlane)
    if (metricSet.has('bbox') && (space === 'local' || space === 'both')) output.localBBox = aabbProjection(localAabb)
    if (metricSet.has('bbox') && (space === 'world' || space === 'both') && world) {
      output.worldBBox = aabbProjection(transformAabb(scaleAabb(localAabb, world.scale), world.pose))
    }
    if (metricSet.has('topology')) {
      output.watertight = measure.watertight
      output.bodyCount = measure.bodyCount
      output.composite = measure.composite
      output.genus = measure.genus
      output.vertexCount = measure.vertexCount
      output.triCount = measure.triCount
      output.boundaryEdgeCount = measure.boundaryEdgeCount
      output.nonManifoldEdgeCount = measure.nonManifoldEdgeCount
      output.inconsistentWindingCount = measure.inconsistentWindingCount
      output.degenerateTriangleCount = measure.degenerateTriangleCount
    }
    if (metricSet.has('volume') || metricSet.has('mass')) {
      output.localVolumeMm3 = measure.volumeMm3
      output.volumeMm3 = measure.volumeMm3 === null || !world ? null : measure.volumeMm3 * world.scale ** 3
      output.volumeQuality = measure.volumeQuality
      if (!world && measure.volumeMm3 !== null) pushBounded(skipped, { kind: 'volume', id, reason: 'WORLD_SCALE_UNKNOWN' })
    }
    if (metricSet.has('mass')) {
      output.densityKgPerM3 = densityKgPerM3
      if (densityKgPerM3 === null) {
        output.massStatus = 'unknown'
        pushBounded(skipped, { kind: 'mass', id, reason: 'DENSITY_REQUIRED' })
      } else if (output.volumeMm3 === null) {
        output.massStatus = 'unknown'
        pushBounded(skipped, { kind: 'mass', id, reason: 'VOLUME_UNAVAILABLE' })
      } else {
        output.massKg = output.volumeMm3 * densityKgPerM3 / 1e9
        output.massG = output.massKg * 1000
        output.massStatus = 'computed'
        output.massSource = 'volume-density'
      }
    }
    return output
  })

  return {
    revision: document.revision,
    scope: targets.scope,
    rootIds: resolved.rootIds,
    depth: targets.depth,
    metrics,
    space,
    densityKgPerM3,
    units: { length: 'mm', volume: 'mm^3', mass: 'kg', density: 'kg/m^3' },
    measurements,
    unknown: unknown.slice(0, MAX_PROJECTION_NOTICES),
    skipped: skipped.slice(0, MAX_PROJECTION_NOTICES),
    truncated: truncatedFields.size > 0 || unknown.length > MAX_PROJECTION_NOTICES || skipped.length > MAX_PROJECTION_NOTICES || resolved.matchedCount > resolved.ids.length,
    truncatedFields: [...truncatedFields].sort(),
  }
}
