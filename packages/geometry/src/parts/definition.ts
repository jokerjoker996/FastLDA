/**
 * 模板定义层：把"参数 schema + 生成函数"适配成公共契约 `PartTemplate`。
 *
 * 分工（不要合并）：
 * - `types.ts` 是对外契约（已冻结）：`PartTemplate.generate(params, options) -> GeneratedPart`；
 * - 本文件是**内部**定义：`PartDefinition` 用 `ParamSchema`（键 → spec 表）描述参数，
 *   生成函数返回 `PartBuildResult`（bodies + anchors + 派生量），
 *   由 `createPartTemplate()` 适配成公共契约。
 *
 * 这样做的原因：公共契约要求 `parameters: ParamSpec[]`（数组，便于界面顺序渲染），
 * 而生成器内部用"键 → spec"的映射查默认值/范围更直接。两者是同一份数据的两种视图，
 * 转换是纯函数、无状态，不会出现两份真相。
 */

import type { Vec3 } from '../shared/math.js'
import { aabbIsEmpty } from '../shared/math.js'
import type { AnchorSet, RequiredAnchorSpec } from '../shared/anchors.js'
import { validateAnchors } from '../shared/anchors.js'
import type { BodyMesh, MeshData } from '../shared/mesh.js'
import { mergeMeshes } from '../shared/mesh.js'
import type { GeometryIssue } from '../shared/issues.js'
import { issue } from '../shared/issues.js'
import type { MeasureResult, VolumeQuality } from '../shared/measure.js'
import { measureBodies } from '../shared/measure.js'
import type { ParamSchema, ParamType, ParamValues } from '../shared/params.js'
import type { AirfoilGeometry } from '../airfoil/types.js'
import { defaultOf, resolveParams } from '../shared/params.js'
import { normalizeLod, type Lod } from '../shared/lod.js'
import type {
  AnchorSet as ApiAnchorSet,
  DeformMode,
  GenerateOptions,
  GeneratedPart,
  GeometryMetrics,
  MeshGroup as ApiMeshGroup,
  ParamKind,
  ParamRecord,
  ParamSpec as ApiParamSpec,
  ParamValue as ApiParamValue,
  PartTemplate,
  PartType
} from './types.js'

export type ClosureKind = 'solid' | 'composite' | 'sheet'

export interface PartBuildContext {
  templateId: string
  lod: Lod
  /** 已按 schema 规整的参数（补默认值 + 夹紧）。 */
  params: ParamValues
  /** 用户原始输入，供需要原样结构的参数（`sections`）使用。 */
  raw: Readonly<Record<string, unknown>>
  airfoils?: Readonly<Record<string, AirfoilGeometry>>
}

export interface PartBuildResult {
  bodies: BodyMesh[]
  anchors: AnchorSet
  /** 旋转类部件的转轴（局部系）；非旋转类为 `null`。 */
  axis: Vec3 | null
  /** 桨盘半径（`rot`/`prop`），mm；其余 `null`。 */
  tipPathRadiusMm: number | null
  /** 涵道内壁最小内半径（仅 duct），mm；其余 `null`。 */
  innerRadiusMm: number | null
  /** 派生量（非参数真值），例如 `tipClearance`。 */
  derived?: Record<string, number | string | boolean | null>
  /** 生成期发现的问题（例如截面站位不单调），由适配层并入最终 issue 清单。 */
  issues?: GeometryIssue[]
  /** 近似声明与降级说明。 */
  notes?: string[]
}

export interface PartDefinition {
  templateId: string
  displayName: string
  category: PartType
  types: readonly PartType[]
  generatorVersion: string
  originPolicy: string
  spinAxisRequired: boolean
  /** 静态转轴（旋转类模板恒为 `+Z`，与 `anchors.shaft.direction` 逐位相等）。 */
  spinAxis?: Vec3 | null
  closure: ClosureKind
  schema: ParamSchema
  requiredAnchors: readonly RequiredAnchorSpec[]
  build(ctx: PartBuildContext): PartBuildResult
}

// ───────────────────────────── schema → 公共 ParamSpec[] ─────────────────────────────

function toParamKind(type: ParamType): ParamKind {
  switch (type) {
    case 'length':
      return 'length'
    case 'number':
      return 'ratio'
    case 'int':
      return 'int'
    case 'enum':
      return 'enum'
    case 'string':
      return 'string'
    case 'bool':
      return 'bool'
    case 'vec3':
      return 'vec3'
    case 'sections':
      return 'sections'
    default:
      return 'ratio'
  }
}

