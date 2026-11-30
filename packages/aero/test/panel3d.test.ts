import { describe, expect, it } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import type { Component, FastLDADocument } from '@fastlda/contracts'
import { buildWingSurface, generateNaca4, generatePart, type MeshData } from '@fastlda/geometry'
import { solveDesignIterative } from '../src/coupled-design'
import { sourceBodyDocumentFromMetadata } from '../src/design'
import { decimateMeshForAero } from '../src/mesh-decimation'
import { buildAeroVisualization } from '../src/visualization'

function mergeMeshes(meshes: readonly MeshData[]): MeshData {
  const positions: number[] = []
  const indices: number[] = []
  for (const mesh of meshes) {
    const offset = positions.length / 3
    positions.push(...mesh.positions)
    indices.push(...mesh.indices.map((index) => index + offset))
  }
  return { positions, indices }
}

function mergedAircraft(): { document: FastLDADocument; rotorId: string } {
  const document = createEmptyDocument({ documentId: 'test-panel3d-merged', name: '翼身合并绕流试验', createdAtMs: 0 })
  const body = generatePart({
    templateId: 'fastlda.body',
    params: { length: 600, width: 200, height: 200, shape: 'ellipsoid' },
    lod: 'preview',
  }).mesh
  const naca = generateNaca4('0012')
  document.airfoils.naca0012 = {
    id: 'naca0012', name: 'NACA 0012', source: 'naca4',
    license: { name: 'Public domain formula' }, contentHash: 'test',
    upperPts: naca.upper, lowerPts: naca.lower,
    generator: { kind: 'naca4', m: 0, p: 0, t: 0.12 },
  }
  const wing = buildWingSurface({
    params: {
      wingMode: 'sections', airfoilId: 'naca0012', incidenceDeg: 0,
      sections: [
        { sid: 'root', stationSpan: 0, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'tip', stationSpan: 400, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
      ],
    } as never,
    airfoils: Object.fromEntries(Object.values(document.airfoils).map((asset) => [asset.id, {
      upper: asset.upperPts, lower: asset.lowerPts,
    }])) as never,
    style: { spanwiseSubdivisions: 4, chordwisePoints: 17 },
  })
  const merged: Component = {
    id: 'misc_merged', type: 'misc', name: '布尔翼身整体', parentId: null, order: 0,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: {}, paramSources: {}, mesh: mergeMeshes([body, { positions: wing.positions, indices: wing.indices }]),
  }
  const rotor: Component = {
    id: 'rot_three', type: 'rot', name: '独立三叶旋翼', parentId: null, order: 1,
    frame: { position: [731.3305, 0, 0], rotationDeg: [0, 90, 0] },
    params: { diameter: 300, hubDiameter: 30, bladeCount: 3, pitch: 180, bladeShape: 'tapered', spinDir: 'ccw', spinAxis: [0, 0, 1] },
    paramSources: {},
  }
  document.components[merged.id] = merged
  document.components[rotor.id] = rotor
  document.rootOrder = [merged.id, rotor.id]
  return { document, rotorId: rotor.id }
}

describe('全三维非升力绕流模式', () => {
  it('合并翼身网格进入源面元，独立旋翼只进入 BEM', () => {
    const { document, rotorId } = mergedAircraft()
    const result = solveDesignIterative(document, {
      solverMode: 'panel3d', freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      meshQuality: 'low', rotorRpm: { [rotorId]: 6000 }, maxIterations: 20, relaxation: 0.4, tolerance: 1e-3,
    })
    expect(result.coupled.wingPanels).toHaveLength(0)
    expect(result.coupled.bodyPanels.some((panel) => panel.componentId === 'misc_merged')).toBe(true)
    expect(result.coupled.bodyPanels.some((panel) => panel.componentId === rotorId)).toBe(false)
    expect(result.rotors[rotorId].thrust).toBeGreaterThan(0)
    expect(result.converged).toBe(true)
    expect(result.coupled.cl).toBe(0)
    expect(result.coupled.bodyPanels.every((panel) => Number.isFinite(panel.cp))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('非升力绕流'))).toBe(true)
    const visualization = buildAeroVisualization(document, result)
    expect(visualization.displayMeshes.find((mesh) => mesh.componentId === 'misc_merged')?.scalar).toBe('cp')
    expect(visualization.displayMeshes.find((mesh) => mesh.componentId === rotorId)?.scalar).toBe('none')
  }, 30_000)

  it('大网格减密只改变求解副本，不改变原始显示网格', () => {
    const mesh = generatePart({
      templateId: 'fastlda.body',
      params: { length: 600, width: 200, height: 200, shape: 'ellipsoid' }, lod: 'final',
    }).mesh
    const originalPositions = [...mesh.positions]
    const originalTriangles = mesh.indices.length / 3
    const result = decimateMeshForAero(mesh, 100)
    expect(result.mesh.indices.length / 3).toBeLessThan(originalTriangles)
    expect(result.mesh.positions.every(Number.isFinite)).toBe(true)
    expect(mesh.positions).toEqual(originalPositions)
    expect(result.warnings.some((warning) => warning.includes('显示网格保持原精度'))).toBe(true)
  }, 30_000)
})


describe('布尔气动元数据', () => {
  it('从元数据恢复翼面和原实体，而不是依赖布尔拓扑猜尾缘', () => {
    const { document, rotorId } = mergedAircraft()
    const sourceBody: Component = {
      id: 'body_source', type: 'body', name: '原机身', parentId: null, order: 0,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: { length: 600, width: 200, height: 200, shape: 'ellipsoid' }, paramSources: {},
    }
    const merged = document.components.misc_merged as Component & { aeroMeta: unknown }
    merged.aeroMeta = {
      liftingSurfaces: [{
        componentId: 'wing_source', componentName: '原翼面', role: 'main_wing',
        stations: [
          { leadingEdge: [0, 0, 0], chord: 0.16, twistDeg: 0 },
          { leadingEdge: [0, 0.4, 0], chord: 0.16, twistDeg: 0 },
        ],
        spanwisePanels: 4, chordwisePanels: 2,
        incidenceDeg: 0, rotationDeg: [0, 0, 0], position: [0, 0, 0], worldResolved: true,
      }],
      sourceComponents: [sourceBody],
    }
    expect(sourceBodyDocumentFromMetadata(document)).not.toBeNull()
    const result = solveDesignIterative(document, {
      solverMode: 'panel3d-lifting', freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8,
      meshQuality: 'low', rotorRpm: { [rotorId]: 6000 }, maxIterations: 20, relaxation: 0.4, tolerance: 1e-3,
    })
    expect(result.mesh.surfaces).toHaveLength(1)
    expect(result.coupled.wingPanels.length).toBeGreaterThan(0)
    expect(result.coupled.bodyPanels.some((panel) => panel.componentId === 'body_source')).toBe(true)
    expect(result.converged).toBe(true)
    expect(result.coupled.cl).toBeGreaterThan(0)
    expect(result.coupled.bodyPanels.every((panel) => Number.isFinite(panel.cp))).toBe(true)
  }, 60_000)
})
