/**
 * 机身：3–8 截面放样 + 5 类截面族 + 首尾封盖。
 *
 * 契约：
 * - `originPolicy='nose_ref'`：局部原点 = **机头基准点**（02 表 6-2 的"建议：机头顶点"；
 *   最终由 01 定稿，改语义只改 `originPolicy` 字符串与 `bodyAnchors`，不动生成算法）。
 * - 参数：`length`（mm）、`sections: PartSection[]`（`station` 为 **0..1 归一化站位**，必须严格递增）；
 *   扩展键 `noseCap` / `tailCap` ∈ `flat|point`。
 * - 截面族：`circle` / `ellipse` / `roundedRect` / `rect` / `airfoil`（02 §6.2 第 3 条）。
 * - 截面点数强制相同（放样前提），由 `profileLoop` 保证；自交不检查（首版边界，02 §9.1 RK-9）。
 */

import type { Vec3 } from '../shared/math.js'
import { EPS_LENGTH_MM, clamp } from '../shared/math.js'
import type { GeometryIssue } from '../shared/issues.js'
import { issue } from '../shared/issues.js'
import type { ParamSchema } from '../shared/params.js'
import { readArray, readNumber, readString } from '../shared/params.js'
import type { PartBuildContext, PartBuildResult, PartDefinition } from '../parts/definition.js'
import { bodyAnchors, requiredAnchorsFor } from '../parts/mounts.js'
import type { BodySectionFamily, PartSection } from '../parts/types.js'
import { profileLoop, resampleLoop, type ProfileFamily } from '../shared/profiles.js'
import { MeshBuilder, loftRings, orientOutward } from '../shared/mesh.js'
import { revolveSegmentsForLod, segmentsForLod } from '../shared/lod.js'
import { anchor } from '../shared/anchors.js'
import { normalizeCustomLoop } from './custom-sections.js'

export const BODY_TEMPLATE_ID = 'fastlda.body'
export const BODY_GENERATOR_VERSION = '1.0.0'

const MIN_SECTIONS = 3
const MAX_SECTIONS = 8

const DEFAULT_SECTIONS: PartSection[] = [
  { station: 0, width: 120, height: 120, family: 'ellipse' },
  { station: 0.22, width: 220, height: 210, family: 'ellipse' },
  { station: 0.52, width: 200, height: 200, family: 'roundedRect', cornerRadius: 45 },
  { station: 0.8, width: 130, height: 150, family: 'roundedRect', cornerRadius: 30 },
  { station: 1, width: 70, height: 90, family: 'ellipse' }
]

export const bodySchema: ParamSchema = {
  length: {
    type: 'length',
    mode: 'regenerate',
    default: 700,
    min: 50,
    max: 6000,
    step: 10,
    unit: 'mm',
    label: '机身长度'
  },
  shape: {
    type: 'enum',
    mode: 'enum',
    default: 'ellipsoid',
    values: ['ellipsoid', 'sections', 'custom'],
    label: '机身外形'
  },
  width: {
    type: 'length',
    mode: 'regenerate',
    default: 120,
    min: 2,
    max: 2000,
    step: 1,
    unit: 'mm',
    label: '机身宽度'
  },
  height: {
    type: 'length',
    mode: 'regenerate',
    default: 120,
    min: 2,
    max: 2000,
    step: 1,
    unit: 'mm',
    label: '机身高度'
  },
  sections: {
    type: 'sections',
    mode: 'regenerate',
    default: DEFAULT_SECTIONS,
    minSections: MIN_SECTIONS,
    maxSections: MAX_SECTIONS,
    label: '机身截面',
    note: 'station 为 0..1 归一化站位且必须严格递增；width/height 为 mm'
  },
  noseCap: {
    type: 'enum',
    mode: 'enum',
    default: 'point',
    values: ['flat', 'point'],
    label: '机头封盖（扩展键）'
  },
  tailCap: {
    type: 'enum',
    mode: 'enum',
    default: 'point',
    values: ['flat', 'point'],
    label: '机尾封盖（扩展键）'
  }
}

const VALID_FAMILIES: readonly BodySectionFamily[] = ['circle', 'ellipse', 'roundedRect', 'rect', 'airfoil', 'custom']

