import { describe, expect, it } from 'vitest'
import { COMMAND_SCHEMA, type DesignCommand } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument, validateDocument } from '@fastlda/core'
import { compileDesignTreeGen, measureGeometry, validateDesignCandidate } from '@fastlda/io'
import { inspectJobyDesign, JOBY_ASSUMPTIONS, JOBY_TECHNOLOGY_URL, type JobyPreviewTransaction } from '../../tools/fastlda-joby-acceptance'

type TreeNode = {
  ref: string
  type: string
  name: string
  role?: string
  tags?: string[]
  geometry: { templateId: string }
  params: Record<string, unknown>
  frame?: { position: number[]; rotationDeg?: number[] }
  children: TreeNode[]
}

function part(ref: string, type: string, templateId: string, params: Record<string, unknown>, tags: string[], position: number[], role?: string): TreeNode {
  return { ref, type, name: ref, ...(role ? { role } : {}), tags, geometry: { templateId }, params, frame: { position, rotationDeg: [0, 0, 0] }, children: [] }
}

function jobyTree() {
  const rotorSlots = [
    ['wing_front_left', [1100, -3600, 500], ['joby_wing_propulsion']],
    ['wing_front_right', [1100, 3600, 500], ['joby_wing_propulsion']],
    ['wing_rear_left', [-1100, -4600, 500], ['joby_wing_propulsion']],
    ['wing_rear_right', [-1100, 4600, 500], ['joby_wing_propulsion']],
    ['tail_left', [-2800, -1300, 900], ['joby_tail_propulsion']],
    ['tail_right', [-2800, 1300, 900], ['joby_tail_propulsion']],
  ] as const
  const roots: TreeNode[] = [
    part('fuselage', 'body', 'fastlda.body', { shape: 'ellipsoid', length: 6000, width: 1800, height: 1600 }, ['joby_fuselage'], [0, 0, 0]),
    part('cabin', 'body', 'fastlda.body', { shape: 'ellipsoid', length: 2400, width: 1600, height: 1200 }, ['joby_cabin'], [1200, 0, 700]),
    part('main_wing', 'wing', 'fastlda.wing.template', { wingMode: 'template', span: 5500, rootChord: 1400, tipChord: 700, airfoilId: '' }, ['joby_fixed_wing'], [0, 0, 300], 'main_wing'),
    part('h_tail', 'wing', 'fastlda.wing.template', { wingMode: 'template', span: 1800, rootChord: 600, tipChord: 350, airfoilId: '' }, ['joby_tail_surface'], [-2800, 0, 700], 'h_tail'),
    part('v_tail', 'wing', 'fastlda.wing.template', { wingMode: 'template', span: 1000, rootChord: 600, tipChord: 350, airfoilId: '' }, ['joby_tail_surface'], [-2800, 0, 900], 'v_tail'),
  ]
  for (let index = 0; index < 4; index += 1) {
    roots.push(part(`battery_${index + 1}`, 'body', 'fastlda.body', { shape: 'ellipsoid', length: 1200, width: 800, height: 300 }, ['joby_battery_pack', 'joby_official'], [-400 + index * 250, index % 2 === 0 ? -500 : 500, -300]))
  }
  for (const [slot, position, groups] of rotorSlots) {
    const rotor = part(slot, 'rot', 'fastlda.rot.prop', { diameter: 1800, bladeCount: 5, display: 'blades', spinAxis: [0, 0, 1] }, ['joby_official', `joby_prop_${slot}`, ...groups], [...position])
    rotor.frame!.rotationDeg = [0, 90, 0]
    roots.push(rotor)
  }
  return {
    schema: 'fastlda.design-tree-gen/v1', name: 'Joby 类整机（尺寸为用户假设）', roots,
    globals: {
      referenceUrl: JOBY_TECHNOLOGY_URL,
      dimensionBasis: JOBY_ASSUMPTIONS.dimensionBasis,
      aircraftLengthMm: JOBY_ASSUMPTIONS.aircraftLengthMm,
      wingSpanMm: JOBY_ASSUMPTIONS.wingSpanMm,
      wingSemiSpanMm: JOBY_ASSUMPTIONS.wingSemiSpanMm,
      rotorDiameterMm: JOBY_ASSUMPTIONS.rotorDiameterMm,
    },
    relations: rotorSlots.slice(0, 4).map(([slot]) => ({
      ref: `tilt_${slot}`, kind: 'tilt', members: [slot], linkPolicy: 'independent',
      rule: { tiltAxis: [0, 1, 0], pivotLocal: [0, 0, 0], tiltAngleDeg: 90, neutralDeg: 0, minDeg: 0, maxDeg: 90, states: [{ name: 'cruise', deg: 0 }, { name: 'hover', deg: 90 }] },
    })),
    links: [
      { ref: 'link_length', from: { scope: 'global', key: 'aircraftLengthMm' }, to: { ref: 'fuselage', param: 'length' } },
      { ref: 'link_span', from: { scope: 'global', key: 'wingSemiSpanMm' }, to: { ref: 'main_wing', param: 'span' } },
      ...rotorSlots.map(([slot]) => ({ ref: `link_${slot}`, from: { scope: 'global', key: 'rotorDiameterMm' }, to: { ref: slot, param: 'diameter' } })),
    ],
  }
}

