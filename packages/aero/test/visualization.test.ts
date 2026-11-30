import { describe, expect, it } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import type { Component, FastLDADocument } from '@fastlda/contracts'
import { generateNaca4 } from '@fastlda/geometry'
import { buildDesignBodyMesh, solveDesignIterative } from '../src/coupled-design'
import { buildAeroVisualization } from '../src/visualization'

function part(id: string, type: Component['type'], params: Component['params'], frame: Component['frame'], role?: Component['role']): Component {
  return { id, type, name: id, parentId: null, order: 0, frame, params, paramSources: {}, ...(role ? { role } : {}) }
}

function visualizationAircraft(): FastLDADocument {
  const document = createEmptyDocument({ documentId: 'test-aero-visualization', name: '显示试验机', createdAtMs: 0 })
  const zero = { position: [0, 0, 0] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] }
  const airfoil = generateNaca4('0012')
  document.airfoils.naca0012 = {
    id: 'naca0012', name: 'NACA 0012', source: 'naca4',
    license: { name: 'Public domain formula' }, contentHash: 'test',
    upperPts: airfoil.upper, lowerPts: airfoil.lower,
    generator: { kind: 'naca4', m: 0, p: 0, t: 0.12 },
  }
  const components = [
    part('body_1', 'body', { length: 600, width: 200, height: 200, shape: 'ellipsoid' }, zero),
    part('arm_1', 'arm', { root: [0, 0, 0], tip: [0, 400, 0], diameter: 30, taper: 1, section: 'round' }, zero),
    part('wing_1', 'wing', {
      wingMode: 'sections', airfoilId: 'naca0012', incidenceDeg: 0,
      sections: [
        { sid: 'root', stationSpan: 0, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'tip', stationSpan: 400, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
      ],
    }, zero, 'main_wing'),
    part('prop_1', 'prop', { diameter: 200, hubDiameter: 30, bladeCount: 2, pitch: 180, bladeShape: 'tapered' },
      { position: [250, 0, 150], rotationDeg: [0, 90, 0] }),
    part('duct_1', 'duct', { innerDiameter: 210, height: 120, wallThickness: 8, lipRadius: 4, exitContraction: 0 },
      { position: [250, 0, 150], rotationDeg: [0, 90, 0] }),
  ]
  for (const component of components) document.components[component.id] = component
  document.rootOrder = components.map((component) => component.id)
  return document
}

