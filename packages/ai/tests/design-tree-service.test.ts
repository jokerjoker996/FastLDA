import { describe, expect, it } from 'vitest'
import {
  createAiPolicy, createAiService, createDefaultCommandCatalog, createFakeSecretBackend,
  createMemoryConfigFile, createMemorySecretFiles, createModelClient, createProviderStore,
  createSafeLogger, createSecretManager, createToolRegistry,
} from '../src/index'
import {
  createFakeClock, createFakeDesign, createFakeGateway, createFakeIds, createFakeLookup,
  createScriptedFetch, createSelectiveTimers, silentLogger,
} from './helpers'

const tree = { schema: 'fastlda.design-tree-gen/v1', roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600, width: 200, height: 100 } }] }

describe('空文档生成树服务集成 · AAA', () => {
  it('AAA: 生成走 JSON Schema 与本地干跑，返回候选文本而非已提交预览', async () => {
    // Arrange
    const fetchImpl = createScriptedFetch([{ body: { choices: [{ message: { role: 'assistant', content: JSON.stringify(tree) }, finish_reason: 'stop' }] } }])
    const clock = createFakeClock()
    const ids = createFakeIds()
    const providers = createProviderStore({ file: createMemoryConfigFile(), clock, ids, logger: silentLogger })
    const secrets = createSecretManager({ backend: createFakeSecretBackend(), files: createMemorySecretFiles(), logger: silentLogger })
    const lookup = createFakeLookup(createFakeDesign({ revision: 0, components: [], selection: [] }))
    const gateway = createFakeGateway()
    const policy = createAiPolicy()
    const tools = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy })
    const service = createAiService({
      providers, secrets, client: createModelClient({ fetch: fetchImpl, clock, timers: createSelectiveTimers(), logger: silentLogger }),
      tools, catalog: createDefaultCommandCatalog(), lookup, gateway, policy, clock, ids,
      logger: createSafeLogger({ clock }), deferPreview: true, appVersion: '1.0.0-test',
    })
    const saved = await service.saveProvider({ name: 'offline', baseUrl: '127.0.0.1:11434', model: 'offline-model' })
    await service.updateProvider(saved.profile.id, { capabilities: { tools: 'verified', toolChoice: 'auto', jsonSchema: 'verified', vision: 'unsupported', streaming: 'unverified' } })
    // Act
    const result = await service.runTurn({ text: '创建一个参数化机身', mode: 'auto', sessionId: 'new-design' })
    // Assert
    expect(result.ok).toBe(true)
    expect(JSON.parse(result.candidateText!)).toEqual(tree)
    expect(result.previewId).toBeUndefined()
    expect(gateway.previews).toHaveLength(0)
    expect(gateway.applied).toHaveLength(0)
    expect(fetchImpl.requests).toHaveLength(1)
    expect(fetchImpl.requests[0]?.body.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'fastlda_design_tree_gen', strict: true } })
    expect(result.assistantText).toContain('请检查视口与报告后确认')
  })
})
