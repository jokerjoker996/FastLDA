import { describe, expect, it } from 'vitest'
import { componentsCsv, designTree, serializeDesignData } from '../src/design/data-export'
import type { FastLDADocument } from '../src/design/types'

const document = {
  schema: 'fastlda.design/v1', schemaVersion: 1, revision: 7, documentId: 'doc_demo',
  meta: { name: '测试,固定翼' },
  rootOrder: ['body_1'],
  components: {
    body_1: { id: 'body_1', type: 'body', name: '机身', parentId: null, order: 0, frame: { position: [0, 0, 40], rotationDeg: [0, 0, 0] }, params: { length: 220 } },
    rot_1: { id: 'rot_1', type: 'rot', name: '机头“三叶”桨', parentId: 'body_1', order: 0, frame: { position: [130, 0, 0], rotationDeg: [0, 90, 0] }, params: { diameter: 300, bladeCount: 3 }, geometry: { templateId: 'std.rotor.paddle', generatorVersion: '1' } },
  },
  relations: {}, links: {}, globals: {}, assets: {}, airfoils: {},
} as unknown as FastLDADocument

describe('设计数据导出', () => {
  it('完整设计 JSON 保留原文档', () => {
    const output = serializeDesignData(document, 'document-json')
    expect(JSON.parse(output.text)).toEqual(document)
    expect(output.extension).toBe('json')
  })

  it('设计树保留父子嵌套和全部部件字段', () => {
    const tree = designTree(document) as { roots: { id: string; children: { id: string; params: Record<string, unknown> }[] }[] }
    expect(tree.roots).toHaveLength(1)
    expect(tree.roots[0]?.children[0]?.id).toBe('rot_1')
    expect(tree.roots[0]?.children[0]?.params['bladeCount']).toBe(3)
  })

  it('极曲线导出记录翼型哈希，缺少曲线时拒绝生成', () => {
    document.airfoils.af_a = {
      id: 'af_a', name: '翼型A', source: 'selig', license: { name: 'test' }, contentHash: 'hash-a', upperPts: [[0, 0], [1, 0]], lowerPts: [[0, 0], [1, 0]],
    }
    const polars = { af_a: { airfoilId: 'af_a', source: 'test', series: [] } }
    const output = serializeDesignData(document, 'airfoil-polars-json', polars)
    const parsed = JSON.parse(output.text) as { schema: string; airfoilBindings: Record<string, { contentHash: string }> }
    expect(parsed.schema).toBe('fastlda.airfoil-polars/v1')
    expect(parsed.airfoilBindings.af_a.contentHash).toBe('hash-a')
    expect(() => serializeDesignData(document, 'airfoil-polars-json', {})).toThrow('没有可保存的翼型极曲线')
  })

  it('部件 CSV 使用标准转义并保留参数 JSON', () => {
    const csv = componentsCsv(document)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('测试,固定翼')
    expect(csv).toContain('机头“三叶”桨')
    expect(csv).toContain('"{""diameter"":300,""bladeCount"":3}"')
    expect(csv).toContain('[0,90,0]')
  })
})
