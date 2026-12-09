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
const treeText = JSON.stringify(tree)

async function stepService(script: { body: unknown }[]) {
  const clock = createFakeClock()
  const fetchImpl = createScriptedFetch(script)
  const providers = createProviderStore({ file: createMemoryConfigFile(), clock, ids: createFakeIds(), logger: silentLogger })
  const secrets = createSecretManager({ backend: createFakeSecretBackend(), files: createMemorySecretFiles(), logger: silentLogger })
  const lookup = createFakeLookup(createFakeDesign({ revision: 0, components: [], selection: [] }))
  const gateway = createFakeGateway()
  const policy = createAiPolicy()
  const tools = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy })
  const events: { type: string; message?: string }[] = []
  const service = createAiService({
    providers, secrets, client: createModelClient({ fetch: fetchImpl, clock, timers: createSelectiveTimers(), logger: silentLogger }),
    tools, catalog: createDefaultCommandCatalog(), lookup, gateway, policy, clock, ids: createFakeIds(),
    logger: createSafeLogger({ clock }), deferPreview: true, appVersion: 'test', onEvent: event => events.push(event),
  })
  const saved = await service.saveProvider({ name: 'step', baseUrl: 'https://example.invalid/v1', model: 'step-5' })
  await service.updateProvider(saved.profile.id, { capabilities: { tools: 'verified', toolChoice: 'auto', jsonSchema: 'verified', vision: 'unsupported', streaming: 'unsupported' } })
  return { service, fetchImpl, events }
}

function completion(content: string, finishReason: 'length' | 'stop') {
  return { body: { choices: [{ message: { role: 'assistant', content }, finish_reason: finishReason }] } }
}

describe('Step 超长结构化输出续写 · AAA', () => {
  it('AAA: 64K 截断后请求剩余文本，合并并通过完整本地校验', async () => {
    const split = treeText.length - 20
    const { service, fetchImpl, events } = await stepService([
      completion(treeText.slice(0, split), 'length'), completion(treeText.slice(split), 'stop'),
    ])
    const result = await service.runTurn({ text: '创建机身', mode: 'approval', sessionId: 'continue-ok' })
    expect(result.ok, JSON.stringify(result.degraded)).toBe(true)
    expect(result.candidateText).toBe(treeText)
    expect(fetchImpl.requests).toHaveLength(2)
    expect(fetchImpl.requests.every(request => request.body.max_tokens === 65_536)).toBe(true)
    const messages = fetchImpl.requests[1]?.body.messages as { content: string }[]
    expect(JSON.stringify(messages.at(-1))).toContain('剩余文本')
    expect(events.some(event => event.type === 'thought.summary' && event.message?.includes('续写'))).toBe(true)
  })

  it('AAA: 三次续写仍不完整时停止且不产生预览', async () => {
    const { service, fetchImpl } = await stepService(Array.from({ length: 4 }, () => completion('{"schema":"fastlda.design-tree-gen/v1"', 'length')))
    const result = await service.runTurn({ text: '创建复杂产品', mode: 'approval', sessionId: 'continue-limit' })
    expect(result.ok).toBe(false)
    expect(result.degraded?.code).toBe('AI_E_OUTPUT_TRUNCATED')
    expect(result.previewId).toBeUndefined()
    expect(fetchImpl.requests).toHaveLength(4)
  })
})