export interface ParsedSections {
  sections: PartSection[]
  issues: GeometryIssue[]
}

/** 把用户传的 `sections` 解析成规整截面；任何不合法项都写成可定位的 issue，不静默丢弃。 */
export function parseSections(raw: readonly unknown[]): ParsedSections {
  const issues: GeometryIssue[] = []
  const sections: PartSection[] = []

  raw.forEach((item, index) => {
    const locator = `params/sections[${index}]`
    if (!item || typeof item !== 'object') {
      issues.push(issue('PARAM_TYPE_MISMATCH', 'error', locator, '截面必须是对象 {station,width,height,family}'))
      return
    }
    const record = item as Record<string, unknown>
    const station = typeof record['station'] === 'number' ? record['station'] : NaN
    let width = typeof record['width'] === 'number' ? record['width'] : NaN
    let height = typeof record['height'] === 'number' ? record['height'] : NaN
    const familyRaw = typeof record['family'] === 'string' ? record['family'] : 'ellipse'
    const family = (VALID_FAMILIES as readonly string[]).includes(familyRaw)
      ? (familyRaw as BodySectionFamily)
      : 'ellipse'
    if (family !== familyRaw) {
      issues.push(issue('PARAM_TYPE_MISMATCH', 'warning', `${locator}/family`, `未知截面族 \`${familyRaw}\`，按 ellipse 处理`))
    }
    let customLoop: PartSection['customLoop']
    if (family === 'custom') {
      try {
        const normalized = normalizeCustomLoop(Array.isArray(record['customLoop']) ? record['customLoop'] as never : [])
        customLoop = normalized.loop
        width = normalized.width
        height = normalized.height
        if (normalized.centered) issues.push(issue('SECTION_RECENTERED', 'info', `${locator}/customLoop`, '自定义截面已按包围盒中心对齐到机身轴'))
      } catch (error) {
        issues.push(issue('CUSTOM_LOOP_INVALID', 'error', `${locator}/customLoop`, error instanceof Error ? error.message : String(error)))
        return
      }
    }
    if (!Number.isFinite(station) || !Number.isFinite(width) || !Number.isFinite(height)) {
      issues.push(issue('PARAM_TYPE_MISMATCH', 'error', locator, 'station/width/height 必须是有限数值，该项已跳过'))
      return
    }
    if (width <= 0 || height <= 0) {
      issues.push(issue('SECTION_SIZE_NON_POSITIVE', 'error', locator, `截面宽高必须为正，收到 ${width}×${height}`))
      return
    }
    const cornerRadius = typeof record['cornerRadius'] === 'number' ? record['cornerRadius'] : undefined
    const section: PartSection = { station: clamp(station, 0, 1), width, height, family, ...(customLoop ? { customLoop } : {}) }
    if (cornerRadius !== undefined) section.cornerRadius = cornerRadius
    sections.push(section)
  })

  // 单调性必须按**用户给的原始顺序**判定：手改 JSON 打乱站位必须被检出。
  for (let i = 1; i < sections.length; i += 1) {
    const previous = sections[i - 1] as PartSection
    const current = sections[i] as PartSection
    if (!(current.station > previous.station)) {
      issues.push(
        issue(
          'SECTION_STATION_NOT_MONOTONIC',
          'error',
          `params/sections[${i}]`,
          `站位必须严格递增：station[${i - 1}]=${previous.station} 与 station[${i}]=${current.station} 冲突（已按数值重排后继续生成）`
        )
      )
    }
  }
  // 生成前按站位排序，保证"检出问题但仍能给出可测量的几何"。
  sections.sort((a, b) => a.station - b.station)
  if (sections.length < MIN_SECTIONS) {
    issues.push(
      issue(
        'SECTION_COUNT_OUT_OF_RANGE',
        'warning',
        'params/sections',
        `截面数 ${sections.length} 少于下限 ${MIN_SECTIONS}，放样可能过于粗糙`
      )
    )
  }
  if (sections.length > MAX_SECTIONS) {
    issues.push(
      issue(
        'SECTION_COUNT_OUT_OF_RANGE',
        'error',
        'params/sections',
        `截面数 ${sections.length} 超过上限 ${MAX_SECTIONS}，首版不放样这么多截面`
      )
    )
  }
  return { sections, issues }
}

