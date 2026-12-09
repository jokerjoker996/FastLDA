import { describe, expect, it } from 'vitest'
import {
  createAiPolicy, createAiService, createDefaultCommandCatalog, createFakeSecretBackend,
  createMemoryConfigFile, createMemorySecretFiles, createModelClient, createProviderStore,
  createSafeLogger, createSecretManager,
} from '../src/index'
import type { HarnessToolContext, ToolDefinition, ToolExecution, ToolRegistry, ToolSchema } from '../src/index'
import {
  createFakeClock, createFakeGateway, createFakeIds, createFakeLookup, createScriptedFetch,
  createSelectiveTimers, silentLogger,
} from './helpers'

function toolCall(id: string, name: string, args: Record<string, unknown>) {
  return {
    choices: [{
      message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
      finish_reason: 'tool_calls',
    }],
  }
}

function rawToolCall(id: string, name: string, args: string, finishReason: 'length' | 'stop') {
  return {
    choices: [{
      message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: args } }] },
      finish_reason: finishReason,
    }],
  }
}

async function serviceWith(fetchImpl: ReturnType<typeof createScriptedFetch>, tools: ToolRegistry) {
  const clock = createFakeClock()
  const ids = createFakeIds()
  const providers = createProviderStore({ file: createMemoryConfigFile(), clock, ids, logger: silentLogger })
  const secrets = createSecretManager({ backend: createFakeSecretBackend(), files: createMemorySecretFiles(), logger: silentLogger })
  const lookup = createFakeLookup()
  const gateway = createFakeGateway()
  const policy = createAiPolicy()
  const service = createAiService({
    providers, secrets,
    client: createModelClient({ fetch: fetchImpl, clock, timers: createSelectiveTimers(), logger: silentLogger }),
    tools, catalog: createDefaultCommandCatalog(), lookup, gateway, policy, clock, ids,
    logger: createSafeLogger({ clock }), deferPreview: true,
  })
  const saved = await service.saveProvider({ name: 'candidate', baseUrl: '127.0.0.1:11434', model: 'step-5' })
  await service.updateProvider(saved.profile.id, { capabilities: { tools: 'verified', toolChoice: 'auto', jsonSchema: 'verified', vision: 'unsupported', streaming: 'unverified' } })
  return service
}

function candidateTools(): ToolRegistry {
  const definitions: ToolDefinition[] = [
    { name: 'design.preview_parametric_edit', permission: 'W1', description: '预览参数编辑', fields: [] },
    { name: 'design.finalize_candidate', permission: 'W1', description: '定稿候选', fields: [] },
  ]
  let previews = 0
  return {
    definitions: () => definitions,
    schemas: (_context?: HarnessToolContext): ToolSchema[] => definitions.map(definition => ({
      type: 'function', function: { name: definition.name, description: definition.description, parameters: { type: 'object', properties: {} } },
    })),
    execute: async (_caller, name): Promise<ToolExecution> => {
      if (name === 'design.preview_parametric_edit') {
        previews += 1
        return { ok: true, result: { candidateId: `cand_${previews}`, status: previews === 1 ? 'needs_repair' : 'ready_for_user' } }
      }
      if (name === 'design.finalize_candidate') {
        return { ok: true, result: {
          intent: '旋翼直径候选已验证',
          preview: { previewId: 'pv_candidate', baseRevision: 0, commands: [], warnings: [], diff: [] },
        } }
      }
      return { ok: false, code: 'E_UNKNOWN_TOOL', message: name }
    },
    permissionOf: name => definitions.find(item => item.name === name)?.permission ?? null,
  }
}

