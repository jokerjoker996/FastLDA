import { describe, expect, it } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import type { Component, FastLDADocument } from '@fastlda/contracts'
import { generateNaca4 } from '@fastlda/geometry'
import { buildDuctModels, createRotorWake, solveDesignIterative } from '../src/coupled-design'
import { magnitude } from '../src/math'

function part(id: string, type: Component['type'], params: Component['params'], frame: Component['frame'], role?: Component['role']): Component {
  return {
    id, type, name: id, parentId: null, order: 0, frame, params, paramSources: {},
    ...(role ? { role } : {}),
  }
}

function fullAircraft(): FastLDADocument {
  const document = createEmptyDocument({ documentId: 'test-coupled-aircraft', name: '耦合试验机', createdAtMs: 0 })
  const naca = generateNaca4('0012')
  document.airfoils.naca0012 = {
    id: 'naca0012', name: 'NACA 0012', source: 'naca4',
    license: { name: 'Public domain formula' }, contentHash: 'test',
    upperPts: naca.upper, lowerPts: naca.lower,
    generator: { kind: 'naca4', m: 0, p: 0, t: 0.12 },
  }
  const zero = { position: [0, 0, 0] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] }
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
    part('prop_1', 'prop', {
      diameter: 200, hubDiameter: 30, bladeCount: 2, pitch: 180, bladeShape: 'tapered', spinDir: 'ccw',
    }, { position: [250, 0, 150], rotationDeg: [0, 90, 0] }),
    part('duct_1', 'duct', {
      innerDiameter: 210, height: 120, wallThickness: 8, lipRadius: 4, exitContraction: 0,
    }, { position: [250, 0, 150], rotationDeg: [0, 90, 0] }),
  ]
  for (const component of components) document.components[component.id] = component
  document.rootOrder = components.map((component) => component.id)
  return document
}

