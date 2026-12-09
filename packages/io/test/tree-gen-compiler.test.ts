import { describe, expect, it } from 'vitest'
import { isValidComponentId, type DesignTreeCompileContext } from '@fastlda/contracts'
import { generatePart } from '@fastlda/geometry'
import {
  canonicalJson,
  compileDesignTreeGen,
  createDesignTreeGenSchema,
  DESIGN_TREE_COMPILER_VERSION,
  parseLlmDesignText,
} from '../src/index'

const context: DesignTreeCompileContext = { seed: 'task-0001', appVersion: '1.0.0-test', createdAtMs: 0 }
const candidate = {
  schema: 'fastlda.design-tree-gen/v1', name: '生成式 X 样例',
  roots: [{
    ref: 'body', type: 'body', name: '机身',
    geometry: { templateId: 'fastlda.body' },
    params: { length: 600, width: 200, height: 100 },
    frame: { position: [0, 0, 50], rotationDeg: [0, 0, 0] },
    children: [{
      ref: 'arm', type: 'arm', geometry: { templateId: 'fastlda.arm' },
      params: { root: [0, 0, 0], tip: [300, 0, 0], section: 'round', diameter: 20, taper: 0.8 },
      frame: { position: [100, 0, 0], rotationDeg: [0, 0, 0] },
      children: [{
        ref: 'rotor', type: 'rot', geometry: { templateId: 'fastlda.rot.prop' },
        params: { diameter: 300, bladeCount: 3, spinDir: 'ccw', display: 'blades' },
        frame: { position: [400, 0, 100], rotationDeg: [0, 0, 0] }, children: [],
      }],
    }],
  }],
  relations: [], links: [], globals: {},
  acceptance: [{ check: 'component_count', type: 'rot', equals: 1 }],
}

