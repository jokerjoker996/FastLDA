import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileDesignTreeGen, designTreeToDocument, serializeDesignData, validateDesignCandidate } from '../src/index'

const fixture = resolve(import.meta.dirname, '../../../tests/fixtures/design-tree-gen/x-quad.json')
const candidate = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, unknown>
const context = { seed: 'golden-x-quad-v1', appVersion: '1.0.0-test', createdAtMs: 0 }

describe('多构型黄金样例 · AAA', () => {
  it('AAA: X 四旋翼完整解析、确定性编译、几何还原与严格树往返', () => {
    // Arrange / Act
    const first = compileDesignTreeGen(candidate, context)
    const second = compileDesignTreeGen(candidate, context)
    const validation = validateDesignCandidate(first.document!, { acceptance: first.acceptance, idMap: first.idMap, validationMode: 'strict' })
    // Assert
    expect(first.ok).toBe(true)
    expect(first.componentCount).toBe(9)
    expect(Object.keys(first.idMap)).toHaveLength(9)
    expect(serializeDesignData(first.document!, 'document-json').text).toBe(serializeDesignData(second.document!, 'document-json').text)
    expect(validation).toMatchObject({ ok: true, structureStatus: 'pass', geometryStatus: 'pass', requirementsStatus: 'pass', componentCount: 9 })
    expect(validation.checks.every(check => check.status === 'pass')).toBe(true)
    expect(Object.keys(validation.measurements)).toHaveLength(9)
    expect(Object.values(validation.measurements).every(part => part.triCount > 0 && part.watertight)).toBe(true)
    const clearance = validation.checks.find(check => check.check === 'rotor_clearance')
    expect(clearance?.actual).toMatchObject({ gap: expect.any(Number) })
    expect((clearance?.actual as { gap: number }).gap).toBeGreaterThan(50)
    const roundTrip = designTreeToDocument(JSON.parse(serializeDesignData(first.document!, 'tree-json').text))
    expect(roundTrip).toEqual(first.document)
  })

  it('AAA: 桨盘干涉产生失败证据，不能靠模型自报通过', () => {
    // Arrange
    const collision = structuredClone(candidate) as { roots: { children: { children: { frame: { position: number[] } }[] }[] }[] }
    for (const arm of collision.roots[0]!.children) arm.children[0]!.frame.position = [100, 0, 30]
    // Act
    const compiled = compileDesignTreeGen(collision, context)
    const validation = validateDesignCandidate(compiled.document!, { acceptance: compiled.acceptance, idMap: compiled.idMap, validationMode: 'strict' })
    // Assert
    expect(compiled.ok).toBe(true)
    expect(validation.ok).toBe(false)
    expect(validation.geometryStatus).toBe('pass')
    expect(validation.requirementsStatus).toBe('failed')
    expect(validation.checks.find(check => check.check === 'rotor_clearance')).toMatchObject({ status: 'failed', message: expect.stringContaining('间隙') })
  })

  it('AAA: 模板翼面与截面翼面使用同一放样器生成闭合真实网格', () => {
    // Arrange
    const wingTree = {
      schema: 'fastlda.design-tree-gen/v1', roots: [
        { ref: 'main', type: 'wing', geometry: { templateId: 'fastlda.wing.template' }, params: { span: 1000, rootChord: 300, tipChord: 180 } },
        { ref: 'tail', type: 'wing', role: 'h_tail', geometry: { templateId: 'fastlda.wing.sections' }, params: {
          airfoilId: '', incidenceDeg: 0,
          sections: [
            { sid: 'wsec_root', stationSpan: 0, chord: 150, leOffset: [0, 0, 0], twistDeg: 0 },
            { sid: 'wsec_tip', stationSpan: 350, chord: 100, leOffset: [-20, 0, 0], twistDeg: 0 },
          ],
        } },
      ],
    }
    // Act
    const compiled = compileDesignTreeGen(wingTree, context)
    if (!compiled.document) throw new Error(JSON.stringify(compiled.issues))
    const validation = validateDesignCandidate(compiled.document, { idMap: compiled.idMap, validationMode: 'strict' })
    // Assert
    expect(compiled.issues).toEqual([])
    expect(compiled.ok).toBe(true)
    expect(validation.issues).toEqual([])
    expect(validation.geometryStatus).toBe('pass')
    expect(Object.keys(validation.measurements)).toHaveLength(2)
    expect(Object.values(validation.measurements).every(part => part.triCount > 0 && part.watertight)).toBe(true)
  })
})
