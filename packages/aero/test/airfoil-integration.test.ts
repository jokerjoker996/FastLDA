import { describe, expect, it } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import { generateNaca4 } from '@fastlda/geometry'
import type { Component, FastLDADocument } from '@fastlda/contracts'
import type { AirfoilPolarData } from '../src/airfoil-polars'
import { solveDesignIterative } from '../src/coupled-design'

function aircraft(): FastLDADocument {
  const document = createEmptyDocument({ documentId: 'airfoil-integration', name: '翼型整机验证', createdAtMs: 0 })
  const naca = generateNaca4('0012')
  document.airfoils.naca0012 = {
    id: 'naca0012', name: 'NACA 0012', source: 'naca4', license: { name: 'public formula' }, contentHash: 'test',
    upperPts: naca.upper, lowerPts: naca.lower, generator: { kind: 'naca4', m: 0, p: 0, t: 0.12 },
  }
  const frame = { position: [0, 0, 0] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] }
  const wing: Component = {
    id: 'wing_1', type: 'wing', name: '主翼', parentId: null, order: 0, frame, params: {
      wingMode: 'sections', airfoilId: 'naca0012', incidenceDeg: 0,
      sections: [
        { sid: 'root', stationSpan: 0, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'tip', stationSpan: 400, chord: 160, leOffset: [0, 0, 0], twistDeg: 0 },
      ],
    }, paramSources: {}, role: 'main_wing',
  }
  const prop: Component = {
    id: 'prop_1', type: 'prop', name: '螺旋桨', parentId: null, order: 1,
    frame: { position: [250, 0, 150], rotationDeg: [0, 90, 0] },
    params: { diameter: 200, hubDiameter: 30, bladeCount: 2, pitch: 180, bladeShape: 'tapered' }, paramSources: {},
  }
  document.components = { wing_1: wing, prop_1: prop }
  document.rootOrder = ['wing_1', 'prop_1']
  return document
}

function polar(): AirfoilPolarData {
  return {
    airfoilId: 'naca0012', source: 'synthetic-integration-test',
    series: [1e3, 1e7].flatMap(reynolds => [0, 0.8].map(mach => ({ reynolds, mach, points: [
      { alphaDeg: -30, cl: -3, cd: 0.03, cm: 0.02 },
      { alphaDeg: 0, cl: 0, cd: 0.01, cm: 0 },
      { alphaDeg: 30, cl: 3, cd: 0.03, cm: -0.02 },
    ] }))),
  }
}

describe('整机翼型与旋翼数据链路', () => {
  it('VLM 与 BEM 共用指定翼型数据，不再使用默认测试极曲线', () => {
    const result = solveDesignIterative(aircraft(), {
      freestream: [-15, 0, 0], angleOfAttackDeg: 2, spanwisePanels: 4, chordwisePanels: 2,
      bodyAxialPanels: 3, bodyRadialPanels: 8, armAxialPanels: 1, armRadialPanels: 8,
      rotorRpm: { prop_1: 6000 }, maxIterations: 1, airfoilPolars: { naca0012: polar() },
    })
    expect(result.rotorModels[0].airfoilId).toBe('naca0012')
    expect(result.rotors.prop_1.warnings.join('\n')).toContain('naca0012')
    expect(result.rotors.prop_1.warnings.join('\n')).not.toContain('默认极曲线只用于数值链路测试')
    expect(result.coupled.profileDrag!).toBeGreaterThan(0)
  })

  it('多翼型库中未指定的旋翼跟随主翼，不再报未指定翼型', () => {
    const document = aircraft()
    const other = generateNaca4('2412')
    document.airfoils.other = {
      id: 'other', name: 'NACA 2412', source: 'naca4', license: { name: 'public formula' }, contentHash: 'other',
      upperPts: other.upper, lowerPts: other.lower, generator: { kind: 'naca4', m: 0.02, p: 0.4, t: 0.12 },
    }
    const result = solveDesignIterative(document, {
      freestream: [-15, 0, 0], spanwisePanels: 4, chordwisePanels: 2,
      rotorRpm: { prop_1: 6000 }, maxIterations: 1, airfoilPolars: { naca0012: polar() },
    })
    expect(result.rotorModels[0].airfoilId).toBe('naca0012')
    expect(result.warnings.join('\n')).toContain('未单独指定翼型')
    expect(result.rotors.prop_1.thrust).toBeGreaterThan(0)
  })

  it('旋翼显式翼型选择覆盖主翼默认关联', () => {
    const document = aircraft()
    const other = generateNaca4('2412')
    document.airfoils.other = {
      id: 'other', name: 'NACA 2412', source: 'naca4', license: { name: 'public formula' }, contentHash: 'other',
      upperPts: other.upper, lowerPts: other.lower,
    }
    document.components.prop_1.params.airfoilId = 'other'
    const result = solveDesignIterative(document, {
      freestream: [-15, 0, 0], spanwisePanels: 4, chordwisePanels: 2,
      rotorRpm: { prop_1: 6000 }, maxIterations: 1,
      airfoilPolars: { naca0012: polar(), other: { ...polar(), airfoilId: 'other' } },
    })
    expect(result.rotorModels[0].airfoilId).toBe('other')
    expect(result.rotors.prop_1.warnings.join('\n')).toContain('other')
  })

  it('数据库缺少旋翼翼型时明确失败，不偷用默认曲线', () => {
    expect(() => solveDesignIterative(aircraft(), {
      freestream: [-15, 0, 0], spanwisePanels: 4, chordwisePanels: 2,
      rotorRpm: { prop_1: 6000 }, maxIterations: 1, airfoilPolars: {},
    })).toThrow('E_AERO_ROTOR_AIRFOIL_POLAR:naca0012')
  })
})
