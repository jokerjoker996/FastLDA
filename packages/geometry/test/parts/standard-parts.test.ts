/**
 * 标准件用例：桨毂 / 包络块 / 环形网架 / 座舱罩。
 *
 * 重点是**闭合性契约**（02 §5.4 的"各模板闭合性声明"）：闭合实体必须 `watertight=true`，
 * 片体必须 `watertight=false` 且 `volumeQuality='unavailable'`——05 的 CHK-OVL-01 依赖这个区别，
 * 把片体当实体去算体积比会给出"看起来精确"的错误结论。
 */

import { describe, expect, it } from 'vitest'
import {
  CANOPY_TEMPLATE_ID,
  ENVELOPE_TEMPLATE_ID,
  FRAME_RING_TEMPLATE_ID,
  HUB_TEMPLATE_ID,
  generatePart,
  measurePart
} from '../../src/index.js'
import { isClosedManifold } from '../../src/shared/mesh.js'

describe('桨毂', () => {
  it('闭合复合体：body = 1 桨毂 + clampCount 桨夹，体积为上界', () => {
    const part = generatePart(HUB_TEMPLATE_ID, { hubDiameter: 60, hubHeight: 40, clampCount: 2 })
    expect(part.metrics.watertight).toBe(true)
    expect(part.metrics.composite).toBe(true)
    expect(part.metrics.bodyCount).toBe(3)
    expect(part.metrics.volumeQuality).toBe('sum-of-bodies')
    expect((part.metrics.volumeMm3 ?? 0)).toBeGreaterThan(0)
  })

  it('桨夹数量改变 body 数；锚点在底面中心、轴指向 +Z', () => {
    const one = generatePart(HUB_TEMPLATE_ID, { clampCount: 1 })
    const four = generatePart(HUB_TEMPLATE_ID, { clampCount: 4 })
    expect(one.metrics.bodyCount).toBe(2)
    expect(four.metrics.bodyCount).toBe(5)
    expect(four.anchors['mount']?.position).toEqual([0, 0, 0])
    expect(four.anchors['shaft']?.direction).toEqual([0, 0, 1])
  })
})

describe('包络块', () => {
  it('闭合实体，包围盒三向等于 size 参数', () => {
    const part = generatePart(ENVELOPE_TEMPLATE_ID, { size: [120, 80, 40], cornerRadius: 6 })
    expect(part.metrics.watertight).toBe(true)
    expect(part.metrics.volumeQuality).toBe('exact')
    expect((part.bboxAabbMm[3] ?? 0) - (part.bboxAabbMm[0] ?? 0)).toBeCloseTo(120, 6)
    expect((part.bboxAabbMm[4] ?? 0) - (part.bboxAabbMm[1] ?? 0)).toBeCloseTo(80, 6)
    expect((part.bboxAabbMm[5] ?? 0) - (part.bboxAabbMm[2] ?? 0)).toBeCloseTo(40, 6)
  })

  it('圆角半径过大时被夹紧（不让四段圆弧退化出零面积三角形）', () => {
    const part = generatePart(ENVELOPE_TEMPLATE_ID, { size: [120, 80, 40], cornerRadius: 200 })
    expect(part.metrics.watertight).toBe(true)
    expect(part.metrics.degenerateTriangleCount).toBe(0)
  })

  it('锚点在包围盒底面中心，法向朝下（贴附面外法向）', () => {
    const part = generatePart(ENVELOPE_TEMPLATE_ID, { size: [100, 60, 30] })
    expect(part.anchors['mount']?.position).toEqual([0, 0, -15])
    expect(part.anchors['mount']?.direction).toEqual([0, 0, -1])
  })
})

