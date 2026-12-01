/**
 * 设计文档保存/恢复用例（L1，05 MVD-0 / AC-03 的纯逻辑部分）。
 *
 * 关注三件事：**同一文档哈希稳定**、**未知字段不丢**、**坏文件被挡住且给出可定位路径**。
 */

import { describe, expect, it } from 'vitest'
import {
  computeDocHash,
  migrateDocument,
  parseDesign,
  serializeDesign,
  validateDesignDocument
} from '../src/index'
import { createQuadFixture } from './fixtures/quad'

describe('确定性序列化与 docHash', () => {
  it('同一文档两次序列化逐字节相同，哈希相同', () => {
    const { document } = createQuadFixture()
    const a = serializeDesign(document)
    const b = serializeDesign(document)
    expect(a.text).toBe(b.text)
    expect(a.docHash).toBe(b.docHash)
    expect(a.docHash.startsWith('sha256:')).toBe(true)
  })

  it('键顺序不同但语义相同 → 哈希相同', () => {
    const { document } = createQuadFixture()
    const reordered = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const shuffled: Record<string, unknown> = {}
    for (const key of Object.keys(reordered).reverse()) shuffled[key] = reordered[key]
    expect(computeDocHash(shuffled)).toBe(computeDocHash(document))
  })

  it('改一个字段 → 哈希必变（否则哈希形同虚设）', () => {
    const { document, ids } = createQuadFixture()
    const before = computeDocHash(document)
    const mutated = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const components = mutated['components'] as Record<string, { frame: { position: number[] } }>
    const target = components[ids.rotorA]
    if (target) target.frame.position = [1, 0, 0]
    expect(computeDocHash(mutated)).not.toBe(before)
  })
})

describe('parseDesign（打开文件）', () => {
  it('往返后语义精确相等且未知字段被原样保留', () => {
    const { document } = createQuadFixture()
    const withUnknown = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    withUnknown['x-扩展字段'] = { note: '未来版本写入的字段', n: 3 }
    const components = withUnknown['components'] as Record<string, Record<string, unknown>>
    const firstId = Object.keys(components)[0] as string
    ;(components[firstId] as Record<string, unknown>)['x-组件扩展'] = [1, 2, 3]

    const serialized = serializeDesign(withUnknown)
    const parsed = parseDesign(serialized.text)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.docHash).toBe(serialized.docHash)
    expect((parsed.value.document as unknown as Record<string, unknown>)['x-扩展字段']).toEqual({
      note: '未来版本写入的字段',
      n: 3
    })
    const parsedComponents = (parsed.value.document as unknown as Record<string, Record<string, unknown>>)[
      'components'
    ] as Record<string, Record<string, unknown>>
    expect(parsedComponents[firstId]?.['x-组件扩展']).toEqual([1, 2, 3])
  })

  it('非法 JSON 被挡住（不抛异常，返回稳定码）', () => {
    const parsed = parseDesign('{ not json')
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.error.code).toBe('E_IO_JSON_PARSE')
  })

  it('空文件被挡住', () => {
    const parsed = parseDesign('   ')
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.error.code).toBe('E_IO_FILE_EMPTY')
  })

  it('父级断链 → 结构化错误并给出路径与 ruleId（CHK-MNT-01）', () => {
    const { document, ids } = createQuadFixture()
    const broken = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const components = broken['components'] as Record<string, Record<string, unknown>>
    ;(components[ids.motor] as Record<string, unknown>)['parentId'] = 'body_不存在的父级'
    const parsed = parseDesign(JSON.stringify(broken))
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    const issue = parsed.issues.find((item) => item.ruleId === 'CHK-MNT-01')
    expect(issue).toBeDefined()
    expect(issue?.severity).toBe('error')
    expect(issue?.path).toContain(ids.motor)
  })

  it('引用不存在的资产 → 错误（CHK-VER-02）', () => {
    const { document, ids } = createQuadFixture()
    const broken = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const components = broken['components'] as Record<string, Record<string, unknown>>
    ;(components[ids.rotorA] as Record<string, unknown>)['assetId'] = 'ast_不存在的资产'
    const parsed = parseDesign(JSON.stringify(broken))
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.issues.some((issue) => issue.code === 'E_SCHEMA_ASSET_MISSING')).toBe(true)
  })

  it('内部单位不是 mm → CHK-UNIT-00 错误（导入校准才是正确路径）', () => {
    const { document } = createQuadFixture()
    const broken = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    broken['units'] = { length: 'in', angle: 'deg' }
    const parsed = parseDesign(JSON.stringify(broken))
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.issues.some((issue) => issue.ruleId === 'CHK-UNIT-00')).toBe(true)
  })

  it('版本高于本程序 → 只读打开并给出理由（CHK-VER-03）', () => {
    const { document } = createQuadFixture()
    const newer = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    newer['schemaVersion'] = 9
    const parsed = parseDesign(JSON.stringify(newer))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.readOnly).toBe(true)
    expect(parsed.value.readOnlyReason).toBeTruthy()
    expect(parsed.value.issues.some((issue) => issue.ruleId === 'CHK-VER-03')).toBe(true)
  })

  it('scale 非等比 → 错误（不变量 I15）', () => {
    const { document, ids } = createQuadFixture()
    const broken = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const components = broken['components'] as Record<string, Record<string, unknown>>
    const frame = (components[ids.motor] as Record<string, unknown>)['frame'] as Record<string, unknown>
    frame['scale'] = [1, 2, 1]
    const parsed = parseDesign(JSON.stringify(broken))
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.issues.some((issue) => issue.code === 'E_SCHEMA_FRAME_SCALE')).toBe(true)
  })

  it('展向站位不严格递增 → 错误（不变量 I10）', () => {
    const { document, ids } = createQuadFixture()
    const broken = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const components = broken['components'] as Record<string, Record<string, unknown>>
    // I10 的 stationSpan 规则只适用于翼面；旧用例误把旋翼当翼面，修正夹具类型。
    ;(components[ids.rotorA] as Record<string, unknown>)['type'] = 'wing'
    const params = (components[ids.rotorA] as Record<string, unknown>)['params'] as Record<string, unknown>
    params['sections'] = [
      { sid: 'sec_a', stationSpan: 100, chord: 200, leOffset: [0, 0, 0], twistDeg: 0 },
      { sid: 'sec_b', stationSpan: 100, chord: 180, leOffset: [0, 0, 0], twistDeg: 0 }
    ]
    const parsed = parseDesign(JSON.stringify(broken))
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.issues.some((issue) => issue.code === 'E_SCHEMA_WING_SECTION')).toBe(true)
  })
})

