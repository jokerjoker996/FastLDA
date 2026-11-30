import { describe, expect, it } from 'vitest'
import { serializeDesignData } from '@fastlda/io'
import { parseAirfoilPolarFile } from '../src/aero/polar-file'
import type { AeroAirfoilPolarData, DocumentLike } from '../src/ports'

function document(hash = 'hash-a', id = 'af_a'): DocumentLike {
  return {
    schema: 'fastlda.design/v1', revision: 1, documentId: 'doc', meta: { name: '曲线测试' }, components: {},
    airfoils: { [id]: { id, name: '导入翼型', contentHash: hash, upperPts: [[0, 0], [1, 0]], lowerPts: [[0, 0], [1, 0]] } },
  }
}

const curves: Record<string, AeroAirfoilPolarData> = {
  af_a: {
    airfoilId: 'af_a', source: 'XFOIL test', series: [{
      reynolds: 1e5, mach: 0,
      points: [{ alphaDeg: 0, cl: 0.2, cd: 0.01, cm: -0.04 }, { alphaDeg: 2, cl: 0.4, cd: 0.012, cm: -0.05 }],
    }],
  },
}

describe('翼型极曲线保存与载入', () => {
  it('完整往返并保留有效点', () => {
    const doc = document()
    const file = serializeDesignData(doc as never, 'airfoil-polars-json', curves)
    const loaded = parseAirfoilPolarFile(file.text, doc)
    expect(loaded.polars.af_a.series[0].points).toHaveLength(2)
    expect(loaded.polars.af_a.series[0].reynolds).toBe(1e5)
  })

  it('id 改变但内容哈希相同时重新关联，内容不同则拒绝套用', () => {
    const doc = document()
    const file = serializeDesignData(doc as never, 'airfoil-polars-json', curves)
    const renamed = parseAirfoilPolarFile(file.text, document('hash-a', 'af_new'))
    expect(renamed.polars.af_new.airfoilId).toBe('af_new')
    expect(() => parseAirfoilPolarFile(file.text, document('hash-b'))).toThrow('E_AERO_POLAR_FILE_NO_MATCH')
  })

  it('拒绝错误格式、非法数值和无有效点的数据', () => {
    expect(() => parseAirfoilPolarFile('{', document())).toThrow('E_AERO_POLAR_FILE_INVALID')
    const invalid = structuredClone(curves)
    invalid.af_a.series[0].points[0].cd = -1
    const file = serializeDesignData(document() as never, 'airfoil-polars-json', invalid)
    expect(() => parseAirfoilPolarFile(file.text, document())).toThrow('E_AERO_POLAR_FILE_NO_MATCH')
  })
})
