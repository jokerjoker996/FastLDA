import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../src/util/canonical-json'
import { compileDesignTreeGen, validateDesignCandidate } from '../src/index'

function candidate(twoRotors = false) {
  const rotor = (ref: string, x: number) => ({
    ref, type: 'rot', geometry: { templateId: 'fastlda.rot.prop' },
    params: { diameter: 300, bladeCount: 3, spinDir: 'ccw', display: 'blades' },
    frame: { position: [x, 0, 100], rotationDeg: [0, 0, 0] }, children: [],
  })
  return {
    schema: 'fastlda.design-tree-gen/v1', name: '干跑候选',
    roots: [{
      ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' },
      params: { length: 600, width: 200, height: 100 }, frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      children: twoRotors ? [rotor('left', -200), rotor('right', 200)] : [rotor('rotor', 400)],
    }],
    acceptance: twoRotors ? [{ check: 'rotor_clearance', minGap: 10 }] : [
      { check: 'component_count', type: 'rot', equals: 1 },
      { check: 'param_equals', ref: 'rotor', param: 'diameter', equals: 300 },
      { check: 'param_range', ref: 'rotor', param: 'bladeCount', min: 2, max: 4 },
      { check: 'position_equals', ref: 'rotor', equals: [400, 0, 100] },
      { check: 'bbox_size', ref: 'body', equals: [600, 200, 100] },
    ],
  }
}

describe('候选几何与需求干跑 · AAA', () => {
  it('AAA: 结构、几何和实际属性检查分别通过，不改候选文档', () => {
    // Arrange
    const compiled = compileDesignTreeGen(candidate(), { seed: 'candidate-ok', appVersion: 'test' })
    const before = canonicalJson(compiled.document)
    // Act
    const result = validateDesignCandidate(compiled.document!, { acceptance: candidate().acceptance, idMap: compiled.idMap })
    // Assert
    expect(result.ok).toBe(true)
    expect(result.structureStatus).toBe('pass')
    expect(result.geometryStatus).toBe('pass')
    expect(result.requirementsStatus).toBe('pass')
    expect(result.checks.every(check => check.status === 'pass')).toBe(true)
    expect(result.measurements[compiled.idMap.rotor!]?.tipPathRadiusMm).toBe(150)
    expect(canonicalJson(compiled.document)).toBe(before)
    expect(result.contentHash).toMatch(/^sha256:/)
  })

  it('AAA: 整机世界包围盒与 equals/value 兼容都可确定验收', () => {
    // Arrange
    const generated = candidate()
    generated.roots[0]!.frame = { position: [10, 20, 30], rotationDeg: [0, 0, 0] }
    generated.roots[0]!.children = []
    const compiled = compileDesignTreeGen(generated, { seed: 'assembly-bbox', appVersion: 'test' })
    const acceptance = [
      { check: 'component_count', value: 1 },
      { check: 'param_equals', ref: 'body', param: 'length', value: 600 },
      { check: 'assembly_bbox_size', equals: [600, 200, 100] },
    ]
    // Act
    const accepted = validateDesignCandidate(compiled.document!, { acceptance, idMap: compiled.idMap })
    const rejected = validateDesignCandidate(compiled.document!, { acceptance: [{ check: 'assembly_bbox_size', equals: [1, 1, 1] }], idMap: compiled.idMap })
    // Assert
    expect(accepted.ok, JSON.stringify(accepted.checks)).toBe(true)
    expect(accepted.checks.find(check => check.check === 'assembly_bbox_size')?.actual).toEqual([600, 200, 100])
    expect(rejected.ok).toBe(false)
    expect(rejected.checks[0]?.details).toMatchObject({ min: [-290, -80, -20], max: [310, 120, 80] })
    expect(rejected.checks[0]?.details?.parts).toHaveLength(1)
    expect(rejected.checks[0]?.details?.parts[0]).toMatchObject({ ref: 'body', min: [-290, -80, -20], max: [310, 120, 80] })
  })

  it('AAA: 桨盘干涉使用真实世界位置和半径，失败可定位', () => {
    // Arrange
    const valid = compileDesignTreeGen(candidate(true), { seed: 'clearance', appVersion: 'test' })
    const accepted = validateDesignCandidate(valid.document!, { acceptance: candidate(true).acceptance, idMap: valid.idMap })
    const overlap = compileDesignTreeGen(candidate(true), { seed: 'overlap', appVersion: 'test' })
    overlap.document!.components[overlap.idMap.right!]!.frame.position = [100, 0, 100]
    // Act
    const rejected = validateDesignCandidate(overlap.document!, { acceptance: candidate(true).acceptance, idMap: overlap.idMap })
    // Assert
    expect(accepted.requirementsStatus).toBe('pass')
    expect(accepted.checks[0]?.actual).toMatchObject({ gap: 100 })
    expect(rejected.requirementsStatus).toBe('failed')
    expect(rejected.ok).toBe(false)
    expect(rejected.checks[0]?.path).toBe('acceptance[0]')
  })

  it('AAA: 严格模式提升自动夹紧为错误，交互模式保留修正警告', () => {
    // Arrange
    const compiled = compileDesignTreeGen(candidate(), { seed: 'strict', appVersion: 'test' })
    compiled.document!.components[compiled.idMap.rotor!]!.params.diameter = 999999
    // Act
    const strict = validateDesignCandidate(compiled.document!, { validationMode: 'strict', idMap: compiled.idMap })
    const interactive = validateDesignCandidate(compiled.document!, { validationMode: 'interactive', idMap: compiled.idMap })
    // Assert
    expect(strict.issues.find(issue => issue.code === 'PARAM_OUT_OF_RANGE')?.severity).toBe('error')
    expect(strict.ok).toBe(false)
    expect(interactive.issues.find(issue => issue.code === 'PARAM_OUT_OF_RANGE')?.severity).toBe('warning')
    expect(interactive.ok).toBe(true)
    expect(compiled.document!.components[compiled.idMap.rotor!]!.params.diameter).toBe(999999)
  })

  it('AAA: 取消后不改正式候选，未知需求不默认通过', () => {
    // Arrange
    const compiled = compileDesignTreeGen(candidate(), { seed: 'cancel', appVersion: 'test' })
    const before = canonicalJson(compiled.document)
    // Act
    const cancelled = validateDesignCandidate(compiled.document!, { signal: { aborted: true }, idMap: compiled.idMap })
    const unknown = validateDesignCandidate(compiled.document!, { acceptance: [{ check: 'invented_check' }], idMap: compiled.idMap })
    // Assert
    expect(cancelled.geometryStatus).toBe('cancelled')
    expect(cancelled.issues.map(issue => issue.code)).toContain('E_CANCELLED')
    expect(canonicalJson(compiled.document)).toBe(before)
    expect(unknown.ok).toBe(false)
    expect(unknown.checks[0]?.status).toBe('failed')
  })

  it('AAA: 核心结构失败时几何和需求明确跳过，不伪装成功', () => {
    // Arrange
    const compiled = compileDesignTreeGen(candidate(), { seed: 'bad-core', appVersion: 'test' })
    compiled.document!.components[compiled.idMap.body!]!.frame.position = [0, Number.NaN, 0]
    // Act
    const result = validateDesignCandidate(compiled.document!, { acceptance: [{ check: 'component_count', equals: 3 }], idMap: compiled.idMap })
    // Assert
    expect(result.ok).toBe(false)
    expect(result.structureStatus).toBe('failed')
    expect(result.geometryStatus).toBe('skipped')
    expect(result.requirementsStatus).toBe('skipped')
    expect(result.issues[0]?.message).toBeTruthy()
  })
})
