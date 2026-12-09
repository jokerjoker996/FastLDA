import { describe, expect, it } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import { measurePart } from '@fastlda/geometry'
import {
  getModelingContext,
  measureGeometry,
  type Component,
  type FastLDADocument,
} from '../src/index'

function component(input: Pick<Component, 'id' | 'type'> & Partial<Component>): Component {
  return {
    name: input.id,
    parentId: null,
    order: 0,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: {},
    paramSources: {},
    ...input,
  }
}

function emptyDocument(): FastLDADocument {
  return createEmptyDocument({ documentId: 'doc_readonly', name: '只读投影测试', createdAtMs: 0, appVersion: 'test' })
}

function deepDocument(): FastLDADocument {
  const document = emptyDocument()
  document.revision = 9
  const root = component({ id: 'asm_root', type: 'asm', frame: { position: [100, 0, 0], rotationDeg: [0, 0, 90] } })
  const group = component({ id: 'asm_group', type: 'asm', parentId: root.id, frame: { position: [10, 0, 0], rotationDeg: [0, 0, 0] } })
  const rotor = component({
    id: 'rot_a', type: 'rot', parentId: group.id,
    frame: { position: [0, 20, 0], rotationDeg: [0, 0, 0] },
    params: { diameter: 120, spinAxis: [0, 0, 1] },
    paramSources: { diameter: { kind: 'link', linkId: 'lnk_diameter' } },
    geometry: { templateId: 'fastlda.rot.disk', generatorVersion: '1.0.0' },
  })
  const rotorB = component({
    id: 'rot_b', type: 'rot', parentId: group.id, order: 1,
    frame: { position: [0, -20, 0], rotationDeg: [0, 0, 0] },
    params: { diameter: 120, spinAxis: [0, 0, 1] },
    paramSources: { diameter: { kind: 'rule', relationId: 'rel_coax' } },
    geometry: { templateId: 'fastlda.rot.disk', generatorVersion: '1.0.0' },
  })
  document.components = { [root.id]: root, [group.id]: group, [rotor.id]: rotor, [rotorB.id]: rotorB }
  document.rootOrder = [root.id]
  document.globals = { rotorDiameter: 120, unrelated: '不发送' }
  document.links = {
    lnk_diameter: {
      id: 'lnk_diameter', from: { scope: 'global', key: 'rotorDiameter' },
      to: { componentId: rotor.id, param: 'diameter' }, expr: 'rotorDiameter', enabled: true,
    },
  }
  document.relations = {
    rel_coax: {
      id: 'rel_coax', kind: 'coaxial', memberIds: [rotor.id, rotorB.id],
      rule: { spacingMm: 40, stackAxis: 'z' }, linkPolicy: 'instance',
    },
  }
  return document
}