describe('气动结果显示与网格精度', () => {
  it('低中高档确实改变实体源面元离散', () => {
    const document = visualizationAircraft()
    const low = buildDesignBodyMesh(document, { meshQuality: 'low' })
    const medium = buildDesignBodyMesh(document, { meshQuality: 'medium' })
    const high = buildDesignBodyMesh(document, { meshQuality: 'high' })
    expect(medium.panels.length).toBeGreaterThan(low.panels.length)
    expect(high.panels.length).toBeGreaterThan(low.panels.length)
    expect(new Set([low.panels.length, medium.panels.length, high.panels.length]).size).toBe(3)
  })

  it('完整显示五类部件并把诱导速度限制在翼面近场', () => {
    const document = visualizationAircraft()
    const result = solveDesignIterative(document, {
      freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8, armAxialPanels: 1, armRadialPanels: 8,
    })
    expect(result.coupled.wingPanels).toHaveLength(8)
    const visualization = buildAeroVisualization(document, result)
    expect(new Set(visualization.displayMeshes.map((mesh) => mesh.componentId))).toEqual(
      new Set(['body_1', 'arm_1', 'wing_1', 'prop_1', 'duct_1']),
    )
    expect(visualization.displayMeshes.find((mesh) => mesh.componentId === 'body_1')?.scalar).toBe('cp')
    expect(visualization.displayMeshes.find((mesh) => mesh.componentId === 'wing_1')?.scalar).toBe('sectionCl')
    expect(visualization.displayMeshes.find((mesh) => mesh.componentId === 'prop_1')?.scalar).toBe('none')
    for (const mesh of visualization.displayMeshes) {
      expect(mesh.positions.every(Number.isFinite)).toBe(true)
      expect(Math.max(...mesh.positions.map(Math.abs))).toBeLessThan(1)
      if (mesh.scalar === 'none') expect(mesh.values).toHaveLength(0)
      else {
        expect(mesh.values).toHaveLength(mesh.positions.length / 3)
        expect(mesh.values.every(Number.isFinite)).toBe(true)
      }
    }
    expect(visualization.fieldSamples).toHaveLength(result.coupled.wingPanels.length * 2)
    for (const sample of visualization.fieldSamples) {
      const nearest = result.coupled.wingPanels.reduce((best, panel) => {
        const distance = Math.hypot(...sample.position.map((value, axis) => value - panel.boundMidpoint[axis]))
        return distance < best.distance ? { distance, panel } : best
      }, { distance: Infinity, panel: result.coupled.wingPanels[0] })
      const span = Math.hypot(...nearest.panel.boundLeft.map((value, axis) => value - nearest.panel.boundRight[axis]))
      const chord = nearest.panel.area / span
      expect(nearest.distance).toBeLessThanOrEqual(Math.max(0.75 * chord, 0.6 * span))
      expect(sample.velocity.every(Number.isFinite)).toBe(true)
    }
  }, 30_000)

  it('镜像翼面复用对称标量，旋转垂尾保留自己的升力数据', () => {
    const document = visualizationAircraft()
    for (const id of Object.keys(document.components)) {
      if (id !== 'wing_1') delete document.components[id]
    }
    const wing = document.components.wing_1
    document.components.wing_mirror = { ...wing, id: 'wing_mirror', name: '镜像机翼', mirrorPlane: 'xz' }
    document.components.tail_1 = part('tail_1', 'wing', wing.params, {
      position: [-250, 0, 80], rotationDeg: [90, 0, 0],
    }, 'v_tail')
    document.rootOrder = ['wing_1', 'wing_mirror', 'tail_1']
    document.relations.mirror_1 = {
      id: 'mirror_1', kind: 'mirror', memberIds: ['wing_1', 'wing_mirror'],
      rule: { plane: 'xz' }, linkPolicy: 'instance', plane: 'xz',
    }
    const result = solveDesignIterative(document, {
      freestream: [-15, 0, 0], angleOfAttackDeg: 2, spanwisePanels: 4, chordwisePanels: 2,
    })
    expect(result.mesh.duplicateWingIds).toContain('wing_mirror')
    expect(result.coupled.wingPanels.some((panel) => panel.componentId === 'tail_1')).toBe(true)
    const visualization = buildAeroVisualization(document, result)
    const source = visualization.displayMeshes.find((mesh) => mesh.componentId === 'wing_1')!
    const mirror = visualization.displayMeshes.find((mesh) => mesh.componentId === 'wing_mirror')!
    const tail = visualization.displayMeshes.find((mesh) => mesh.componentId === 'tail_1')!
    expect(source.scalar).toBe('sectionCl')
    expect(mirror.scalar).toBe('sectionCl')
    expect(tail.scalar).toBe('sectionCl')
    expect(mirror.values.length).toBeGreaterThan(0)
    expect(tail.values.length).toBeGreaterThan(0)
    const sourceValues = new Map<string, number>()
    for (let index = 0; index < source.positions.length; index += 3) {
      const key = [source.positions[index], Math.abs(source.positions[index + 1]), source.positions[index + 2]]
        .map((value) => value.toFixed(9)).join(',')
      sourceValues.set(key, source.values[index / 3])
    }
    for (let index = 0; index < mirror.positions.length; index += 3) {
      const key = [mirror.positions[index], Math.abs(mirror.positions[index + 1]), mirror.positions[index + 2]]
        .map((value) => value.toFixed(9)).join(',')
      expect(sourceValues.has(key)).toBe(true)
      expect(mirror.values[index / 3]).toBeCloseTo(sourceValues.get(key)!, 8)
    }
    const tailZ = tail.positions.filter((_, index) => index % 3 === 2)
    expect(Math.max(...tailZ) - Math.min(...tailZ)).toBeGreaterThan(0.3)
    expect(visualization.fieldSamples.every((sample) => sample.velocity.every(Number.isFinite))).toBe(true)
  }, 30_000)
})