function toDeformMode(mode: DeformMode): DeformMode {
  return mode
}

/** 键 → spec 表 转换为界面用的有序数组（键名排序，保证确定性）。 */
export function toParamSpecList(schema: ParamSchema): ApiParamSpec[] {
  const out: ApiParamSpec[] = []
  for (const key of Object.keys(schema).sort()) {
    const spec = schema[key]
    if (!spec) continue
    const base: ApiParamSpec = {
      key,
      kind: toParamKind(spec.type),
      default: defaultOf(spec) as unknown as ApiParamValue,
      mode: toDeformMode(spec.mode),
      unit: unitFor(spec.type, spec.type === 'length' ? spec.unit : undefined)
    }
    if (spec.label !== undefined) base.note = spec.label
    if (spec.note !== undefined) base.note = base.note ? `${base.note}；${spec.note}` : spec.note
    if (spec.type === 'length' || spec.type === 'number' || spec.type === 'int') {
      base.min = spec.min
      base.max = spec.max
      if (spec.step !== undefined) base.step = spec.step
    }
    if (spec.type === 'enum') base.values = [...spec.values]
    out.push(base)
  }
  return out
}

function unitFor(
  type: ParamType,
  unit: 'mm' | 'deg' | 'count' | 'ratio' | undefined
): ApiParamSpec['unit'] {
  if (unit) return unit
  if (type === 'length') return 'mm'
  if (type === 'int') return 'count'
  if (type === 'enum' || type === 'bool') return '-'
  if (type === 'number') return 'ratio'
  if (type === 'vec3') return 'mm'
  return '-'
}

// ───────────────────────────── 生成 ─────────────────────────────

/** 生成器的唯一入口（内部）。所有产物都在**部件局部系**、单位 mm。 */
export function generateFromDefinition(
  definition: PartDefinition,
  rawParams: Readonly<Record<string, unknown>> | ParamRecord | undefined,
  options: GenerateOptions = {}
): GeneratedPart {
  const lod = normalizeLod(options.preview ? 'preview' : 'final')
  const resolved = resolveParams(definition.schema, rawParams as Readonly<Record<string, unknown>> | undefined, 'params')
  const issues: GeometryIssue[] = [...resolved.issues]

  const built = definition.build({
    templateId: definition.templateId,
    lod,
    params: resolved.values,
    raw: (rawParams ?? {}) as Readonly<Record<string, unknown>>,
    ...(options.airfoils ? { airfoils: options.airfoils } : {})
  })

  const anchors = built.anchors
  issues.push(...validateAnchors(anchors, definition.requiredAnchors, 'anchors'))
  if (built.issues && built.issues.length > 0) issues.push(...built.issues)

  // 不变量：旋转类部件必须有 shaft 锚点，且 spinAxis ≡ anchors.shaft.direction（逐位相等）。
  const shaft = anchors['shaft']
  if (definition.spinAxisRequired && !shaft) {
    issues.push(
      issue('ANCHOR_MISSING', 'error', 'anchors/shaft', '旋转类部件必须提供 `shaft`（role=rotation_axis）锚点')
    )
  }

  const measure = measureBodies(
    built.bodies,
    {
      anchors,
      axis: built.axis,
      tipPathRadiusMm: built.tipPathRadiusMm,
      innerRadiusMm: built.innerRadiusMm
    },
    null
  )

  if (built.bodies.length === 0) {
    issues.push(issue('MESH_NOT_CLOSED', 'error', 'bodies', '生成结果为空网格（模板没有产出任何 body）'))
  }
  const declaredWatertight = definition.closure !== 'sheet'
  if (declaredWatertight && !measure.watertight) {
    issues.push(
      issue(
        'MESH_NOT_CLOSED',
        'error',
        'bodies',
        `模板声明的闭合性为 \`${definition.closure}\`，但实测 watertight=false（边界边 ${measure.boundaryEdgeCount}、非流形边 ${measure.nonManifoldEdgeCount}）`
      )
    )
  }
  if (!declaredWatertight && measure.watertight) {
    issues.push(
      issue('MESH_NOT_CLOSED', 'warning', 'bodies', '模板声明为片体，但实测闭合；请复核闭合性声明')
    )
  }
  if (aabbIsEmpty(measure.bboxAabbMm)) {
    issues.push(issue('MESH_NOT_CLOSED', 'error', 'bodies', '包围盒为空（网格退化）'))
  }

  const merged = mergeBodyMeshes(built.bodies)
  const derived: Record<string, number | string | boolean | null> = {
    tipPathRadius: built.tipPathRadiusMm,
    innerRadiusMm: built.innerRadiusMm,
    // 拓扑诊断量随 `derived` 带出：契约的 `GeometryMetrics` 只保留非流形/退化计数，
    // 但 05 的 CHK-MESH-01 需要边界边与绕向不一致的实测值。放在 `derived` 里**不新增契约字段**，
    // 也让 `measurePart()` 能把真实值复原（而不是只能给 0）。
    boundaryEdgeCount: measure.boundaryEdgeCount,
    nonManifoldEdgeCount: measure.nonManifoldEdgeCount,
    inconsistentWindingCount: measure.inconsistentWindingCount,
    degenerateTriangleCount: measure.degenerateTriangleCount,
    genus: measure.genus,
    bodyCount: measure.bodyCount,
    ...(built.derived ?? {})
  }

  return {
    templateId: definition.templateId,
    generatorVersion: definition.generatorVersion,
    params: toParamRecord(resolved.values),
    mesh: merged,
    anchors: anchors as unknown as ApiAnchorSet,
    bboxAabbMm: [measure.bboxAabbMm[0], measure.bboxAabbMm[1], measure.bboxAabbMm[2], measure.bboxAabbMm[3], measure.bboxAabbMm[4], measure.bboxAabbMm[5]],
    tipPathRadius: built.tipPathRadiusMm,
    innerRadiusMm: built.innerRadiusMm,
    metrics: toMetrics(measure),
    derived,
    notes: built.notes && built.notes.length > 0 ? [...built.notes] : [],
    issues,
    originPolicy: definition.originPolicy,
    spinAxis: built.axis ? [built.axis[0], built.axis[1], built.axis[2]] : null
  }
}