function ringForSections(section: PartSection, xMm: number, segments: number): Vec3[] {
  if (section.family === 'custom') {
    const loop = resampleLoop(section.customLoop ?? [], segments)
    if (loop.length !== segments) throw new Error('E_CUSTOM_LOOP_RESAMPLE: 自定义截面重采样失败')
    return loop.map(point => [xMm, point[0], point[1]] as Vec3)
  }
  const family = section.family as ProfileFamily
  const raw = profileLoop(family, {
    segments,
    cornerRadiusRatio: cornerRadiusRatioFor(section),
    thicknessRatio: section.height / Math.max(section.width, EPS_LENGTH_MM),
    pointsPerSurface: Math.max(6, Math.round(segments / 2))
  })
  // 放样要求所有环点数相同；不同截面族的自然点数不同，必须先统一分辨率。
  const loop = resampleLoop(raw, segments)
  const halfWidth = section.width / 2
  // airfoil 族的 v 已按弦长归一化；其余族的 v 是 ±1，用半高缩放。
  const vScale = family === 'airfoil' ? section.width : section.height / 2
  return loop.map((point) => [xMm, point[0] * halfWidth, point[1] * vScale] as Vec3)
}

function cornerRadiusRatioFor(section: PartSection): number {
  if (section.cornerRadius === undefined) return 0.3
  const half = Math.min(section.width, section.height) / 2
  return clamp(section.cornerRadius / Math.max(half, EPS_LENGTH_MM), 0, 1)
}

/** 'point' 封盖 = 在首/末截面前后各加一段线性收缩到 5% 的锥形环（视觉上等价尖头）。 */
function coneRings(section: PartSection, xMm: number, segments: number, direction: -1 | 1): Vec3[][] {
  const depth = Math.max(Math.min(section.width, section.height) * 0.25, EPS_LENGTH_MM)
  const fractions = direction === -1 ? [0.05, 0.12, 0.32] : [0.32, 0.12, 0.05]
  const rings: Vec3[][] = []
  for (const fraction of fractions) {
    const scaled: PartSection = {
      station: section.station,
      width: Math.max(section.width * fraction, EPS_LENGTH_MM),
      height: Math.max(section.height * fraction, EPS_LENGTH_MM),
      family: section.family
    }
    if (section.cornerRadius !== undefined) scaled.cornerRadius = section.cornerRadius * fraction
    if (section.customLoop) scaled.customLoop = section.customLoop.map(point => [point[0] * fraction, point[1] * fraction] as [number, number])
    const x = xMm + direction * depth * (1 - fraction)
    rings.push(ringForSections(scaled, x, segments))
  }
  return rings
}

/** 真正的三轴椭球，局部长轴为 X，原点在几何中心。 */
export function buildEllipsoidBody(lengthMm: number, widthMm: number, heightMm: number, lod: 'preview' | 'final') {
  const around = revolveSegmentsForLod(lod, 48, 16)
  const rows = Math.max(8, segmentsForLod(lod, 24, 10))
  const half: Vec3 = [lengthMm / 2, widthMm / 2, heightMm / 2]
  const builder = new MeshBuilder()
  const nose = builder.addVertex(-half[0], 0, 0)
  const tail = builder.addVertex(half[0], 0, 0)
  let previous: number[] | null = null
  let last: number[] = []
  for (let row = 1; row < rows; row += 1) {
    const theta = -Math.PI / 2 + (Math.PI * row) / rows
    const x = half[0] * Math.sin(theta)
    const radial = Math.cos(theta)
    const ring: number[] = []
    for (let column = 0; column < around; column += 1) {
      const phi = (Math.PI * 2 * column) / around
      ring.push(builder.addVertex(x, half[1] * radial * Math.cos(phi), half[2] * radial * Math.sin(phi)))
    }
    if (previous === null) {
      for (let column = 0; column < around; column += 1) {
        builder.addTriangle(nose, ring[(column + 1) % around] ?? 0, ring[column] ?? 0)
      }
    } else {
      for (let column = 0; column < around; column += 1) {
        const next = (column + 1) % around
        builder.addQuad(previous[column] ?? 0, previous[next] ?? 0, ring[next] ?? 0, ring[column] ?? 0)
      }
    }
    previous = ring
    last = ring
  }
  for (let column = 0; column < around; column += 1) {
    builder.addTriangle(tail, last[column] ?? 0, last[(column + 1) % around] ?? 0)
  }
  return orientOutward(builder.build())
}

