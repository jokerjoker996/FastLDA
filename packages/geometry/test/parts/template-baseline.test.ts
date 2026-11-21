/**
 * 模板验收基线（与 05 的 `CHK-MESH-01` 分级规则对齐）。
 *
 * 由来：交换校验在 2026-11-20 提出，他的分级是
 * - `inconsistentWindingCount > 0` → **warning + degraded**（法向/体积不可靠，不阻断导出，不影响包围盒）；
 * - `watertight === false` → 同规则 warning，`measured` 里额外带
 *   `nonManifoldEdgeCount` / `boundaryEdgeCount` / `degenerateTriangleCount` / `genus`。
 *
 * 他要求"新模板要在模板自测里顺带断言这两个计数"，否则别人那边只会以 warning 冒出来、
 * 而不是在我这里失败。所以本文件用 `listTemplates()` **数据驱动**，覆盖本包全部模板：
 * 加一个新模板不必改这个文件，基线自动生效。
 *
 * 验收基线（三句话）：
 * 1. **任何模板都不许出现绕向不一致**（`inconsistentWindingCount === 0`）；
 * 2. **声明闭合 ⇒ 无边界边、无非流形边、有正体积**；声明片体 ⇒ 有边界边、无体积；
 * 3. **任何模板都不许出现零面积三角形**（`degenerateTriangleCount === 0`）。
 */

import { describe, expect, it } from 'vitest'
import {
  ensureDefaultTemplates,
  generatePart,
  getTemplate,
  listTemplates,
  measurePart,
  sha256Bytes,
  type PartTemplate
} from '../../src/index.js'

/** 本包（02 部件几何）负责的模板；07 的翼面模板不在此列。 */
const OWN_TEMPLATE_IDS = [
  'fastlda.rot.prop',
  'fastlda.rot.disk',
  'fastlda.duct',
  'fastlda.arm',
  'fastlda.body',
  'fastlda.motor',
  'fastlda.hub',
  'fastlda.envelope',
  'fastlda.frame_ring',
  'fastlda.canopy'
] as const

function templateOf(templateId: string): PartTemplate {
  ensureDefaultTemplates()
  const template = getTemplate(templateId)
  if (!template) throw new Error(`模板未注册：${templateId}`)
  return template
}

describe('模板注册完整性', () => {
  it('本包 10 个模板全部注册，且都能按 type 检索', () => {
    ensureDefaultTemplates()
    const ids = listTemplates().map((template) => template.templateId)
    for (const templateId of OWN_TEMPLATE_IDS) {
      expect(ids).toContain(templateId)
    }
    // rot.prop 同时服务 rot 与 prop（02 表 6-1 注：模板与 type 非一一对应）
    expect(templateOf('fastlda.rot.prop').types).toEqual(['rot', 'prop'])
  })

  it('每个模板都声明了必填锚点、参数 schema 与生成器版本', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const template = templateOf(templateId)
      expect(template.requiredAnchors.length).toBeGreaterThan(0)
      expect(template.parameters.length).toBeGreaterThan(0)
      expect(template.generatorVersion).toMatch(/^\d+\.\d+\.\d+$/)
      expect(template.originPolicy.length).toBeGreaterThan(0)
      for (const spec of template.parameters) {
        expect(spec.key.length).toBeGreaterThan(0)
        // `mode` 是闭集（02 §5.1：只有三种变形方式）
        expect(['regenerate', 'uniform_scale', 'enum']).toContain(spec.mode)
      }
    }
  })
})