function toMetrics(measure: MeasureResult): GeometryMetrics {
  const volumeQuality: VolumeQuality = measure.volumeQuality
  return {
    vertexCount: measure.vertexCount,
    triCount: measure.triCount,
    watertight: measure.watertight,
    nonManifoldEdgeCount: measure.nonManifoldEdgeCount,
    degenerateTriangleCount: measure.degenerateTriangleCount,
    volumeMm3: measure.volumeMm3,
    volumeQuality,
    hullVolumeMm3: measure.hullVolumeMm3,
    composite: measure.composite,
    bodyCount: measure.bodyCount
  }
}

/** 多 body 合并成一个 MeshData，并填 `groups`（每 body 一段索引区间）。 */
export function mergeBodyMeshes(bodies: readonly BodyMesh[]): MeshData & { groups: ApiMeshGroup[] } {
  const meshes = bodies.map((body) => body.mesh)
  const merged = mergeMeshes(meshes)
  const groups: ApiMeshGroup[] = []
  let start = 0
  for (const body of bodies) {
    const count = body.mesh.indices.length
    groups.push({ name: body.name, start, count })
    start += count
  }
  return { positions: merged.positions, indices: merged.indices, groups }
}

/** 内部 `ParamValues` → 契约 `ParamRecord`（同一份数据；数组型参数原样透传）。 */
export function toParamRecord(values: ParamValues): ParamRecord {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) out[key] = value
  return out as unknown as ParamRecord
}

/** 定义 → 公共契约 `PartTemplate`。 */
export function createPartTemplate(definition: PartDefinition): PartTemplate {
  return {
    templateId: definition.templateId,
    displayName: definition.displayName,
    types: [...definition.types],
    originPolicy: definition.originPolicy,
    generatorVersion: definition.generatorVersion,
    parameters: toParamSpecList(definition.schema),
    requiredAnchors: definition.requiredAnchors.map((spec) => spec.name),
    spinAxis: definition.spinAxis ?? null,
    declaredWatertight: definition.closure !== 'sheet',
    generate(params: ParamRecord, options: GenerateOptions): GeneratedPart {
      return generateFromDefinition(definition, params, options)
    }
  }
}

/** 便捷构造：把一组定义一次性转成契约对象。 */
export function createPartTemplates(definitions: readonly PartDefinition[]): PartTemplate[] {
  return definitions.map((definition) => createPartTemplate(definition))
}
