/**
 * 翼型校验与序列化用例（01 I12 + 07 §5.3 / §5.5）。
 */

import { describe, expect, it } from 'vitest'
import { generateNaca4 } from '../../src/airfoil/naca4'
import { parseAirfoilFile } from '../../src/airfoil/parse'
import {
  computeAirfoilHash,
  fnv1a64Hex,
  toAirfoilAsset,
  toLednicerText,
  toSeligText,
} from '../../src/airfoil/serialize'
import { hasAirfoilErrors, validateAirfoilAsset, validateAirfoilGeometry } from '../../src/airfoil/validate'
import { AirfoilError } from '../../src/airfoil/errors'
import type { AirfoilAssetData, AirfoilPoint } from '../../src/airfoil/types'

const LICENSE = { name: 'public-formula', attribution: 'NACA 4-digit closed form' }

function makeAsset(overrides: Partial<AirfoilAssetData> = {}): AirfoilAssetData {
  const geometry = generateNaca4('0012')
  return {
    id: 'afoil_test',
    name: 'NACA 0012',
    source: 'naca4',
    license: LICENSE,
    contentHash: computeAirfoilHash(geometry),
    upperPts: geometry.upper,
    lowerPts: geometry.lower,
    ...overrides,
  }
}

describe('翼型几何校验', () => {
  it('NACA 0012 无阻断错误', () => {
    const geometry = generateNaca4('0012')
    const issues = validateAirfoilGeometry(geometry)
    expect(hasAirfoilErrors(issues)).toBe(false)
  })

  it('上下表面交叉被判为错误', () => {
    const upper: AirfoilPoint[] = [
      [0, 0],
      [0.25, -0.02],
      [0.5, -0.03],
      [0.75, -0.01],
      [1, 0],
    ]
    const lower: AirfoilPoint[] = [
      [0, 0],
      [0.25, 0.01],
      [0.5, 0.02],
      [0.75, 0.01],
      [1, 0],
    ]
    const issues = validateAirfoilGeometry({ upper, lower }, { minPointsPerSurface: 3 })
    expect(issues.some((issue) => issue.severity === 'error' && issue.message.includes('交叉'))).toBe(true)
  })

  it('x 非单调被判为错误', () => {
    const upper: AirfoilPoint[] = [
      [0, 0],
      [0.5, 0.05],
      [0.3, 0.04],
      [1, 0],
    ]
    const lower: AirfoilPoint[] = [
      [0, 0],
      [0.5, -0.05],
      [0.3, -0.04],
      [1, 0],
    ]
    const issues = validateAirfoilGeometry({ upper, lower }, { minPointsPerSurface: 3 })
    expect(issues.some((issue) => issue.code === 'E_AIRFOIL_POINTS')).toBe(true)
  })

  it('后缘间隙 > 1% 弦长给告警（不阻断）', () => {
    const upper: AirfoilPoint[] = [
      [0, 0],
      [0.5, 0.05],
      [1, 0.02],
    ]
    const lower: AirfoilPoint[] = [
      [0, 0],
      [0.5, -0.05],
      [1, -0.02],
    ]
    const issues = validateAirfoilGeometry({ upper, lower }, { minPointsPerSurface: 3 })
    expect(issues.some((issue) => issue.code === 'W_AIRFOIL_TE_GAP')).toBe(true)
    expect(hasAirfoilErrors(issues)).toBe(false)
  })

  it('入库对象缺许可/来源时判为错误（01 I12）', () => {
    const noLicense = makeAsset({ license: { name: '   ' } })
    expect(validateAirfoilAsset(noLicense).some((issue) => issue.code === 'E_AIRFOIL_LICENSE')).toBe(true)

    const noSource = makeAsset({ source: '' as unknown as AirfoilAssetData['source'] })
    expect(validateAirfoilAsset(noSource).some((issue) => issue.code === 'E_AIRFOIL_SOURCE')).toBe(true)

    const noHash = makeAsset({ contentHash: '' })
    expect(validateAirfoilAsset(noHash).some((issue) => issue.code === 'E_AIRFOIL_SOURCE')).toBe(true)
  })

  it('合法入库对象无错误', () => {
    expect(validateAirfoilAsset(makeAsset())).toEqual([])
  })
})

describe('翼型序列化与哈希', () => {
  it('toAirfoilAsset 保留坐标并计算确定性指纹', () => {
    const geometry = generateNaca4('2412')
    const asset = toAirfoilAsset(geometry, { id: 'afoil_1', source: 'naca4', license: LICENSE })
    expect(asset.upperPts).toHaveLength(geometry.upper.length)
    expect(asset.lowerPts).toHaveLength(geometry.lower.length)
    expect(asset.contentHash.startsWith('fnv1a64:')).toBe(true)
    const again = toAirfoilAsset(geometry, { id: 'afoil_1', source: 'naca4', license: LICENSE })
    expect(again.contentHash).toBe(asset.contentHash)
    expect(asset.license.name).toBe('public-formula')
  })

  it('无许可时拒绝入库（E_AIRFOIL_LICENSE）', () => {
    const geometry = generateNaca4('0012')
    expect(() =>
      toAirfoilAsset(geometry, { id: 'afoil_1', source: 'naca4', license: { name: '' } }),
    ).toThrow(AirfoilError)
    try {
      toAirfoilAsset(geometry, { id: 'afoil_1', source: 'naca4', license: { name: '' } })
    } catch (error) {
      expect((error as AirfoilError).code).toBe('E_AIRFOIL_LICENSE')
    }
  })

  it('哈希：坐标不同则指纹不同；相同坐标不受对象引用影响', () => {
    const a = generateNaca4('0012')
    const b = generateNaca4('2412')
    expect(computeAirfoilHash(a)).not.toBe(computeAirfoilHash(b))
    const copy = JSON.parse(JSON.stringify(a)) as typeof a
    expect(computeAirfoilHash(copy)).toBe(computeAirfoilHash(a))
    expect(fnv1a64Hex('abc')).toHaveLength(16)
  })

  it('Selig 反导出可被自身解析器读回（往返一致）', () => {
    const geometry = generateNaca4('2412')
    const text = toSeligText(geometry, 'NACA 2412')
    const result = parseAirfoilFile(text, { filename: 'roundtrip.dat' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.geometry!.metrics.thicknessRatio).toBeCloseTo(geometry.metrics.thicknessRatio, 2)
    expect(result.geometry!.metrics.camberRatio).toBeCloseTo(geometry.metrics.camberRatio, 2)
    expect(result.geometry!.upper).toHaveLength(geometry.upper.length)
  })

  it('Lednicer 反导出可被自身解析器读回', () => {
    const geometry = generateNaca4('0012')
    const text = toLednicerText(geometry, 'NACA 0012')
    const result = parseAirfoilFile(text, { filename: 'lednicer-roundtrip.dat' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.origin?.format).toBe('lednicer')
    expect(result.geometry!.metrics.thicknessRatio).toBeCloseTo(0.12, 2)
  })
})