describe('参数候选工具闭环 · AAA', () => {
  it('AAA: 预览结果回灌后可修复，finalize 才结束且 repairAttempts 正确', async () => {
    // Arrange
    const raw = { schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters', items: [], acceptance: [] }
    const fetchImpl = createScriptedFetch([
      { body: toolCall('call_preview_1', 'design__preview_parametric_edit', raw) },
      { body: toolCall('call_preview_2', 'design__preview_parametric_edit', raw) },
      { body: toolCall('call_finalize', 'design__finalize_candidate', { candidateId: 'cand_2' }) },
    ])
    const service = await serviceWith(fetchImpl, candidateTools())
    // Act
    const result = await service.runTurn({ text: '修改旋翼直径并验证', mode: 'approval', sessionId: 'candidate', history: [] })
    // Assert
    expect(result.ok).toBe(true)
    expect(result.previewId).toBe('pv_candidate')
    expect(result.repairAttemptsUsed).toBe(1)
    expect(fetchImpl.requests).toHaveLength(3)
  })

  it('AAA: finish_reason=length 在命令解析前硬停止，不产生预览', async () => {
    // Arrange
    const fetchImpl = createScriptedFetch([
      { body: { choices: [{ message: { role: 'assistant', content: '{"schema":"fastlda.ai-plan/v1"' }, finish_reason: 'length' }] } },
    ])
    const service = await serviceWith(fetchImpl, candidateTools())
    // Act
    const result = await service.runTurn({ text: '修改旋翼直径', mode: 'approval', sessionId: 'truncated', history: [] })
    // Assert
    expect(result.ok).toBe(false)
    expect(result.degraded?.code).toBe('AI_E_OUTPUT_TRUNCATED')
    expect(result.degraded?.message).toContain('max_tokens=65536')
    expect(result.degraded?.message).toContain('不是上下文窗口或几何尺寸限制')
    expect(fetchImpl.requests[0]?.body.max_tokens).toBe(65_536)
    expect(result.previewId).toBeUndefined()
    expect(fetchImpl.requests).toHaveLength(1)
  })

  it('AAA: 工具参数截断后续写合并，JSON 完整才允许执行与定稿', async () => {
    // Arrange
    const raw = { schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters', items: [], acceptance: [] }
    const text = JSON.stringify(raw)
    const split = text.length - 12
    const fetchImpl = createScriptedFetch([
      { body: rawToolCall('call_preview', 'design__preview_parametric_edit', text.slice(0, split), 'length') },
      { body: rawToolCall('call_preview', 'design__preview_parametric_edit', text.slice(split), 'stop') },
      { body: toolCall('call_finalize', 'design__finalize_candidate', { candidateId: 'cand_1' }) },
    ])
    const service = await serviceWith(fetchImpl, candidateTools())
    // Act
    const result = await service.runTurn({ text: '修改旋翼直径', mode: 'approval', sessionId: 'tool-continuation', history: [] })
    // Assert
    expect(result.ok, JSON.stringify(result.degraded)).toBe(true)
    expect(result.previewId).toBe('pv_candidate')
    expect(fetchImpl.requests).toHaveLength(3)
    const messages = fetchImpl.requests[1]?.body.messages as { content: string }[]
    expect(messages.at(-1)?.content).toContain('剩余部分')
    expect(fetchImpl.requests.every(request => request.body.max_tokens === 65_536)).toBe(true)
  })

  it('AAA: 第五次候选预览被预算拦截并保留修复次数与诊断', async () => {
    // Arrange
    const raw = { schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters', items: [], acceptance: [] }
    const fetchImpl = createScriptedFetch([
      ...Array.from({ length: 5 }, (_, index) => ({ body: toolCall(`call_preview_${index + 1}`, 'design__preview_parametric_edit', raw) })),
      { body: { choices: [{ message: { role: 'assistant', content: '预算内仍未通过，停止修改' }, finish_reason: 'stop' }] } },
    ])
    const service = await serviceWith(fetchImpl, candidateTools())
    // Act
    const result = await service.runTurn({ text: '反复修改旋翼直径', mode: 'approval', sessionId: 'budget', history: [] })
    // Assert
    expect(result.ok).toBe(true)
    expect(result.assistantText).toContain('停止修改')
    expect(result.repairAttemptsUsed).toBe(4)
    expect(fetchImpl.requests).toHaveLength(6)
    const finalMessages = (fetchImpl.requests[5]!.body as { messages: { content?: unknown }[] }).messages
    expect(finalMessages.some(message => typeof message.content === 'string' && message.content.includes('候选修复预算'))).toBe(true)
  })
})
