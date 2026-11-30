/**
 * 生成门面：其他领域只需要这三个函数。
 *
 * - `generatePart(spec)`：产出网格 + 锚点 + 度量 + 问题清单（03 视口、05 导出用）；
 * - `measurePart(spec, frame?)`：只取度量（05 的检查用），带 `frame` 时额外给世界 AABB；
 * - `validatePart(spec)`：只取问题清单（01 的不变量检查、04 的 AI 反馈用）。
 *
 * 三者都是**纯查询**：不写文档、不进历史、不缓存（02 §5.5 末段）。
 */

import type { AabbMm, FramePose } from '../shared/math.js'
import { transformAabb } from '../shared/math.js'
import type { AnchorSet } from '../shared/anchors.js'
import type { GeometryIssue } from '../shared/issues.js'
import { GeometryError, hasError } from '../shared/issues.js'
import type { MeasureResult, VolumeQuality } from '../shared/measure.js'
import type { Lod } from '../shared/lod.js'
import type { GeneratedPart, ParamRecord } from './types.js'
import type { AirfoilGeometry } from '../airfoil/types.js'
import type { PartDefinition } from './definition.js'
import { generateFromDefinition } from './definition.js'
import { getTemplate, requireTemplate, listTemplates } from './registry.js'
import { DEFAULT_PART_DEFINITIONS, ensureDefaultTemplates } from './default-templates.js'

export interface PartSpecInput {
  templateId: string
  params?: ParamRecord | Readonly<Record<string, unknown>>
  /** `preview` 用低分段（拖动中），省略 = `final`。 */
  lod?: Lod
  airfoils?: Readonly<Record<string, AirfoilGeometry>>
}

export interface PartGeneration {
  part: GeneratedPart
  definition: PartDefinition | null
  templateId: string
  /** 只要有 error 级问题，就说明这份几何还不能进装配。 */
  ok: boolean
}

function definitionFor(templateId: string): PartDefinition | null {
  return DEFAULT_PART_DEFINITIONS.find((definition) => definition.templateId === templateId) ?? null
}

/**
 * 生成几何。未知模板**抛错**（`GeometryError` / `TEMPLATE_UNKNOWN`）而不是返回空网格：
 * 空网格会被下游当成"部件存在但没几何"，比失败更难查。
 */
export function generatePart(spec: PartSpecInput | string, params?: Readonly<Record<string, unknown>>): GeneratedPart {
  const normalized: PartSpecInput = typeof spec === 'string' ? { templateId: spec, params } : spec
  ensureDefaultTemplates()
  const template = requireTemplate(normalized.templateId)
  return template.generate((normalized.params ?? {}) as ParamRecord, {
    preview: normalized.lod === 'preview',
    ...(normalized.airfoils ? { airfoils: normalized.airfoils } : {})
  })
}

/** 不抛异常的版本：给 AI/批处理用，失败也拿到错误码与定位。 */
export function tryGeneratePart(spec: PartSpecInput | string): PartGeneration | { ok: false; error: GeometryError } {
  const normalized: PartSpecInput = typeof spec === 'string' ? { templateId: spec } : spec
  try {
    ensureDefaultTemplates()
    if (!getTemplate(normalized.templateId)) {
      return {
        ok: false,
        error: new GeometryError(
          'TEMPLATE_UNKNOWN',
          `未知模板 \`${normalized.templateId}\`；可用：${listTemplates().map((t) => t.templateId).join(', ')}`,
          undefined,
          'geometry.templateId'
        )
      }
    }
    const part = generatePart(normalized)
    return {
      part,
      definition: definitionFor(normalized.templateId),
      templateId: normalized.templateId,
      ok: !hasError(part.issues as GeometryIssue[])
    }
  } catch (error) {
    if (error instanceof GeometryError) return { ok: false, error }
    throw error
  }
}

/** 直接从定义生成（测试与内部使用，不经过注册表）。 */
export function generateFromPartDefinition(
  definition: PartDefinition,
  params?: Readonly<Record<string, unknown>>,
  lod?: Lod
): GeneratedPart {
  return generateFromDefinition(definition, params, { preview: lod === 'preview' })
}

/**
 * 度量。`frame` 只影响 `bboxWorldAabbMm`（含父链的 pose 由核心层组合后传入）；
 * 不传时该字段为 `null`——**不猜**世界位置。
 */
export function measurePart(spec: PartSpecInput | string, frame?: FramePose | null): MeasureResult {
  const part = generatePart(spec)
  return measureOfGeneratedPart(part, frame ?? null)
}

/** 由已生成的部件构造度量（避免重复生成）。 */
export function measureOfGeneratedPart(part: GeneratedPart, frame?: FramePose | null): MeasureResult {
  const bbox: AabbMm = [
    part.bboxAabbMm[0],
    part.bboxAabbMm[1],
    part.bboxAabbMm[2],
    part.bboxAabbMm[3],
    part.bboxAabbMm[4],
    part.bboxAabbMm[5]
  ]
  const volumeQuality: VolumeQuality = part.metrics.volumeQuality
  return {
    bboxAabbMm: bbox,
    bboxWorldAabbMm: frame ? transformAabb(bbox, frame) : null,
    anchors: part.anchors as unknown as AnchorSet,
    axis: part.spinAxis,
    tipPathRadiusMm: part.tipPathRadius,
    innerRadiusMm: part.innerRadiusMm,
    triCount: part.metrics.triCount,
    vertexCount: part.metrics.vertexCount,
    watertight: part.metrics.watertight,
    volumeMm3: part.metrics.volumeMm3,
    volumeQuality,
    hullVolumeMm3: part.metrics.hullVolumeMm3,
    composite: part.metrics.composite,
    bodyCount: part.metrics.bodyCount,
    genus: readDerivedNumber(part, 'genus'),
    // 拓扑诊断量由 `generateFromDefinition` 写入 `derived`（契约 `GeometryMetrics` 不含这两项）。
    // 早于该字段生成的产物没有它们时回退到契约里的对应计数，**不编造 0**。
    boundaryEdgeCount: readDerivedNumber(part, 'boundaryEdgeCount') ?? 0,
    nonManifoldEdgeCount: part.metrics.nonManifoldEdgeCount,
    inconsistentWindingCount: readDerivedNumber(part, 'inconsistentWindingCount') ?? 0,
    degenerateTriangleCount: part.metrics.degenerateTriangleCount
  }
}

/** 从 `GeneratedPart.derived` 里读一个数值；缺失或类型不符时返回 `null`（而不是 0）。 */
function readDerivedNumber(part: GeneratedPart, key: string): number | null {
  const raw = part.derived[key]
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

/** 只取问题清单。 */
export function validatePart(spec: PartSpecInput | string): GeometryIssue[] {
  return generatePart(spec).issues as GeometryIssue[]
}
