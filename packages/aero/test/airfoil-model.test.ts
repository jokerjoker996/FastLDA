import { describe, expect, it } from 'vitest'
import { generateNaca4, naca4CamberLine } from '@fastlda/geometry'
import { camberYAt, meanCamberLine } from '../src/airfoil-model'
import { solveVlm, stationAt, type VlmStation } from '../src/vlm'
import { rectangularWing } from './vlm.test'

function asset(code: string) {
  const geometry = generateNaca4(code)
  return { upperPts: geometry.upper, lowerPts: geometry.lower }
}

describe('真实翼型中弧线与 VLM 耦合', () => {
  it('从上下表面恢复 NACA 2412 中弧线', () => {
    const line = meanCamberLine(asset('2412'))
    for (const x of [0.1, 0.25, 0.4, 0.6, 0.9]) {
      // 允许坐标重采样产生不超过 5e-5 弦长的几何误差；气动效果由零攻角用例独立验证。
      expect(camberYAt(line, x)).toBeCloseTo(naca4CamberLine(x, 0.02, 0.4).yc, 4)
    }
    expect(camberYAt(meanCamberLine(asset('0012')), 0.4)).toBeCloseTo(0, 12)
  })

  it('零攻角下对称翼型无升力，弯度翼型产生正升力', () => {
    const symmetric = rectangularWing()
    const cambered = rectangularWing()
    for (const station of symmetric.stations) {
      station.airfoilId = '0012'
      station.camber = meanCamberLine(asset('0012'))
    }
    for (const station of cambered.stations) {
      station.airfoilId = '2412'
      station.camber = meanCamberLine(asset('2412'))
    }
    const zero = solveVlm({ surfaces: [symmetric], freestream: [-15, 0, 0] })
    const result = solveVlm({ surfaces: [cambered], freestream: [-15, 0, 0] })
    expect(zero.lift).toBeCloseTo(0, 10)
    expect(result.lift).toBeGreaterThan(0)
    expect(result.cl).toBeGreaterThan(0.1)
    expect(result.panels.every(panel => panel.airfoilId === '2412')).toBe(true)
  })

  it('不同翼型的站位插值保留中弧线和极曲线查询标识', () => {
    const root: VlmStation = {
      leadingEdge: [0, 0, 0], chord: 0.2, twistDeg: 0,
      airfoilId: '0012', camber: meanCamberLine(asset('0012')),
    }
    const tip: VlmStation = {
      leadingEdge: [0, 1, 0], chord: 0.1, twistDeg: 0,
      airfoilId: '2412', camber: meanCamberLine(asset('2412')),
    }
    const middle = stationAt([root, tip], 0.5)
    expect(middle.airfoilId).toBe('0012')
    expect(middle.airfoilIdB).toBe('2412')
    expect(middle.airfoilBlend).toBeCloseTo(0.5, 12)
    expect(camberYAt(middle.camber, 0.4)).toBeCloseTo(naca4CamberLine(0.4, 0.02, 0.4).yc * 0.5, 5)
  })
})