export function buildBody(ctx: PartBuildContext): PartBuildResult {
  const lengthMm = Math.max(readNumber(ctx.params, 'length', 700), EPS_LENGTH_MM)
  const shape = readString(ctx.params, 'shape', 'ellipsoid')
  if (shape !== 'sections' && shape !== 'custom') {
    const widthMm = Math.max(readNumber(ctx.params, 'width', 120), EPS_LENGTH_MM)
    const heightMm = Math.max(readNumber(ctx.params, 'height', 120), EPS_LENGTH_MM)
    return {
      bodies: [{ name: 'body', mesh: buildEllipsoidBody(lengthMm, widthMm, heightMm, ctx.lod), closed: true }],
      anchors: {
        nose: anchor([-lengthMm / 2, 0, 0], [-1, 0, 0], 'nose'),
        tail: anchor([lengthMm / 2, 0, 0], [1, 0, 0], 'tail'),
        deck: anchor([0, 0, heightMm / 2], [0, 0, 1], 'deck_normal')
      },
      axis: null,
      tipPathRadiusMm: null,
      innerRadiusMm: null,
      derived: { shape: 'ellipsoid', lengthMm, widthMm, heightMm }
    }
  }
  const noseCap = readString(ctx.params, 'noseCap', 'point') === 'flat' ? 'flat' : 'point'
  const tailCap = readString(ctx.params, 'tailCap', 'point') === 'flat' ? 'flat' : 'point'
  const rawSections = readArray(ctx.params, 'sections')
  const parsed = rawSections.length > 0 ? parseSections(rawSections) : parseSections(DEFAULT_SECTIONS)
  const issues: GeometryIssue[] = [...parsed.issues]
  const sections = parsed.sections.length >= 2 ? parsed.sections : DEFAULT_SECTIONS.slice(0, 2)
  const segments = segmentsForLod(ctx.lod, 48, 16)

  const rings: Vec3[][] = []
  const first = sections[0] as PartSection
  const last = sections[sections.length - 1] as PartSection
  if (noseCap === 'point') {
    for (const ring of coneRings(first, first.station * lengthMm, segments, -1)) rings.push(ring)
  }
  for (const section of sections) {
    rings.push(ringForSections(section, section.station * lengthMm, segments))
  }
  if (tailCap === 'point') {
    for (const ring of coneRings(last, last.station * lengthMm, segments, 1)) rings.push(ring)
  }

  const mesh = loftRings(rings, { capStart: true, capEnd: true })
  const maxHeight = sections.reduce((acc, section) => Math.max(acc, section.height), 0)
  const deckX = clamp(lengthMm * 0.4, 0, lengthMm)
  const deckZ = maxHeight / 2

  return {
    bodies: [{ name: 'body', mesh, closed: true }],
    anchors: bodyAnchors(lengthMm, deckX, deckZ),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: { lengthMm, sectionCount: sections.length, noseCap, tailCap },
    issues,
    notes: [
      '机身原点按"机头基准点"暂定（02 表 6-2 建议值），01 定稿后可能调整',
      '自定义截面使用分段线性放样；customLoop 会检查自交并统一为 CCW，不代表自由曲面 CAD 特征'
    ]
  }
}

export const bodyDefinition: PartDefinition = {
  templateId: BODY_TEMPLATE_ID,
  displayName: '机身（椭球 / 截面放样）',
  category: 'body',
  types: ['body'],
  generatorVersion: BODY_GENERATOR_VERSION,
  originPolicy: 'bbox_center',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'solid',
  schema: bodySchema,
  requiredAnchors: requiredAnchorsFor(BODY_TEMPLATE_ID),
  build: buildBody
}