describe('design.get_modeling_context 只读投影 · AAA', () => {
  it('AAA: 深层子树返回真实参数、来源引用、链接、关系、模板和权威校验', () => {
    // Arrange
    const document = deepDocument()
    // Act
    const result = getModelingContext(document, { scope: 'targets', targetIds: ['asm_root'], depth: 4 })
    const rotor = result.parts.find(part => part.id === 'rot_a')
    // Assert
    expect(result.revision).toBe(9)
    expect(result.parts.map(part => part.id)).toEqual(['asm_root', 'asm_group', 'rot_a', 'rot_b'])
    expect(rotor?.params?.diameter).toBe(120)
    expect(rotor?.paramSources?.diameter).toEqual({ kind: 'link', linkId: 'lnk_diameter' })
    expect(rotor?.worldFrame?.position[0]).toBeCloseTo(80, 8)
    expect(rotor?.worldFrame?.position[1]).toBeCloseTo(10, 8)
    expect(result.links[0]?.id).toBe('lnk_diameter')
    expect(result.globals).toEqual({ rotorDiameter: 120 })
    expect(result.relations[0]?.id).toBe('rel_coax')
    expect(result.availableRules.map(rule => rule.kind)).toEqual(['mirror', 'array', 'coaxial', 'tilt'])
    expect(result.templates[0]).toMatchObject({ templateId: 'fastlda.rot.disk', registration: 'registered', versionStatus: 'match' })
    expect(result.templates[0]?.parameters?.length).toBeGreaterThan(0)
    expect(result.validation).toMatchObject({ source: '@fastlda/core.validateDocument', ok: true, error: null })
    expect(result.truncated).toBe(false)
  })

  it('AAA: 空目标、未知 ID、深度与数量裁剪都显式返回', () => {
    // Arrange
    const document = deepDocument()
    // Act
    const empty = getModelingContext(document, { targetIds: [] })
    const unknown = getModelingContext(document, { targetIds: ['rot_missing'] })
    const limited = getModelingContext(document, { targetIds: ['asm_root'], depth: 1, limit: 2 })
    // Assert
    expect(empty.parts).toEqual([])
    expect(empty.unknown).toEqual([])
    expect(unknown.parts).toEqual([])
    expect(unknown.unknown).toContainEqual({ kind: 'target', id: 'rot_missing', reason: 'UNKNOWN_COMPONENT' })
    expect(limited.parts.map(part => part.id)).toEqual(['asm_root', 'asm_group'])
    expect(limited.truncated).toBe(true)
    expect(limited.truncatedFields).toContain('parts')
  })

  it('AAA: 仅请求翼型摘要时仍解析引用，不发送点列', () => {
    // Arrange
    const document = emptyDocument()
    const wing = component({
      id: 'wing_1', type: 'wing', params: { wingMode: 'template', airfoilId: 'af_test' },
      geometry: { templateId: 'fastlda.wing.template', generatorVersion: '1.0.0' },
    })
    document.components = { [wing.id]: wing }
    document.rootOrder = [wing.id]
    document.airfoils = {
      af_test: {
        id: 'af_test', name: '测试翼型', source: 'naca4', contentHash: 'sha256:test',
        license: { name: 'CC0-1.0' },
        upperPts: [[0, 0], [0.5, 0.1], [1, 0]], lowerPts: [[0, 0], [0.5, -0.05], [1, 0]],
      },
    }
    // Act
    const result = getModelingContext(document, { targetIds: [wing.id], include: ['airfoils'] })
    // Assert
    expect(result.airfoils).toHaveLength(1)
    expect(result.airfoils[0]).toMatchObject({ id: 'af_test', status: 'available', upperPointCount: 3, lowerPointCount: 3 })
    expect(result.airfoils[0]?.metrics?.thicknessRatio).toBeGreaterThan(0)
    expect(result.airfoils[0]).not.toHaveProperty('upperPts')
    expect(result.parts[0]?.params).toBeUndefined()
  })
})

