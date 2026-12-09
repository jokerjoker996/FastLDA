import { describe, expect, it } from 'vitest'
import { COMMAND_SCHEMA, type DesignCommand } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument } from '@fastlda/core'
import { generateNaca4 } from '@fastlda/geometry'
import { sha256Digest } from '@fastlda/io'
import { evaluateFuseFillet } from '../../apps/desktop/src/renderer/src/bridge/fairing'

function create(payload: Record<string, unknown>): DesignCommand {
  return { schema: COMMAND_SCHEMA, type: 'component.create', payload, source: 'user', baseRevision: 0 }
}

function commit(bus: ReturnType<typeof createCommandBus>, command: DesignCommand) {
  return bus.commit([{ ...command, baseRevision: bus.revision() }], { source: 'user' })
}

function fixture() {
  const document = createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: '翼身与锥臂融合', createdAtMs: 0 })
  const airfoil = generateNaca4('0012')
  document.airfoils.naca0012 = {
    id: 'naca0012', name: 'NACA 0012', source: 'naca4', license: { name: 'NACA public domain' },
    contentHash: sha256Digest(JSON.stringify(airfoil)), upperPts: airfoil.upper, lowerPts: airfoil.lower,
  }
  const bus = createCommandBus(document)
  const body = commit(bus, create({ type: 'body', parentId: null, clientId: 'body', name: '椭球机身', params: { shape: 'ellipsoid', length: 600, width: 200, height: 160 } }))
  expect(body.ok).toBe(true)
  return { bus, bodyId: body.created!.body! }
}

describe('锥形机臂与截面翼面融合 · AAA', () => {
  it('AAA: 锥形圆机臂使用真实圆锥并生成有效圆角实体', async () => {
    // Arrange
    const { bus, bodyId } = fixture()
    const arm = commit(bus, create({
      type: 'arm', parentId: null, clientId: 'arm', name: '锥形机臂', frame: { position: [240, 0, 0] },
      params: { root: [0, 0, 0], tip: [120, 0, 0], section: 'round', diameter: 30, taper: 0.5 },
    }))
    expect(arm.ok, JSON.stringify(arm.error)).toBe(true)
    // Act
    const result = await evaluateFuseFillet(bus.document(), { sourceA: bodyId, sourceB: arm.created!.arm!, radius: 2, sourcePolicy: 'preserve' })
    // Assert
    expect(result.evidence.valid).toBe(true)
    expect(result.evidence.resultShapeType).toBe('solid')
    expect(result.evidence.watertight).toBe(true)
    expect(result.evidence.triangleCount).toBeGreaterThan(3)
    expect(result.evidence.volumeMm3).toBeGreaterThan(0)
    const source = result.commands[0]?.payload.params as { sourceB: { params: string } }
    expect(JSON.parse(source.sourceB.params)).toMatchObject({ taper: 0.5, section: 'round' })
  })

  it('AAA: 解析截面翼面与机身融合通过实体与闭合性验收', async () => {
    // Arrange
    const { bus, bodyId } = fixture()
    const wing = commit(bus, create({
      type: 'wing', parentId: null, clientId: 'wing', name: '截面机翼', frame: { position: [0, -50, 75] },
      geometry: { templateId: 'fastlda.wing', generatorVersion: '1.0.0' },
      params: { wingMode: 'template', span: 160, rootChord: 160, tipChord: 80, airfoilId: 'naca0012', incidenceDeg: 0 },
    }))
    expect(wing.ok, JSON.stringify(wing.error)).toBe(true)
    // Act
    const result = await evaluateFuseFillet(bus.document(), { sourceA: bodyId, sourceB: wing.created!.wing!, radius: 0.5, sourcePolicy: 'preserve' })
    // Assert
    expect(result.evidence.valid).toBe(true)
    expect(result.evidence.resultShapeType).toBe('solid')
    expect(result.evidence.watertight).toBe(true)
    expect(result.evidence.edgeCount).toBeGreaterThan(0)
    expect(result.evidence.triangleCount).toBeGreaterThan(3)
    expect(result.evidence.volumeMm3).toBeGreaterThan(0)
    expect(result.evidence.bbox.zmax).toBeGreaterThan(60)
    const again = await evaluateFuseFillet(bus.document(), { sourceA: bodyId, sourceB: wing.created!.wing!, radius: 0.5, sourcePolicy: 'preserve' })
    expect(again.evidence.sourceHash).toBe(result.evidence.sourceHash)
  })
})
