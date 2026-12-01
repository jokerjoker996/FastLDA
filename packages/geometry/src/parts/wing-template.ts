/** 翼面模板适配：参数 schema 与现有唯一翼面放样器接到公共模板注册表。 */

import type { ParamSchema } from '../shared/params'
import { issue } from '../shared/issues'
import type { PartBuildResult, PartDefinition } from './definition'
import { buildWingSurface } from '../wing/geometry'
import { validateWingParams } from '../wing/validate'
import { WING_GEOMETRY_DISCLAIMER } from '../wing/metrics'
import type { WingParams } from '../wing/types'

const wingTemplateSchema: ParamSchema = {
  wingMode: { type: 'enum', mode: 'enum', default: 'template', values: ['template'], label: '翼面参数模式' },
  span: { type: 'length', mode: 'regenerate', default: 1000, min: 1, max: 20_000, step: 1, unit: 'mm', label: '单侧展长' },
  rootChord: { type: 'length', mode: 'regenerate', default: 300, min: 1, max: 10_000, step: 1, unit: 'mm', label: '根弦长' },
  tipChord: { type: 'length', mode: 'regenerate', default: 180, min: 1, max: 10_000, step: 1, unit: 'mm', label: '梢弦长' },
  taper: { type: 'number', mode: 'regenerate', default: 0.6, min: 0.05, max: 1, step: 0.05, unit: 'ratio', label: '梯形比', note: 'tipChord 存在时优先使用 tipChord' },
  sweepDeg: { type: 'number', mode: 'regenerate', default: 10, min: -75, max: 75, step: 1, unit: 'deg', label: '后掠角' },
  dihedralDeg: { type: 'number', mode: 'regenerate', default: 0, min: -80, max: 80, step: 1, unit: 'deg', label: '上反角' },
  twistDeg: { type: 'number', mode: 'regenerate', default: 0, min: -45, max: 45, step: 0.5, unit: 'deg', label: '线性扭转' },
  incidenceDeg: { type: 'number', mode: 'regenerate', default: 0, min: -45, max: 45, step: 0.5, unit: 'deg', label: '安装角' },
  airfoilId: { type: 'string', mode: 'regenerate', default: '', label: '默认翼型 ID', note: '空值使用 NACA 0012；非空值必须引用当前翼型库' },
  sweepLocation: { type: 'number', mode: 'regenerate', default: 0.25, min: 0, max: 1, step: 0.05, unit: 'ratio', label: '后掠参考弦向位置' },
  symmetric: { type: 'bool', mode: 'regenerate', default: false, label: '对称翼面语义标记' },
}

const wingSectionsSchema: ParamSchema = {
  wingMode: { type: 'enum', mode: 'enum', default: 'sections', values: ['sections'], label: '翼面参数模式' },
  sections: { type: 'sections', mode: 'regenerate', default: [], minSections: 2, maxSections: 12, label: '翼面截面', note: 'stationSpan 严格递增；每项包含 sid/chord/leOffset/twistDeg' },
  incidenceDeg: { type: 'number', mode: 'regenerate', default: 0, min: -45, max: 45, step: 0.5, unit: 'deg', label: '安装角' },
  airfoilId: { type: 'string', mode: 'regenerate', default: '', label: '默认翼型 ID' },
  symmetric: { type: 'bool', mode: 'regenerate', default: false, label: '对称翼面语义标记' },
}

function buildWing(ctx: Parameters<PartDefinition['build']>[0]): PartBuildResult {
  const params = ctx.params as unknown as WingParams
  const issues = validateWingParams(params).map(item =>
    issue(item.code, item.severity, `params.${item.param ?? item.sid ?? 'wing'}`, item.message))
  const surface = buildWingSurface({ params, ...(ctx.airfoils ? { airfoils: ctx.airfoils } : {}) })
  for (const warning of surface.warnings) issues.push(issue('W_WING_GEOMETRY', 'warning', 'mesh', warning))
  return {
    bodies: [{ name: 'wing', mesh: { positions: surface.positions, indices: surface.indices }, closed: true }],
    anchors: {}, axis: null, tipPathRadiusMm: null, innerRadiusMm: null,
    derived: { sectionCount: surface.sectionCount, chordwisePointCount: surface.chordwisePointCount },
    issues, notes: [WING_GEOMETRY_DISCLAIMER],
  }
}

function definition(templateId: string, displayName: string, schema: ParamSchema): PartDefinition {
  return {
    templateId, displayName, category: 'wing', types: ['wing'], generatorVersion: '1.0.0',
    originPolicy: 'wing_root_leading_edge', spinAxisRequired: false, spinAxis: null,
    closure: 'solid', schema, requiredAnchors: [], build: buildWing,
  }
}

/** 两个模板把互斥参数从 schema 层分开，避免“默认值补齐”意外混入另一种模式。 */
export const wingTemplateDefinition = definition('fastlda.wing.template', '模板翼面（梯形与扭转）', wingTemplateSchema)
export const wingSectionsDefinition = definition('fastlda.wing.sections', '截面翼面（多截面放样）', wingSectionsSchema)