describe('环形 / 网架', () => {
  it('单层是一整圈闭环，闭合且亏格为 1（实心环）', () => {
    const part = generatePart(FRAME_RING_TEMPLATE_ID, { ringRadius: 200, tubeRadius: 8, layerCount: 1 })
    expect(isClosedManifold({ positions: part.mesh.positions, indices: part.mesh.indices })).toBe(true)
    expect(part.metrics.bodyCount).toBe(1)
    expect(part.metrics.watertight).toBe(true)
  })

  it('多层时增加环体 + 立柱，body 数 = 层数 + 节点数', () => {
    const part = generatePart(FRAME_RING_TEMPLATE_ID, { layerCount: 2, nodes: 6 })
    expect(part.metrics.bodyCount).toBe(2 + 6)
    expect(part.metrics.composite).toBe(true)
    expect(part.derived['outerRadiusMm'] as number).toBeCloseTo(208, 6)
  })

  it('超出最大层数会被夹紧而不是无限制生成', () => {
    const part = generatePart(FRAME_RING_TEMPLATE_ID, { layerCount: 99 })
    expect(part.derived['layerCount']).toBe(4)
  })
})

describe('座舱罩（片体）', () => {
  it('watertight=false 且 volumeQuality=unavailable，不参与体积比', () => {
    const part = generatePart(CANOPY_TEMPLATE_ID)
    expect(part.metrics.watertight).toBe(false)
    expect(part.metrics.volumeQuality).toBe('unavailable')
    expect(part.metrics.volumeMm3).toBeNull()
    expect((part.notes ?? []).some((note) => note.includes('片体'))).toBe(true)
  })

  it('片体不触发"声明闭合但实测不闭合"的误报', () => {
    const part = generatePart(CANOPY_TEMPLATE_ID)
    const errors = part.issues.filter((i) => i.severity === 'error')
    expect(errors).toEqual([])
  })

  it('包围盒三向与 length/width/height 参数相符', () => {
    const part = generatePart(CANOPY_TEMPLATE_ID, { length: 260, width: 160, height: 90 })
    expect((part.bboxAabbMm[3] ?? 0) - (part.bboxAabbMm[0] ?? 0)).toBeCloseTo(260, 6)
    expect((part.bboxAabbMm[4] ?? 0) - (part.bboxAabbMm[1] ?? 0)).toBeCloseTo(160, 6)
    expect((part.bboxAabbMm[5] ?? 0) - (part.bboxAabbMm[2] ?? 0)).toBeCloseTo(90, 6)
  })
})

describe('measurePart 透传真实拓扑诊断（05 的 CHK-MESH-01 依赖）', () => {
  it('片体的 boundaryEdgeCount 是实测值而不是占位 0', () => {
    const sheet = measurePart('fastlda.canopy')
    expect(sheet.watertight).toBe(false)
    expect(sheet.boundaryEdgeCount).toBeGreaterThan(0)
  })

  it('闭合实体的 boundaryEdgeCount=0、watertight=true、亏格可算', () => {
    const solid = measurePart('fastlda.rot.disk')
    expect(solid.watertight).toBe(true)
    expect(solid.boundaryEdgeCount).toBe(0)
    expect(solid.inconsistentWindingCount).toBe(0)
    // 实心桨盘是球拓扑 → 亏格 0
    expect(solid.genus).toBe(0)
  })

  it('涵道（实心环）亏格为 1', () => {
    const duct = measurePart('fastlda.duct')
    expect(duct.watertight).toBe(true)
    expect(duct.genus).toBe(1)
  })
})

describe('LOD 只影响三角量，不改变几何真值', () => {
  it('preview 与 final 的 tipPathRadius / 锚点 / 包围盒一致，三角数不同', () => {
    const preview = generatePart({ templateId: 'fastlda.rot.prop', params: { diameter: 800 }, lod: 'preview' })
    const final = generatePart({ templateId: 'fastlda.rot.prop', params: { diameter: 800 }, lod: 'final' })
    expect(preview.tipPathRadius).toBe(final.tipPathRadius)
    expect(preview.anchors).toEqual(final.anchors)
    expect(preview.bboxAabbMm[3]).toBeCloseTo(final.bboxAabbMm[3] ?? 0, 6)
    expect(preview.metrics.triCount).toBeLessThan(final.metrics.triCount)
  })
})