describe('全机双向低阶耦合', () => {
  it('机身、机臂、机翼和旋翼共同求解并收敛', () => {
    const result = solveDesignIterative(fullAircraft(), {
      freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8,
      armAxialPanels: 1, armRadialPanels: 8,
      rotorRpm: { prop_1: 6000 }, maxIterations: 20, relaxation: 0.4, tolerance: 2e-3,
    })
    expect(result.converged).toBe(true)
    expect(result.iterations).toBeGreaterThan(1)
    expect(result.residualHistory.at(-1)!).toBeLessThan(2e-3)
    expect(result.coupled.maxNormalResidual).toBeLessThan(1e-8)
    expect(result.coupled.bodyPanels.length).toBeGreaterThan(0)
    expect(result.coupled.wingPanels.length).toBeGreaterThan(0)
    expect(result.rotors.prop_1.thrust).toBeGreaterThan(0)
    expect(result.rotors.prop_1.power).toBeGreaterThan(0)
    expect(result.rotorModels[0].ductId).toBe('duct_1')
    expect(result.rotorModels[0].tipClearance).toBeCloseTo(0.005, 10)
    expect(result.coupled.bodyPanels.some((panel) => panel.componentId === 'duct_1')).toBe(true)
    const wake = createRotorWake(result.rotorModels[0], result.rotors.prop_1.thrust, [-15, 0, 0], 1.225, buildDuctModels(fullAircraft()))
    expect(wake.farWakeRadius).toBeLessThanOrEqual(0.105)
    expect(result.coupled.bodyPanels.every((panel) => Number.isFinite(panel.cp))).toBe(true)
    expect(magnitude(result.coupled.force)).toBeGreaterThan(0)
  }, 60_000)

  it('全三维涡环升力模式与混合 VLM 的升力趋势一致', () => {
    const input = {
      freestream: [-15, 0, 0] as [number, number, number], angleOfAttackDeg: 2,
      spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8,
      armAxialPanels: 1, armRadialPanels: 8,
      rotorRpm: { prop_1: 6000 }, maxIterations: 20, relaxation: 0.4, tolerance: 2e-3,
    }
    const document = fullAircraft()
    delete document.components.duct_1
    delete document.components.arm_1
    document.rootOrder = document.rootOrder.filter((id) => id !== 'duct_1' && id !== 'arm_1')
    const hybrid = solveDesignIterative(document, input)
    const lifting = solveDesignIterative(document, { ...input, solverMode: 'panel3d-lifting' })
    expect(lifting.converged).toBe(true)
    expect(lifting.coupled.maxNormalResidual).toBeLessThan(1e-8)
    expect(lifting.coupled.cl).toBeGreaterThan(0)
    expect(lifting.coupled.lift).toBeGreaterThan(0)
    expect(Math.abs(lifting.coupled.cl - hybrid.coupled.cl) / Math.abs(hybrid.coupled.cl)).toBeLessThan(0.5)
    expect(lifting.coupled.inducedVelocity).toBeDefined()
  }, 90_000)

  it('相交涵道网格的极端 Cp 被明确标记为病态诊断', () => {
    const result = solveDesignIterative(fullAircraft(), {
      solverMode: 'panel3d-lifting', freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8, armAxialPanels: 1, armRadialPanels: 8,
      rotorRpm: {}, maxIterations: 20, relaxation: 0.4, tolerance: 2e-3,
    })
    expect(result.coupled.bodyPanels.some((panel) => Math.abs(panel.cp) > 100)).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('|Cp|＞100'))).toBe(true)
  }, 60_000)

  it('实体与涵道的装配位移统一由 mm 转为 m，不拉坏整机包围盒', () => {
    const document = fullAircraft()
    document.components.body_1.frame.position = [100, 200, 300]
    document.components.arm_1.frame.position = [-100, 50, 25]
    const result = solveDesignIterative(document, {
      freestream: [-15, 0, 0], spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8, armAxialPanels: 1, armRadialPanels: 8,
    })
    const points = result.coupled.bodyPanels.flatMap((panel) => panel.vertices)
    expect(points.length).toBeGreaterThan(0)
    expect(points.every((point) => point.every((value) => Math.abs(value) < 1))).toBe(true)
    const ductPoints = result.coupled.bodyPanels
      .filter((panel) => panel.componentId === 'duct_1')
      .flatMap((panel) => panel.vertices)
    expect(ductPoints.length).toBeGreaterThan(0)
    expect(ductPoints.every((point) => point[0] > 0.1 && point[0] < 0.4 && point[2] > 0 && point[2] < 0.3)).toBe(true)
  })

  it('未指定求解模式时保持混合求解，翼面不重复进入源面元', () => {
    const result = solveDesignIterative(fullAircraft(), {
      freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8, armAxialPanels: 1, armRadialPanels: 8,
      rotorRpm: {}, maxIterations: 1,
    })
    expect(result.coupled.wingPanels.some((panel) => panel.componentId === 'wing_1')).toBe(true)
    expect(result.coupled.bodyPanels.some((panel) => panel.componentId === 'wing_1')).toBe(false)
    expect(new Set(result.coupled.bodyPanels.map((panel) => panel.componentId))).toEqual(new Set(['body_1', 'arm_1', 'duct_1']))
    expect(result.coupled.wingPanels.every((panel) => Number.isFinite(panel.sectionCl) && Math.abs(panel.sectionCl) < 10)).toBe(true)
  })

  it('无旋翼项目一次求解即可，不伪造迭代过程', () => {
    const document = fullAircraft()
    delete document.components.prop_1
    document.rootOrder = document.rootOrder.filter((id) => id !== 'prop_1')
    const result = solveDesignIterative(document, {
      freestream: [-15, 0, 0], spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8, armAxialPanels: 1, armRadialPanels: 8,
    })
    expect(result.converged).toBe(true)
    expect(result.iterations).toBe(1)
    expect(result.residualHistory).toEqual([0])
    expect(Object.keys(result.rotors)).toHaveLength(0)
  })
})
