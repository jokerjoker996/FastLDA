import { describe, expect, it } from 'vitest'
import { AiError, generateDesignTree, type ChatCompletionResult, type DesignTreeChatRequest } from '../src/index'

const valid = {
  schema: 'fastlda.design-tree-gen/v1', name: '离线候选',
  roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600, width: 200, height: 100 } }],
  acceptance: [{ check: 'component_count', type: 'body', equals: 1 }],
}
function response(content: string): ChatCompletionResult {
  return { content, toolCalls: [], finishReason: 'stop', status: 200, latencyMs: 1, usage: { promptTokens: 1, completionTokens: 1, cachedTokens: null }, requestShape: { sentTools: false, sentToolChoice: 'none', sentJsonSchema: false, sentImage: false } }
}
function input(chat: (request: DesignTreeChatRequest) => Promise<ChatCompletionResult>, repairAttempts = 1) {
  return { chat, messages: [], sessionId: 'offline-session', appVersion: '1.0.0-test', baseRevision: 0, repairAttempts }
}

describe('LLM 生成树模型通道 · AAA', () => {
  it('AAA: 未知参数只修复一次，修复后重新编译并执行真实几何干跑', async () => {
    // Arrange
    const requests: DesignTreeChatRequest[] = []
    const bad = structuredClone(valid) as { roots: { params: Record<string, unknown> }[] }
    bad.roots[0]!.params.unknownLength = 1
    // Act
    const result = await generateDesignTree(input(async request => {
      requests.push(request)
      return response(JSON.stringify(requests.length === 1 ? bad : valid))
    }))
    // Assert
    expect(result.ok).toBe(true)
    expect(result.repairAttemptsUsed).toBe(1)
    expect(JSON.parse(result.candidateText)).toEqual(valid)
    expect(requests).toHaveLength(2)
    expect(requests[0]?.responseFormat?.name).toBe('fastlda_design_tree_gen')
    expect(requests[0]?.responseFormat?.schema).toMatchObject({ additionalProperties: false })
    expect(requests[0]?.responseFormat?.strict).toBe(true)
    expect(requests[1]?.responseFormat?.strict).toBe(true)
    const repair = requests[1]?.messages.at(-1)?.content
    expect(typeof repair).toBe('string')
    expect(repair).toContain('PARAM_UNKNOWN')
    expect(repair).toContain('roots[0].params.unknownLength')
    expect(repair).toContain('repairSchemaVersion')
  })

  it('AAA: 服务端拒绝 JSON Schema 时回退 json_object，本地权威校验不放宽', async () => {
    // Arrange
    const requests: DesignTreeChatRequest[] = []
    // Act
    const result = await generateDesignTree(input(async request => {
      requests.push(request)
      if (request.responseFormat?.type !== 'json_object') throw new AiError('AI_E_CAPABILITY_MISSING', '不支持 json_schema', { hintKey: 'help.ai.capability.jsonSchema' })
      return response(`说明文字\n\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``)
    }))
    // Assert
    expect(result.ok).toBe(true)
    expect(requests).toHaveLength(2)
    expect(requests[0]?.responseFormat?.strict).toBe(true)
    expect(requests[1]?.responseFormat).toMatchObject({ type: 'json_object', strict: false })
    expect(result.repairAttemptsUsed).toBe(0)
  })

  it('AAA: 整机尺寸修复反馈包含目标与实测，不允许删除用户验收', async () => {
    // Arrange
    const requests: DesignTreeChatRequest[] = []
    const invalid = structuredClone(valid) as Omit<typeof valid, 'acceptance'> & { acceptance: unknown[] }
    invalid.acceptance = [{ check: 'assembly_bbox_size', equals: [500, 200, 100] }]
    const intermediate = structuredClone(invalid)
    intermediate.roots[0]!.params.length = 400
    const corrected = structuredClone(invalid)
    corrected.roots[0]!.params.length = 500
    // Act
    const result = await generateDesignTree(input(async request => {
      requests.push({ ...request, messages: request.messages.map(message => ({ ...message })) })
      return response(JSON.stringify(requests.length === 1 ? invalid : requests.length === 2 ? intermediate : corrected))
    }, 4))
    // Assert
    expect(result.ok, JSON.stringify(result.issues)).toBe(true)
    expect(result.repairAttemptsUsed).toBe(2)
    expect(requests).toHaveLength(3)
    const repair = requests[1]?.messages.at(-1)?.content ?? ''
    expect(repair).toContain('目标=[500,200,100]')
    expect(repair).toContain('实测=[600,200,100]')
    expect(repair).toContain('保留用户明确要求的验收条件')
    expect(JSON.parse(result.candidateText).acceptance).toEqual(invalid.acceptance)
  })

  it('AAA: 非能力缺失错误原样抛出，不借回退吞错', async () => {
    const failure = new AiError('AI_E_AUTH', '密钥无效')
    await expect(generateDesignTree(input(async () => { throw failure }))).rejects.toBe(failure)
  })

  it('AAA: 修复仍非法或需求失败时不产生可通过候选', async () => {
    // Arrange
    const bad = { ...structuredClone(valid), roots: [] }
    let calls = 0
    // Act
    const result = await generateDesignTree(input(async () => { calls += 1; return response(JSON.stringify(bad)) }, 99))
    // Assert: 连续返修仍有明确上限，不将无效候选当作成功
    expect(result.ok).toBe(false)
    expect(result.repairAttemptsUsed).toBe(4)
    expect(calls).toBe(5)
    expect(result.issues[0]?.code).toBe('E_REQUIREMENT_FAILED')
    expect(result.issues[0]?.message).toContain('acceptance[0]')
  })
})
