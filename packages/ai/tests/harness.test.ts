import { describe, expect, it } from 'vitest'
import {
  createAiPolicy, createAiService, createDefaultCommandCatalog, createFakeSecretBackend,
  createMemoryConfigFile, createMemorySecretFiles, createModelClient, createProviderStore,
  createSafeLogger, createSecretManager, createToolRegistry, normalizeHistory,
} from '../src/index'
import {
  createFakeClock, createFakeGateway, createFakeIds, createFakeLookup, createScriptedFetch,
  createSelectiveTimers, silentLogger,
} from './helpers'

describe('Harness agent loop · AAA', () => {
  it('AAA: 第二轮保留 tool_calls 链，工具名使用服务兼容形式，历史与思考档位独立传递', async () => {
    // Arrange
    const fetchImpl = createScriptedFetch([
      { body: { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'design__get_state', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] } },
      { body: { choices: [{ message: { role: 'assistant', content: '读取完成' }, finish_reason: 'stop' }] } },
    ])
    const clock = createFakeClock()
    const ids = createFakeIds()
    const providers = createProviderStore({ file: createMemoryConfigFile(), clock, ids, logger: silentLogger })
    const secrets = createSecretManager({ backend: createFakeSecretBackend(), files: createMemorySecretFiles(), logger: silentLogger })
    const lookup = createFakeLookup()
    const gateway = createFakeGateway()
    const policy = createAiPolicy()
    const tools = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy })
    const service = createAiService({
      providers, secrets, client: createModelClient({ fetch: fetchImpl, clock, timers: createSelectiveTimers(), logger: silentLogger }),
      tools, catalog: createDefaultCommandCatalog(), lookup, gateway, policy, clock, ids,
      logger: createSafeLogger({ clock }), deferPreview: true,
    })
    const saved = await service.saveProvider({ name: 'tools', baseUrl: '127.0.0.1:11434', model: 'tool-model' })
    await service.updateProvider(saved.profile.id, { capabilities: { tools: 'verified', toolChoice: 'auto', jsonSchema: 'verified', vision: 'unsupported', streaming: 'unverified' } })
    // Act
    const result = await service.runTurn({
      text: '读取当前设计状态', mode: 'develop', sessionId: 's1', reasoningEffort: 'high',
      history: [{ role: 'user', content: '之前的问题' }, { role: 'assistant', content: '之前的回答' }],
    })
    // Assert
    expect(result.assistantText).toBe('读取完成')
    expect(fetchImpl.requests).toHaveLength(2)
    const first = fetchImpl.requests[0]!.body as { reasoning_effort: string; messages: Record<string, unknown>[]; tools: { function: { name: string } }[] }
    expect(first.reasoning_effort).toBe('high')
    expect(first.messages[1]).toEqual({ role: 'user', content: '之前的问题' })
    expect(first.messages[2]).toEqual({ role: 'assistant', content: '之前的回答' })
    expect(first.tools[0]!.function.name).not.toContain('.')
    const secondMessages = (fetchImpl.requests[1]!.body as { messages: Record<string, unknown>[] }).messages
    const assistant = secondMessages.find((message: Record<string, unknown>) => message.role === 'assistant' && Array.isArray(message.tool_calls))
    expect(assistant).toBeDefined()
    expect(secondMessages.some((message: Record<string, unknown>) => message.role === 'tool' && message.tool_call_id === 'call_1')).toBe(true)
  })

  it('AAA: 计划模式从 schema 层移除设计预览工具', () => {
    // Arrange
    const lookup = createFakeLookup()
    const gateway = createFakeGateway()
    const registry = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy: createAiPolicy() })
    // Act
    const names = registry.schemas({ mode: 'plan', sessionId: 's', aiRunId: 'r' }).map(item => item.function.name)
    // Assert
    expect(names).toContain('design.get_state')
    expect(names).not.toContain('design.preview_commands')
  })

  it('AAA: 历史被限制为结构化、有界消息', () => {
    // Arrange
    const history = Array.from({ length: 30 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, content: `message-${index}` }))
    // Act
    const normalized = normalizeHistory(history)
    // Assert
    expect(normalized.length).toBe(16)
    expect(normalized.at(-1)?.content).toBe('message-29')
    expect(normalized[0]?.content).toBe('message-14')
  })
})
