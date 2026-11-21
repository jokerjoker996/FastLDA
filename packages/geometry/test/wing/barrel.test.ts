/**
 * barrel 合并性用例
 * ---------------------------------------------------------------------------
 * `packages/geometry/src/index.ts`（归 02-部件几何 维护）会做：
 *
 *   export * from './airfoil'
 *   export * from './wing'
 *   export * from './fixedwing'
 *
 * ESM 的 `export *` 遇到同名导出会直接报错，因此本用例把三个 barrel 实际加载起来，
 * 断言运行期导出名两两不相交——一旦有人（包括我自己）在某个 barrel 里加了重名导出，
 * 这里会先失败，而不是等到打包时才炸。
 */

import { describe, expect, it } from 'vitest'
import * as airfoil from '../../src/airfoil/index'
import * as wing from '../../src/wing/index'
import * as fixedwing from '../../src/fixedwing/index'

function collisions(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keysB = new Set(Object.keys(b))
  return Object.keys(a).filter((key) => keysB.has(key))
}

describe('三个子域 barrel 可被 export * 合并', () => {
  it('airfoil 与 wing 无重名导出', () => {
    expect(collisions(airfoil, wing)).toEqual([])
  })

  it('airfoil 与 fixedwing 无重名导出', () => {
    expect(collisions(airfoil, fixedwing)).toEqual([])
  })

  it('wing 与 fixedwing 无重名导出', () => {
    expect(collisions(wing, fixedwing)).toEqual([])
  })

  it('关键 API 均可在运行期取到（防止被误删/改名）', () => {
    const expected: [string, Record<string, unknown>][] = [
      ['parseAirfoilFile', airfoil],
      ['generateNaca4', airfoil],
      ['toAirfoilAsset', airfoil],
      ['validateAirfoilGeometry', airfoil],
      ['validateAirfoilAsset', airfoil],
      ['materializeSections', wing],
      ['resolveWingSections', wing],
      ['buildWingSurface', wing],
      ['computeWingMetrics', wing],
      ['validateWingParams', wing],
      ['wingPreset', wing],
      ['buildVspPython', wing],
      ['wingStationFrame', fixedwing],
      ['computeTiltedMemberFrames', fixedwing],
      ['checkTiltRigidity', fixedwing],
      ['compositeLayoutPreset', fixedwing],
      ['validateCompositeLayout', fixedwing],
      ['summarizeCompositeLayout', fixedwing],
    ]
    for (const [name, barrel] of expected) {
      expect({ name, type: typeof barrel[name] }).toEqual({ name, type: 'function' })
    }
  })
})