function realPreview(compiled: ReturnType<typeof compileDesignTreeGen>) {
  const document = compiled.document!
  const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: 'Joby 验收', createdAtMs: 0 }))
  const validation = validateDesignCandidate(document, { validationMode: 'strict' })
  expect(validation.ok).toBe(true)
  const command: DesignCommand = { schema: COMMAND_SCHEMA, type: 'doc.import_candidate', source: 'ai', baseRevision: 0, payload: { candidate: document, sourceFormat: 'design-tree-gen', contentHash: validation.contentHash, schemaHash: compiled.schemaHash } }
  const preview = bus.preview([command], { source: 'ai', baseRevision: 0, label: 'Joby 本地验收' })
  expect('ok' in preview, JSON.stringify(preview)).toBe(false)
  if ('ok' in preview) throw new Error(preview.error?.message ?? 'preview failed')
  const applied = bus.applyPreview(preview.id, preview.baseRevision)
  expect(applied.ok).toBe(true)
  const transaction: JobyPreviewTransaction = { previewId: preview.id, baseRevision: preview.baseRevision, revision: bus.revision(), applied: applied.ok, ...(applied.transactionId ? { transactionId: applied.transactionId } : {}) }
  return { bus, transaction }
}

describe('Joby 类整机真实验收 · AAA', () => {
  it('AAA: 参数化整机经真实预览事务、核心校验和逐部件实体测量后通过', () => {
    // Arrange
    const compiled = compileDesignTreeGen(jobyTree(), { seed: 'joby-acceptance', appVersion: 'test', baseRevision: 0 })
    expect(compiled.ok, JSON.stringify(compiled.issues)).toBe(true)
    // Act
    const { bus, transaction } = realPreview(compiled)
    const report = inspectJobyDesign(bus.document(), [transaction])
    const measured = measureGeometry(bus.document(), { scope: 'all', metrics: ['topology', 'volume'], space: 'both' })
    // Assert
    expect(validateDocument(bus.document()).ok).toBe(true)
    expect(report, JSON.stringify(report.issues)).toMatchObject({ ok: true, previewTransactions: 1 })
    expect(report.counts).toMatchObject({ propellers: 6, wingPropellers: 4, tailPropellers: 2, batteryPacks: 4, mainWings: 1, horizontalTails: 1, verticalTails: 1 })
    expect(measured.measurements).toHaveLength(15)
    for (const measurement of measured.measurements) {
      expect(measurement.status, JSON.stringify(measurement.error ?? measurement.issues)).toBe('ok')
      expect(measurement.watertight, measurement.id).toBe(true)
      expect(measurement.volumeMm3, measurement.id).toBeGreaterThan(0)
      expect(measurement.nonManifoldEdgeCount ?? 0, measurement.id).toBe(0)
      expect(measurement.degenerateTriangleCount ?? 0, measurement.id).toBe(0)
    }
  })

  it('AAA: 桨叶数、布局或倾转关系不符时确定性失败，不能凭外观描述通过', () => {
    // Arrange
    const compiled = compileDesignTreeGen(jobyTree(), { seed: 'joby-acceptance-negative', appVersion: 'test', baseRevision: 0 })
    const { bus, transaction } = realPreview(compiled)
    // Act
    const wrongBlades = structuredClone(bus.document())
    const rotor = Object.values(wrongBlades.components).find(component => component.type === 'rot')!
    rotor.params.bladeCount = 4
    const wrongLayout = structuredClone(bus.document())
    Object.values(wrongLayout.components).find(component => component.type === 'rot')!.frame.position = [0, 0, 0]
    const noTilt = structuredClone(bus.document())
    noTilt.relations = {}
    // Assert
    expect(inspectJobyDesign(wrongBlades, [transaction]).issues.some(issue => issue.code === 'E_JOBY_BLADES')).toBe(true)
    expect(inspectJobyDesign(wrongLayout, [transaction]).issues.some(issue => issue.code === 'E_JOBY_LAYOUT')).toBe(true)
    expect(inspectJobyDesign(noTilt, [transaction]).issues.some(issue => issue.code === 'E_JOBY_TILT')).toBe(true)
    expect(inspectJobyDesign(bus.document(), []).issues.some(issue => issue.code === 'E_JOBY_PREVIEW_REQUIRED')).toBe(true)
  })
})