describe('LLM 生成树编译器 · AAA', () => {
  it('AAA: 短 ref 物化为合法 ID，默认版本和参数有报告，所有部件可生成网格', () => {
    // Arrange / Act
    const result = compileDesignTreeGen(candidate, context)
    // Assert
    expect(result.ok).toBe(true)
    expect(result.issues.filter(issue => issue.severity === 'error')).toEqual([])
    expect(result.componentCount).toBe(3)
    expect(Object.keys(result.idMap)).toEqual(['body', 'arm', 'rotor'])
    expect(result.schemaHash).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(result.compilerVersion).toBe(DESIGN_TREE_COMPILER_VERSION)
    expect(result.defaultsApplied.some(item => item.path.endsWith('geometry.generatorVersion'))).toBe(true)
    expect(result.defaultsApplied.some(item => item.path.endsWith('params.pitch'))).toBe(true)
    for (const ref of ['body', 'arm', 'rotor']) {
      const id = result.idMap[ref]!
      const type = ref === 'rotor' ? 'rot' : ref
      expect(isValidComponentId(id, type as never)).toBe(true)
    }
    for (const component of Object.values(result.document!.components)) {
      const generated = generatePart({ templateId: component.geometry!.templateId, params: component.params })
      expect(generated.metrics.triCount).toBeGreaterThan(0)
      expect(generated.metrics.watertight).toBe(true)
    }
    expect(result.document?.revision).toBe(0)
    expect(result.document?.meta.createdAtMs).toBe(0)
  })

  it('AAA: 同 seed 与版本逐字节一致，不同 seed 的正式 ID 可区分', () => {
    // Arrange / Act
    const first = compileDesignTreeGen(candidate, context)
    const second = compileDesignTreeGen(candidate, context)
    const different = compileDesignTreeGen(candidate, { ...context, seed: 'task-0002' })
    // Assert
    expect(canonicalJson(first)).toBe(canonicalJson(second))
    expect(first.contentHash).toBe(second.contentHash)
    expect(first.idMap.body).not.toBe(different.idMap.body)
    expect(first.document?.documentId).not.toBe(different.document?.documentId)
    expect(first.document?.documentId).toMatch(/^doc_[0-9A-Z]{26}$/)
  })

  it('AAA: 未知参数、越界和非法枚举给路径与修复提示，不静默夹紧', () => {
    // Arrange
    const bad = structuredClone(candidate)
    const rotor = bad.roots[0]!.children[0]!.children[0]!
    Object.assign(rotor.params, { unknownField: 1, diameter: 999999, spinDir: 'sideways' })
    // Act
    const result = compileDesignTreeGen(bad, context)
    // Assert
    expect(result.ok).toBe(false)
    expect(result.document).toBeNull()
    for (const code of ['PARAM_UNKNOWN', 'PARAM_OUT_OF_RANGE', 'PARAM_TYPE_MISMATCH']) {
      const issue = result.issues.find(item => item.code === code)
      expect(issue?.path).toContain('roots[0].children[0].children[0].params')
      expect(issue?.repairHint).toBeTruthy()
      expect(issue?.refs).toMatchObject({ ref: 'rotor', templateId: 'fastlda.rot.prop' })
    }
  })

  it('AAA: 重复 ref、未知链接与宿主字段伪造均在提交前拒绝', () => {
    // Arrange
    const duplicate = structuredClone(candidate)
    duplicate.roots[0]!.children[0]!.children[0]!.ref = 'body'
    const dangling = structuredClone(candidate)
    Object.assign(dangling, { links: [{ ref: 'link', from: { ref: 'missing', param: 'diameter' }, to: { ref: 'rotor', param: 'diameter' } }] })
    const forged = { ...structuredClone(candidate), documentId: 'doc_fake', revision: 999 }
    // Act
    const duplicateResult = compileDesignTreeGen(duplicate, context)
    const danglingResult = compileDesignTreeGen(dangling, context)
    const forgedResult = compileDesignTreeGen(forged, context)
    // Assert
    expect(duplicateResult.issues.map(issue => issue.code)).toContain('E_REF_DUPLICATE')
    expect(danglingResult.issues.map(issue => issue.code)).toContain('E_REF_UNKNOWN')
    expect(forgedResult.issues.filter(issue => issue.code === 'E_SCHEMA_UNKNOWN_FIELD')).toHaveLength(2)
    expect(duplicateResult.document).toBeNull()
    expect(danglingResult.document).toBeNull()
    expect(forgedResult.document).toBeNull()
  })

  it('AAA: 部分 frame 按契约补全缺省位置和旋转并记录来源', () => {
    // Arrange
    const partial = structuredClone(candidate)
    Object.assign(partial.roots[0]!, { frame: { position: [1, 2, 3] } })
    Object.assign(partial.roots[0]!.children[0]!, { frame: { rotationDeg: [10, 20, 30] } })
    Object.assign(partial.roots[0]!.children[0]!.children[0]!, { frame: null })
    // Act
    const result = compileDesignTreeGen(partial, context)
    // Assert
    expect(result.ok).toBe(true)
    expect(result.document?.components[result.idMap.body!]?.frame).toMatchObject({ position: [1, 2, 3], rotationDeg: [0, 0, 0] })
    expect(result.document?.components[result.idMap.arm!]?.frame).toMatchObject({ position: [0, 0, 0], rotationDeg: [10, 20, 30] })
    expect(result.defaultsApplied.some(item => item.path.endsWith('frame.rotationDeg'))).toBe(true)
    expect(result.defaultsApplied.some(item => item.path.endsWith('frame.position'))).toBe(true)
  })

  it('AAA: schema 从模板元数据生成并带稳定哈希；文本解析保留原文哈希', () => {
    // Arrange
    const generated = createDesignTreeGenSchema()
    const text = `模型输出：\n\`\`\`json\n${JSON.stringify(candidate)}\n\`\`\``
    const parsed = parseLlmDesignText(text)
    // Act
    const result = compileDesignTreeGen(parsed.value, { ...context, sourceHash: parsed.sourceHash })
    // Assert
    expect(generated.schemaHash).toBe(createDesignTreeGenSchema().schemaHash)
    expect(generated.schemaHash).toMatch(/^sha256:/)
    expect(generated.templateVersions['fastlda.body']).toBe('1.0.0')
    expect(JSON.stringify(generated.schema)).toContain('"additionalProperties":false')
    expect(JSON.stringify(generated.schema)).toContain('"templateId"')
    expect(result.ok).toBe(true)
    expect(result.sourceHash).toBe(parsed.sourceHash)
    expect(result.contentHash).not.toBe(result.sourceHash)
  })

  it('AAA: 镜像关系和参数链接使用 ref，并正确物化 paramSources', () => {
    // Arrange
    const linked = structuredClone(candidate)
    Object.assign(linked, {
      globals: { diameter: 300 },
      relations: [{ ref: 'mirror', kind: 'mirror', members: ['arm', 'body'] }],
      links: [{ ref: 'diameter-link', from: { scope: 'global', key: 'diameter' }, to: { ref: 'rotor', param: 'diameter' } }],
    })
    // Act
    const result = compileDesignTreeGen(linked, context)
    // Assert
    expect(result.ok).toBe(true)
    const link = Object.values(result.document!.links)[0]!
    expect(link.from).toEqual({ scope: 'global', key: 'diameter' })
    expect(link.to).toMatchObject({ componentId: result.idMap.rotor, param: 'diameter' })
    const rotor = result.document!.components[result.idMap.rotor!]!
    expect(rotor.paramSources.diameter).toEqual({ kind: 'link', linkId: link.id })
  })
})