describe('迁移链骨架', () => {
  it('注入 v1→v2 迁移后按链逐级升级，且不改 documentId', () => {
    const { document } = createQuadFixture()
    const result = migrateDocument(document, {
      targetVersion: 2,
      steps: [
        {
          from: 1,
          note: '新增字段',
          migrate: (input) => ({ ...input, addedInV2: true })
        }
      ]
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document['schemaVersion']).toBe(2)
    expect(result.document['addedInV2']).toBe(true)
    expect(result.document['documentId']).toBe((document as unknown as Record<string, unknown>)['documentId'])
    expect(result.notes[0]).toContain('v1→v2')
  })

  it('缺迁移器 → 明确失败（不"尽力解析"）', () => {
    const { document } = createQuadFixture()
    const result = migrateDocument(document, { targetVersion: 3, steps: [] })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('E_SCHEMA_MIGRATION_MISSING')
  })

  it('文件版本高于程序 → E_SCHEMA_TOO_NEW', () => {
    const { document } = createQuadFixture()
    const newer = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    newer['schemaVersion'] = 5
    const result = migrateDocument(newer, { targetVersion: 2 })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('E_SCHEMA_TOO_NEW')
  })

  it('迁移器偷改 documentId → 判失败', () => {
    const { document } = createQuadFixture()
    const result = migrateDocument(document, {
      targetVersion: 2,
      steps: [{ from: 1, note: '坏迁移', migrate: (input) => ({ ...input, documentId: 'doc_changed' }) }]
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('E_SCHEMA_MIGRATION_FAILED')
    expect(result.message).toContain('documentId')
  })
})

describe('结构校验的分级', () => {
  it('未知部件类型只告警（权威判定在 contracts），不阻断打开', () => {
    const { document, ids } = createQuadFixture()
    const modified = JSON.parse(JSON.stringify(document)) as Record<string, unknown>
    const components = modified['components'] as Record<string, Record<string, unknown>>
    ;(components[ids.motor] as Record<string, unknown>)['type'] = 'unknown_family'
    const result = validateDesignDocument(modified)
    expect(result.ok).toBe(true)
    expect(result.issues.some((issue) => issue.code === 'W_SCHEMA_COMPONENT_TYPE')).toBe(true)
  })

  it('机身自定义 sections 不套用翼面 stationSpan；翼面错误仍被定位', () => {
    // Arrange
    const { document, ids } = createQuadFixture()
    const modified = JSON.parse(JSON.stringify(document)) as Record<string, any>
    modified.components[ids.body].params.sections = [
      { station: 0, width: 100, height: 80, family: 'custom', customLoop: [[-1, -1], [1, -1], [0, 1]] },
      { station: 1, width: 80, height: 60, family: 'custom', customLoop: [[-1, -1], [1, -1], [0, 1]] },
    ]
    // Act
    const bodyResult = validateDesignDocument(modified)
    // Assert
    expect(bodyResult.issues.filter(issue => issue.message.includes('stationSpan'))).toEqual([])
    expect(bodyResult.ok).toBe(true)
    // Act: 真正的翼面仍执行 stationSpan 严格递增检查
    modified.components.wing_test = {
      id: 'wing_test', type: 'wing', name: '测试翼面', parentId: null, order: 0,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: { wingMode: 'sections', airfoilId: '', incidenceDeg: 0, sections: [{ stationSpan: 10 }, { stationSpan: 0 }] },
      paramSources: {},
    }
    modified.rootOrder.push('wing_test')
    const wingResult = validateDesignDocument(modified)
    // Assert
    expect(wingResult.ok).toBe(false)
    expect(wingResult.issues.some(issue => issue.code === 'E_SCHEMA_WING_SECTION' && issue.path.includes('stationSpan'))).toBe(true)
  })
})