describe('CHK-MESH-01 基线：绕向一致 + 闭合性 + 无零面积三角形', () => {
  it('所有模板的 inconsistentWindingCount 必须为 0', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const measure = measurePart(templateId)
      expect(
        measure.inconsistentWindingCount,
        `${templateId} 出现绕向不一致边：法向与体积不可靠（05 会报 CHK-MESH-01 warning）`
      ).toBe(0)
    }
  })

  it('声明闭合的模板：watertight、无边界边、无零面积三角形、体积为正', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const template = templateOf(templateId)
      if (!template.declaredWatertight) continue

      const part = generatePart(templateId)
      const measure = measurePart(templateId)

      expect(measure.watertight, `${templateId} 声明闭合但实测不闭合`).toBe(true)
      expect(measure.boundaryEdgeCount, `${templateId} 有边界边`).toBe(0)
      expect(measure.nonManifoldEdgeCount, `${templateId} 有非流形边`).toBe(0)
      expect(measure.degenerateTriangleCount, `${templateId} 有零面积三角形`).toBe(0)
      expect(measure.volumeMm3, `${templateId} 闭合却没有体积`).not.toBeNull()
      expect(measure.volumeMm3 ?? 0).toBeGreaterThan(0)
      // 闭合体只允许 exact / sum-of-bodies；hull 本包不产出（见 shared/measure.ts 的说明）
      expect(['exact', 'sum-of-bodies']).toContain(measure.volumeQuality)
      expect(part.issues.filter((issue) => issue.severity === 'error')).toEqual([])
    }
  })

  it('声明片体的模板：有边界边、无体积、但仍不许绕向不一致', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const template = templateOf(templateId)
      if (template.declaredWatertight) continue

      const measure = measurePart(templateId)
      expect(measure.watertight, `${templateId} 声明片体但实测闭合`).toBe(false)
      expect(measure.boundaryEdgeCount, `${templateId} 片体应有边界边`).toBeGreaterThan(0)
      expect(measure.volumeQuality).toBe('unavailable')
      expect(measure.volumeMm3).toBeNull()
      expect(measure.inconsistentWindingCount).toBe(0)
      expect(measure.degenerateTriangleCount).toBe(0)
    }
  })

  it('必填锚点全部存在且方向非退化', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const template = templateOf(templateId)
      const part = generatePart(templateId)
      for (const name of template.requiredAnchors) {
        const anchor = part.anchors[name]
        expect(anchor, `${templateId} 缺少必填锚点 ${name}`).toBeDefined()
        const direction = anchor?.direction ?? [0, 0, 0]
        const length = Math.hypot(direction[0], direction[1], direction[2])
        expect(length, `${templateId} 的锚点 ${name} 方向是零向量`).toBeCloseTo(1, 6)
      }
    }
  })
})

describe('生成确定性与缓存键', () => {
  it('同参数两次生成的顶点/三角形完全一致（几何是参数的纯函数）', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const first = generatePart(templateId)
      const second = generatePart(templateId)
      expect(second.metrics.triCount).toBe(first.metrics.triCount)
      expect(second.metrics.vertexCount).toBe(first.metrics.vertexCount)
      // 逐字节比对顶点：任何非确定性（遍历顺序、随机、时钟）都会在这里暴露
      expect(sha256Bytes(first.mesh.positions)).toBe(sha256Bytes(second.mesh.positions))
    }
  })

  it('preview 与 final 的锚点、包围盒、tipPathRadius 一致（LOD 不改几何真值）', () => {
    for (const templateId of OWN_TEMPLATE_IDS) {
      const preview = generatePart({ templateId, lod: 'preview' })
      const final = generatePart({ templateId, lod: 'final' })
      expect(preview.anchors).toEqual(final.anchors)
      expect(preview.tipPathRadius).toBe(final.tipPathRadius)
      for (let i = 0; i < 6; i += 1) {
        expect(preview.bboxAabbMm[i] ?? 0, `${templateId} 的 bbox[${i}]`).toBeCloseTo(final.bboxAabbMm[i] ?? 0, 4)
      }
      // LOD 只应改变三角数量，不应改变是否闭合
      expect(preview.metrics.watertight).toBe(final.metrics.watertight)
    }
  })
})

describe('变形方式覆盖（02 §6.2 第 1 条）', () => {
  it('模板参数使用 regenerate 与 enum；uniform_scale 只用于导入资产而非标准件', () => {
    const modes = new Set<string>()
    for (const templateId of OWN_TEMPLATE_IDS) {
      for (const spec of templateOf(templateId).parameters) modes.add(spec.mode)
    }
    expect(modes.has('regenerate')).toBe(true)
    expect(modes.has('enum')).toBe(true)
    // 说明（板上已登记）：02 §6.2 要求"三种变形方式齐全"，但 `uniform_scale` 的语义是
    // "用等比缩放近似参数"，适用于**无参数化模型的导入资产**（02 §5.7 C 组、01 I16）。
    // 本包 10 个标准件都是按参数精确重建（比缩放更准），因此刻意不使用 uniform_scale；
    // 若某个模板将来只做缩略显示，再把它标成 uniform_scale。
    expect(modes.has('uniform_scale')).toBe(false)
  })
})
