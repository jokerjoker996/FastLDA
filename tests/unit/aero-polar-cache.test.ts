import { describe, expect, it } from 'vitest'
import type { AeroAirfoilPolarData, AeroResultData, AeroRunOptions, DocumentLike } from '@fastlda/ui'
import { cacheGeneratedPolars, withCachedPolars } from '../../apps/desktop/src/renderer/src/bridge/aero-polar-cache'

const polars: Record<string, AeroAirfoilPolarData> = {
  test: { airfoilId: 'test', source: 'cache-test', series: [] },
}
const options: AeroRunOptions = { freestream: [-15, 0, 0], polarNCrit: 9 }

describe('翼型极曲线缓存', () => {
  it('同文档同工况复用，Ncrit 改变后重新计算', () => {
    const document = { documentId: 'cache-test' } as DocumentLike
    expect(withCachedPolars(document, options).airfoilPolars).toBeUndefined()
    cacheGeneratedPolars(document, options, { airfoilPolars: polars } as AeroResultData)
    expect(withCachedPolars(document, options).airfoilPolars).toBe(polars)
    expect(withCachedPolars(document, { ...options, polarNCrit: 5 }).airfoilPolars).toBeUndefined()
    expect(withCachedPolars(document, { ...options, useAirfoilPolars: false }).airfoilPolars).toBeUndefined()
  })
})
