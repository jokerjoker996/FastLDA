import { describe, expect, it } from 'vitest'
import { parseLlmDesignText, sha256Digest, tryParseLlmDesignText } from '../src/index'

const tree = {
  schema: 'fastlda.design-tree-gen/v1',
  name: '四旋翼“测试”',
  roots: [{ ref: 'body', type: 'body', params: { length: 300 }, children: [] }],
}

function failure(text: string, options: Parameters<typeof parseLlmDesignText>[1] = {}) {
  const result = tryParseLlmDesignText(text, options)
  if (result.ok) throw new Error('预期解析失败，但实际成功')
  return result.error
}

describe('LLM 文本严格解析 · AAA', () => {
  it('AAA: 原始 JSON、Markdown 围栏和说明文字进入同一解析器', () => {
    // Arrange
    const note = '括号 { } 与转义 \\ "，以及中文都不应干扰提取'
    const raw = JSON.stringify({ ...tree, note }, null, 2)
    const wrapped = `下面是设计候选：\n\`\`\`json\n${raw}\n\`\`\`\n请先预览。`
    // Act
    const direct = parseLlmDesignText(raw)
    const extracted = parseLlmDesignText(wrapped)
    // Assert
    expect(extracted.value).toEqual({ ...tree, note })
    expect(extracted.schema).toBe('fastlda.design-tree-gen/v1')
    expect(extracted.sourceHash).toBe(sha256Digest(wrapped))
    expect(extracted.sourceHash).not.toBe(sha256Digest(raw))
    expect(extracted.sourceBytes).toBeGreaterThan(raw.length)
  })

  it('AAA: 多根对象必须拒绝，不得任选其中一个', () => {
    // Arrange
    const input = `候选 A：${JSON.stringify(tree)}\n候选 B：${JSON.stringify(tree)}`
    // Act / Assert
    const error = failure(input)
    expect(error.code).toBe('E_LLM_MULTIPLE_JSON')
    expect(error.path).toBe('$')
    expect(error.offset).toBeGreaterThan(0)
  })

  it('AAA: 重复键包括转义同义键均拒绝，不能后值覆盖前值', () => {
    // Arrange / Act / Assert
    for (const input of [
      '{"schema":"fastlda.design-tree-gen/v1","schema":"fastlda.design-tree/v1"}',
      '{"schema":"fastlda.design-tree-gen/v1","roots":[],"r\\u006fots":[{}]}',
    ]) {
      const error = failure(input)
      expect(error.code).toBe('E_JSON_DUPLICATE_KEY')
      expect(error.message).toContain('不允许后值覆盖前值')
    }
  })

  it('AAA: 非法 JSON 和流式半截输入保留错误类型与位置', () => {
    // Arrange / Act / Assert
    expect(failure('{"schema":"fastlda.design-tree-gen/v1","roots":[],}').code).toBe('E_JSON_PARSE')
    expect(failure("{'schema':'fastlda.design-tree-gen/v1'}").code).toBe('E_JSON_PARSE')
    const incomplete = failure('```json\n{"schema":"fastlda.design-tree-gen/v1","roots":[{"ref":"body"}')
    expect(incomplete.code).toBe('E_JSON_INCOMPLETE')
    expect(incomplete.line).toBeGreaterThan(1)
    expect(failure('').code).toBe('E_LLM_EMPTY')
  })

  it('AAA: 文本、节点、深度和数组上限均有独立错误码', () => {
    // Arrange / Act / Assert
    expect(failure(JSON.stringify(tree), { maxBytes: 10 }).code).toBe('E_LLM_TEXT_TOO_LARGE')
    expect(failure(JSON.stringify(tree), { maxNodes: 2 }).code).toBe('E_LLM_TOO_MANY_NODES')
    expect(failure(JSON.stringify(tree), { maxDepth: 2 }).code).toBe('E_LLM_TOO_DEEP')
    expect(failure('{"schema":"fastlda.design-tree-gen/v1","roots":[{},{}]}', { maxArrayLength: 1 }).code).toBe('E_LLM_ARRAY_TOO_LARGE')
  })

  it('AAA: 多部件装配的 JSON 标量节点不与 512 部件上限混淆', () => {
    const assembly = {
      ...tree,
      roots: [{
        ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' },
        frame: { position: [0, 0, 0] }, params: { length: 600, width: 200, height: 100 },
        children: Array.from({ length: 8 }, (_, arm) => ({
          ref: `arm${arm}`, type: 'arm', geometry: { templateId: 'fastlda.arm' },
          frame: { position: [arm * 10, 0, 0], rotationDeg: [0, 0, 0] },
          params: { root: [0, 0, 0], tip: [100, 0, 0], diameter: 20, taper: 0.8 },
          children: [{
            ref: `duct${arm}`, type: 'duct', geometry: { templateId: 'fastlda.duct' },
            frame: { position: [100, 0, 0], rotationDeg: [0, 0, 0] },
            children: [0, 1].map(rotor => ({
              ref: `rot${arm}_${rotor}`, type: 'rot', geometry: { templateId: 'fastlda.rot.prop' },
              frame: { position: [0, 0, rotor * 100], rotationDeg: [0, 0, 0] },
              params: { diameter: 300, bladeCount: 2, spinDir: 'ccw', display: 'blades', hubDiameter: 40, hubHeight: 20 },
            })),
          }],
        })),
      }],
    }
    const text = JSON.stringify(assembly, null, 2)
    const result = parseLlmDesignText(text)
    expect(result.schema).toBe('fastlda.design-tree-gen/v1')
    expect((result.value as typeof assembly).roots[0]!.children).toHaveLength(8)
    expect(failure(text, { maxNodes: 512 }).code).toBe('E_LLM_TOO_MANY_NODES')
  })

  it('AAA: schema 模式不匹配时不进入后续编译', () => {
    // Arrange / Act / Assert
    const mismatch = failure(JSON.stringify(tree), { mode: 'design-tree' })
    expect(mismatch.code).toBe('E_SCHEMA')
    expect(mismatch.path).toBe('schema')
    expect(mismatch.message).toContain('fastlda.design-tree/v1')
    expect(failure('{"schema":"other/v1"}').code).toBe('E_SCHEMA')
  })

  it('AAA: tryParse 返回可机读错误，不隐藏行列或原始路径', () => {
    // Arrange
    const input = '{\n  "schema": "fastlda.design-tree-gen/v1",\n  "roots": [true, false,]\n}'
    // Act
    const result = tryParseLlmDesignText(input)
    // Assert
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: 'E_JSON_PARSE', line: 3 })
      expect(result.error.column).toBeGreaterThan(1)
      expect(result.error.offset).toBeGreaterThan(0)
    }
  })
})