describe('geometry.measure 只读测量 · AAA', () => {
  it('AAA: 局部/世界 AABB、闭合性、体积与密度换算质量来自真实几何和父链', () => {
    // Arrange
    const document = deepDocument()
    const rotor = document.components.rot_a!
    const direct = measurePart({ templateId: 'fastlda.rot.disk', params: rotor.params })
    // Act
    const result = measureGeometry(document, { targetIds: [rotor.id], densityKgPerM3: 1200 })
    const measured = result.measurements[0]!
    // Assert
    expect(measured.status).toBe('ok')
    expect(measured.versionStatus).toBe('match')
    expect(measured.localBBox?.min).toEqual(direct.bboxAabbMm.slice(0, 3))
    expect(measured.localBBox?.max).toEqual(direct.bboxAabbMm.slice(3, 6))
    expect(measured.worldBBox?.min[0]).toBeCloseTo(80 + direct.bboxAabbMm[0], 7)
    expect(measured.worldBBox?.max[0]).toBeCloseTo(80 + direct.bboxAabbMm[3], 7)
    expect(measured.worldBBox?.min[1]).toBeCloseTo(10 + direct.bboxAabbMm[1], 7)
    expect(measured.worldBBox?.max[1]).toBeCloseTo(10 + direct.bboxAabbMm[4], 7)
    expect(measured.watertight).toBe(direct.watertight)
    expect(measured.bodyCount).toBe(direct.bodyCount)
    expect(measured.boundaryEdgeCount).toBe(direct.boundaryEdgeCount)
    expect(measured.volumeMm3).toBeCloseTo(direct.volumeMm3!, 7)
    expect(measured.massKg).toBeCloseTo(direct.volumeMm3! * 1200 / 1e9, 10)
    expect(measured.massStatus).toBe('computed')
    expect(measured.massSource).toBe('volume-density')
  })

  it('AAA: 父链等比缩放影响世界盒、体积和质量，局部盒保持不变', () => {
    // Arrange
    const document = deepDocument()
    document.components.asm_group!.frame.scale = [2, 2, 2]
    const direct = measurePart({ templateId: 'fastlda.rot.disk', params: document.components.rot_a!.params })
    // Act
    const result = measureGeometry(document, { targetIds: ['rot_a'], densityKgPerM3: 1000 })
    const measured = result.measurements[0]!
    // Assert
    expect(measured.worldFrame?.scale).toEqual([2, 2, 2])
    expect(measured.worldFrame?.position[0]).toBeCloseTo(60, 8)
    expect(measured.worldFrame?.position[1]).toBeCloseTo(10, 8)
    expect(measured.localBBox?.min).toEqual(direct.bboxAabbMm.slice(0, 3))
    expect(measured.volumeMm3).toBeCloseTo(direct.volumeMm3! * 8, 7)
    expect(measured.massKg).toBeCloseTo(direct.volumeMm3! * 8 * 1000 / 1e9, 10)
  })

  it('AAA: 片体不伪造体积或质量，边界边来自测量门面', () => {
    // Arrange
    const document = emptyDocument()
    const sheet = component({
      id: 'misc_sheet', type: 'misc', params: {},
      geometry: { templateId: 'fastlda.canopy', generatorVersion: '1.0.0' },
    })
    document.components = { [sheet.id]: sheet }
    document.rootOrder = [sheet.id]
    // Act
    const result = measureGeometry(document, { targetIds: [sheet.id], densityKgPerM3: 1200 })
    const measured = result.measurements[0]!
    // Assert
    expect(measured.watertight).toBe(false)
    expect(measured.bodyCount).toBeGreaterThan(0)
    expect(measured.boundaryEdgeCount).toBeGreaterThan(0)
    expect(measured.volumeMm3).toBeNull()
    expect(measured.massKg).toBeNull()
    expect(measured.massG).toBeNull()
    expect(measured.massStatus).toBe('unknown')
    expect(result.skipped).toContainEqual({ kind: 'mass', id: sheet.id, reason: 'VOLUME_UNAVAILABLE' })
  })

  it('AAA: 持久开放网格报告真实非流形与退化计数', () => {
    // Arrange
    const document = emptyDocument()
    const degenerate = component({
      id: 'misc_degenerate', type: 'misc',
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 0, 0], indices: [0, 1, 2] },
    })
    const nonManifold = component({
      id: 'misc_nonmanifold', type: 'misc', order: 1,
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0], indices: [0, 1, 2, 0, 1, 3, 0, 1, 2] },
    })
    document.components = { [degenerate.id]: degenerate, [nonManifold.id]: nonManifold }
    document.rootOrder = [degenerate.id, nonManifold.id]
    // Act
    const result = measureGeometry(document, { scope: 'all', metrics: ['topology', 'volume'] })
    // Assert
    expect(result.measurements[0]).toMatchObject({ watertight: false, bodyCount: 1, degenerateTriangleCount: 1, volumeMm3: null })
    expect(result.measurements[1]?.nonManifoldEdgeCount).toBeGreaterThan(0)
    expect(result.measurements[1]?.watertight).toBe(false)
  })

  it('AAA: 未知 ID、空目标、缺密度和断父链均不猜值', () => {
    // Arrange
    const document = deepDocument()
    document.components.rot_a!.parentId = 'asm_missing'
    // Act
    const empty = measureGeometry(document, { targetIds: [] })
    const unknown = measureGeometry(document, { targetIds: ['rot_missing'] })
    const broken = measureGeometry(document, { targetIds: ['rot_a'], densityKgPerM3: 1000 })
    const measured = broken.measurements[0]!
    // Assert
    expect(empty.measurements).toEqual([])
    expect(unknown.unknown).toContainEqual({ kind: 'target', id: 'rot_missing', reason: 'UNKNOWN_COMPONENT' })
    expect(measured.localBBox).not.toBeNull()
    expect(measured.worldBBox).toBeNull()
    expect(measured.worldFrame).toBeNull()
    expect(measured.localVolumeMm3).not.toBeNull()
    expect(measured.volumeMm3).toBeNull()
    expect(measured.massKg).toBeNull()
    expect(broken.skipped).toContainEqual({ kind: 'bbox-world', id: 'rot_a', reason: 'PARENT_CHAIN_INVALID' })
    expect(broken.skipped).toContainEqual({ kind: 'volume', id: 'rot_a', reason: 'WORLD_SCALE_UNKNOWN' })
  })
})
