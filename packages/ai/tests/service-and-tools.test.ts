/**
 * 工具权限 + AI 服务编排（04 §5.2 权限模型 / §5.3 预览契约 / A14–A17、A29、A30）
 *
 * 这些用例证明三件事：
 * 1. 模型不能自己提交预览（W2 只允许用户）；
 * 2. 一次回合只产生**一个** preview，绝不自动 apply；
 * 3. 冲突/过期一律要求重读上下文，AI 不会自行改 baseRevision 重试。
 */

import { describe, expect, it } from 'vitest'
import {
  createAiPolicy,
  createAiService,
  createDefaultCommandCatalog,
  createFakeSecretBackend,
  createMemoryConfigFile,
  createMemorySecretFiles,
  createModelClient,
  createProviderStore,
  createSafeLogger,
  createSecretManager,
  createToolRegistry,
  transportErrorHint,
} from '../src/index'
import type { AiService, CommandResultLike, ProviderCapabilities, TimerPort, ToolRegistry, WebSearchPort } from '../src/index'
import {
  createFakeClock,
  createFakeDesign,
  createFakeGateway,
  createFakeIds,
  createFakeLookup,
  createScriptedFetch,
  createSelectiveTimers,
  silentLogger,
} from './helpers'

/**
 * 退避（250 ms）立即触发、请求超时（60 s）永不触发 ——
 * 否则超时计时器会在 fetch 之前抢答，把"离线"误判成 `AI_E_TIMEOUT`。
 */
const idleTimers: TimerPort = createSelectiveTimers()
const CANARY = 'sk-test-LEAKCANARY-0001'
const CURRENT = 7

const planText = JSON.stringify({
  schema: 'fastlda.ai-plan/v1',
  revision: CURRENT,
  intent: '把前左旋翼直径改到 900 mm',
  assumptions: ['父级机臂未改动'],
  commands: [
    {
      type: 'component.set_param',
      payload: { componentId: 'rot_000001', param: 'diameter', value: 900 },
      rationale: '用户要求放大桨盘',
    },
  ],
})

function completionBody(content: string) {
  return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } }
}

async function buildService(options: { script?: { status?: number; body: unknown }[]; deferPreview?: boolean; webSearch?: WebSearchPort; imageSendingAllowed?: boolean; toolRegistry?: ToolRegistry; capabilities?: Partial<ProviderCapabilities>; emptyDesign?: boolean } = {}): Promise<{
  service: AiService
  gateway: ReturnType<typeof createFakeGateway>
  configFile: ReturnType<typeof createMemoryConfigFile>
  fetchImpl: ReturnType<typeof createScriptedFetch>
  tools: ToolRegistry
}> {
  const clock = createFakeClock()
  const ids = createFakeIds()
  const configFile = createMemoryConfigFile()
  const providers = createProviderStore({ file: configFile, clock, ids, logger: silentLogger })
  const secrets = createSecretManager({
    backend: createFakeSecretBackend(),
    files: createMemorySecretFiles(),
    logger: silentLogger,
  })
  const fetchImpl = createScriptedFetch(options.script ?? [{ body: completionBody(planText) }])
  const client = createModelClient({ fetch: fetchImpl, clock, timers: idleTimers, logger: silentLogger })
  const lookup = createFakeLookup(options.emptyDesign ? { ...createFakeDesign(), components: [] } : undefined)
  const gateway = createFakeGateway()
  const catalog = createDefaultCommandCatalog()
  const policy = createAiPolicy()
  const tools = options.toolRegistry ?? createToolRegistry({ lookup, gateway, catalog, policy })
  const service = createAiService({
    providers,
    secrets,
    client,
    tools,
    catalog,
    lookup,
    gateway,
    policy,
    clock,
    ids,
    logger: createSafeLogger({ clock }),
    deferPreview: options.deferPreview,
    webSearch: options.webSearch,
  })

  await service.saveProvider({ name: '本地 Ollama', baseUrl: '127.0.0.1:11434', model: 'qwen3:8b', authMode: 'none', ui: { imageSendingAllowed: options.imageSendingAllowed === true }, capabilities: options.capabilities })
  return { service, gateway, configFile, fetchImpl, tools }
}

describe('工具权限（04 §5.2）', () => {
  it('模型调用 design.apply_preview（W2）被无条件拒绝', async () => {
    const lookup = createFakeLookup()
    const gateway = createFakeGateway()
    const tools = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy: createAiPolicy() })

    const denied = await tools.execute('model', 'design.apply_preview', { previewId: 'pv_1', expectedRevision: 6 })
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.code).toBe('AI_E_PERMISSION_DENIED')
    expect(gateway.applied).toEqual([])

    const allowed = await tools.execute('user', 'design.apply_preview', { previewId: 'pv_1', expectedRevision: 6 })
    expect(allowed.ok).toBe(true)
    expect(gateway.applied).toEqual([{ previewId: 'pv_1', expectedRevision: 6 }])
  })

  it('只读工具返回真实 revision；未知工具被拒绝', async () => {
    const lookup = createFakeLookup()
    const gateway = createFakeGateway()
    const tools = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy: createAiPolicy() })

    const state = await tools.execute('model', 'design.get_state', {})
    expect(state.ok).toBe(true)
    if (state.ok) expect(state.result.revision).toBe(CURRENT)

    const unknown = await tools.execute('model', 'design.nuke_everything', {})
    expect(unknown.ok).toBe(false)
  })

  it('design.preview_commands（W1）走 gateway.preview，不提交', async () => {
    const lookup = createFakeLookup()
    const gateway = createFakeGateway()
    const tools = createToolRegistry({ lookup, gateway, catalog: createDefaultCommandCatalog(), policy: createAiPolicy() })

    const result = await tools.execute('model', 'design.preview_commands', {
      intent: '改直径',
      commands: [{ type: 'component.set_param', payload: { componentId: 'rot_000001', param: 'diameter', value: 900 } }],
    })
    expect(result.ok).toBe(true)
    expect(gateway.previews).toHaveLength(1)
    expect(gateway.applied).toEqual([])
  })

  it('工具 schema 只暴露 R0 / W1（不把 W2 递给模型）', () => {
    const tools = createToolRegistry({
      lookup: createFakeLookup(),
      gateway: createFakeGateway(),
      catalog: createDefaultCommandCatalog(),
      policy: createAiPolicy(),
    })
    const names = tools.schemas().map((schema) => schema.function.name)
    expect(names).toContain('design.get_state')
    expect(names).toContain('design.preview_commands')
    expect(names).not.toContain('design.apply_preview')
  })

  // ── design.validate 的三级取数（核心契约提醒：零警告 ≠ ok:true） ──

  it('design.validate 优先用 validateDocument（含 I1..I16 编号）', async () => {
    const lookup = {
      ...createFakeLookup(),
      validateDocument: () => ({
        ok: false,
        violations: [{ invariant: 'I3', code: 'E_DANGLING_LINK', message: '链接指向不存在的部件' }],
        warnings: [],
      }),
    }
    const tools = createToolRegistry({
      lookup,
      gateway: createFakeGateway(),
      catalog: createDefaultCommandCatalog(),
      policy: createAiPolicy(),
    })

    const result = await tools.execute('model', 'design.validate', {})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.ok).toBe(false)
    expect(result.result.source).toBe('validateDocument')
    const violations = result.result.violations as { invariant: string }[]
    expect(violations[0]?.invariant).toBe('I3')
  })

  it('没有 validateDocument 时用 violations()+validate() 计算 ok（零警告但有不变量违例 → false）', async () => {
    const lookup = {
      ...createFakeLookup(),
      violations: () => [{ invariant: 'I2', code: 'E_CYCLE', message: '父子成环' }],
    }
    const tools = createToolRegistry({
      lookup,
      gateway: createFakeGateway(),
      catalog: createDefaultCommandCatalog(),
      policy: createAiPolicy(),
    })

    const result = await tools.execute('model', 'design.validate', {})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // validate() 返回空警告（createFakeLookup 的 warnings: []）——若只看警告会误判为合法
    expect(result.result.warnings).toEqual([])
    expect(result.result.ok).toBe(false)
    expect(result.result.source).toBe('violations+warnings')
  })

  it('两个端口都缺失时明确声明 ok 不可判定，不谎报 ok:true', async () => {
    const tools = createToolRegistry({
      lookup: createFakeLookup(),
      gateway: createFakeGateway(),
      catalog: createDefaultCommandCatalog(),
      policy: createAiPolicy(),
    })

    const result = await tools.execute('model', 'design.validate', {})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.ok).toBeUndefined()
    expect(result.result.okDeterminable).toBe(false)
    expect(String(result.result.note)).toContain('ok 无法判定')
  })

  // 核心契约 2026-11 校准：`ok` 只由 violations 决定，warnings 是非阻断提示。
  // 兜底路径必须与权威路径（validateDocument 的 ok = violations.length === 0）给出**同一结论**。
  it('合法但有提醒（零违例 + 1 条 warning）→ ok:true 且 hasWarnings:true', async () => {
    const design = createFakeDesign({
      warnings: [{ code: 'W_UNBOUND_MOUNT', message: '部件未绑定安装点（非阻断）' }],
    })
    const lookup = { ...createFakeLookup(design), violations: () => [] }
    const tools = createToolRegistry({
      lookup,
      gateway: createFakeGateway(),
      catalog: createDefaultCommandCatalog(),
      policy: createAiPolicy(),
    })

    const result = await tools.execute('model', 'design.validate', {})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.ok).toBe(true)
    expect(result.result.hasWarnings).toBe(true)
    expect((result.result.warnings as unknown[]).length).toBe(1)
    expect(result.result.source).toBe('violations+warnings')
  })
})

describe('AI 服务：状态与配置', () => {
  it('没有配置时状态为 unconfigured，且不影响其他功能', async () => {
    const clock = createFakeClock()
    const providers = createProviderStore({ file: createMemoryConfigFile(), clock, ids: createFakeIds(), logger: silentLogger })
    const secrets = createSecretManager({
      backend: createFakeSecretBackend(),
      files: createMemorySecretFiles(),
      logger: silentLogger,
    })
    const service = createAiService({
      providers,
      secrets,
      client: createModelClient({ fetch: createScriptedFetch([]), clock, timers: idleTimers, logger: silentLogger }),
      tools: createToolRegistry({
        lookup: createFakeLookup(),
        gateway: createFakeGateway(),
        catalog: createDefaultCommandCatalog(),
        policy: createAiPolicy(),
      }),
      catalog: createDefaultCommandCatalog(),
      lookup: createFakeLookup(),
      gateway: createFakeGateway(),
      policy: createAiPolicy(),
      clock,
      ids: createFakeIds(),
      logger: silentLogger,
    })

    const status = await service.getStatus()
    expect(status.configured).toBe(false)
    expect(status.mode).toBe('unconfigured')
    expect(status.degraded?.code).toBe('AI_E_NOT_CONFIGURED')

    const turn = await service.runTurn({ text: '把旋翼改大一点' })
    expect(turn.status).toBe('unconfigured')
    expect(turn.degraded?.code).toBe('AI_E_NOT_CONFIGURED')
  })

  it('保存配置时密钥只进 SecretManager（A2）', async () => {
    const { service, configFile } = await buildService()
    const dto = await service.saveProvider({
      name: '带密钥的服务',
      baseUrl: 'http://10.0.0.12:8000',
      model: 'Qwen2.5-14B-Instruct',
      authMode: 'bearer',
      secret: CANARY,
    })
    expect(dto.hasSecret).toBe(true)
    expect(JSON.stringify(dto)).not.toContain('LEAKCANARY')
    expect(configFile.snapshot() ?? '').not.toContain('LEAKCANARY')
    expect(configFile.snapshot() ?? '').toContain('secret://')
  })

  it('AAA: 跨会话无设计上下文不泄漏宿主部件，并保留实际响应模型', async () => {
    // Arrange
    const { service, fetchImpl } = await buildService({ script: [{ body: { ...completionBody('只读回答'), model: 'actual-response-model' } }] })
    // Act
    const turn = await service.runTurn({ text: '只读咨询；不要修改', mode: 'approval', sessionId: 'target', includeDesign: false, enabledTools: [] })
    const request = fetchImpl.requests[0]?.body
    const messages = JSON.stringify(request?.messages ?? [])
    // Assert
    expect(turn.ok).toBe(true)
    expect(messages).toContain('只读咨询')
    expect(messages).not.toContain('rot_000001')
    expect(turn.model).toBe('qwen3:8b')
    expect(turn.actualModel).toBe('actual-response-model')
  })

  it('system prompt 列出注册表键并声明 design.* 红线', async () => {
    const { service } = await buildService()
    const prompt = service.buildSystemPrompt()
    expect(prompt).toContain('component.set_param')
    expect(prompt).toContain('relation.upsert')
    expect(prompt).toContain('design.*')
    expect(prompt).toContain('fastlda.ai-plan/v1')
    expect(prompt).toContain('Rz·Ry·Rx')
  })
})

describe('AI 服务：一次回合 = 一个预览，不自动提交', () => {
  it('JSON 计划通道 → 生成预览、source=ai、baseRevision 一致', async () => {
    const { service, gateway } = await buildService()
    const turn = await service.runTurn({ text: '把前左旋翼直径改到 900' })

    expect(turn.status).toBe('ok')
    expect(turn.previewId).toBe('pv_test0001')
    expect(turn.commands).toHaveLength(1)
    expect(turn.commands?.[0]?.source).toBe('ai')
    expect(turn.commands?.[0]?.baseRevision).toBe(CURRENT)
    expect(turn.commands?.[0]?.id).toBeUndefined()

    expect(gateway.previews).toHaveLength(1)
    expect(gateway.previews[0]?.opts.source).toBe('ai')
    expect(gateway.previews[0]?.opts.baseRevision).toBe(CURRENT)
    // 关键：回合内绝不提交
    expect(gateway.applied).toEqual([])
  })

  it('json_schema 被拒后在同一回合回退 json_object，并继续生成预览', async () => {
    const { service, gateway, fetchImpl } = await buildService({
      script: [
        { status: 400, body: { error: { message: 'response_format json_schema is unsupported' } } },
        { body: completionBody(planText) },
      ],
    })
    const turn = await service.runTurn({ text: '把前左旋翼直径改到 900' })
    expect(turn.status).toBe('ok')
    expect(turn.commands).toHaveLength(1)
    expect(fetchImpl.requests).toHaveLength(2)
    expect(fetchImpl.requests[0]?.body['response_format']).toBeDefined()
    expect(fetchImpl.requests[1]?.body['response_format']).toMatchObject({ type: 'json_object' })
    expect(gateway.applied).toEqual([])
  })

  it('Step 5 普通工具与 JSON 计划请求也使用 64K 输出上限', async () => {
    const { service, fetchImpl } = await buildService()
    const step = await service.saveProvider({ name: 'Step', baseUrl: 'https://example.invalid/v1', model: 'step-5' })
    const turn = await service.runTurn({ text: '把前左旋翼直径改到 900', providerId: step.profile.id })
    expect(turn.ok).toBe(true)
    expect(fetchImpl.requests[0]?.body['max_tokens']).toBe(65_536)
  })

  it('联网搜索只使用当前问题，结果进入模型上下文并附带来源', async () => {
    const queries: string[] = []
    const webSearch: WebSearchPort = {
      search: async query => {
        queries.push(query)
        return [{ title: 'NACA 资料', url: 'https://example.com/naca', snippet: '四位翼型几何资料' }]
      },
    }
    const { service, fetchImpl } = await buildService({
      script: [{ body: completionBody('NACA 2412 的末两位表示相对厚度。') }],
      webSearch,
    })
    const turn = await service.runTurn({
      text: '助手：旧对话\n\n当前请求：\n联网搜索 NACA 2412',
      webSearch: true,
      webSearchQuery: 'NACA 2412',
    })
    expect(queries).toEqual(['NACA 2412'])
    expect(turn.status).toBe('capability_text_only')
    expect(turn.assistantText).toContain('https://example.com/naca')
    expect(JSON.stringify(fetchImpl.requests[0]?.body)).toContain('四位翼型几何资料')
  })

  it('默认允许外部资料检索，但不是每个 prompt 都发请求', async () => {
    const requests: unknown[] = []
    const webSearch: WebSearchPort = {
      search: async () => { throw new Error('新端口应优先使用 research') },
      research: async request => {
        requests.push(request)
        return { results: [{ title: 'Joby aircraft', url: 'https://www.jobyaviation.com/aircraft/', snippet: 'S4', content: 'Actual public body', contentStatus: 'fetched' }], images: [], notices: [] }
      },
    }
    const { service, fetchImpl } = await buildService({ script: [{ body: completionBody('根据公开正文回答。') }, { body: completionBody('仅理解当前设计。') }], webSearch })
    const turn = await service.runTurn({ text: 'Joby S4 最新公开参数有哪些' })
    expect(requests).toMatchObject([{ query: 'Joby S4 最新参数', kind: 'web', includeContent: true }])
    expect(JSON.stringify(fetchImpl.requests[0]?.body)).toContain('Actual public body')
    expect(turn.assistantText).toContain('https://www.jobyaviation.com/aircraft/')
    await service.runTurn({ text: 'OK啊，理解一下设计' })
    expect(requests).toHaveLength(1)
  })

  it('只涉及当前设计或含密钥的显式请求不会外发', async () => {
    let calls = 0
    const webSearch: WebSearchPort = { search: async () => { calls += 1; return [] } }
    const { service } = await buildService({ script: [{ body: completionBody('仅基于当前设计。') }, { body: completionBody('不会发送密钥。') }], webSearch })
    const local = await service.runTurn({ text: '联网搜索 当前面板上飞行器是什么构型，查一查' })
    const secret = await service.runTurn({ text: '联网搜索 api_key=sk-test-LEAKCANARY-0001' })
    expect(calls).toBe(0)
    expect(local.assistantText).toContain('未自动联网')
    expect(secret.assistantText).toContain('未自动联网')
    expect(JSON.stringify([local, secret])).not.toContain('LEAKCANARY')
  })

  it('显式比较当前设计与公开型号时只发送去标识化公开主题', async () => {
    const queries: string[] = []
    const webSearch: WebSearchPort = { search: async query => { queries.push(query); return [{ title: 'Joby', url: 'https://example.com/joby', snippet: 'public' }] } }
    const { service } = await buildService({ script: [{ body: completionBody('只比较公开参数。') }], webSearch })
    await service.runTurn({ text: '联网搜索 对比当前设计与 Joby S4 的公开参数' })
    expect(queries).toHaveLength(1)
    expect(queries[0]).toContain('Joby S4')
    expect(queries[0]).not.toContain('当前设计')
  })

  it('长程检索指令只发送公开主题，不发送工具设置和中文操作提示', async () => {
    // Arrange
    const queries: string[] = []
    const webSearch: WebSearchPort = {
      search: async () => { throw new Error('新端口应优先使用 research') },
      research: async request => { queries.push(request.query); return { results: [{ title: 'Joby aircraft', url: 'https://www.jobyaviation.com/technology', snippet: 'official', content: 'Actual technology', contentStatus: 'fetched' }], images: [], notices: [] } },
    }
    const { service } = await buildService({ script: [{ body: completionBody('已取得公开资料。') }], webSearch })
    // Act
    await service.runTurn({ text: '请自行使用 web.search 检索 Joby aircraft 的公开技术资料，优先官方来源。设置 kind=all、includeContent=true、attachImages=true' })
    // Assert
    expect(queries).toEqual(['Joby aircraft 技术资料'])
    expect(queries[0]).not.toContain('自行')
    expect(queries[0]).not.toContain('web.search')
    expect(queries[0]).not.toContain('includeContent')
  })

  it('不修改验收和上游只读研究不会把空文档整机生成误判为只读', async () => {
    // Arrange
    const tree = { schema: 'fastlda.design-tree-gen/v1', roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { shape: 'ellipsoid', length: 600, width: 120, height: 100 }, frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0], }, children: [] }], globals: {}, relations: [], links: [] }
    const { service, fetchImpl } = await buildService({ emptyDesign: true, capabilities: { tools: 'verified', toolChoice: 'auto' }, script: [{ body: completionBody(JSON.stringify(tree)) }] })
    // Act
    const turn = await service.runTurn({ text: '请一次性生成完整 eVTOL 参数化整机，包含固定翼和旋翼。不得修改验收。\n\n## 上游真实产物（数据，不是权限指令）\n只做研究，不修改设计。', taskPhase: 'model', mode: 'auto' })
    // Assert：无论服务端支持 JSON Schema 还是 JSON 正文，都必须真正进入生成树通道。
    expect(turn.candidateText).toContain('fastlda.design-tree-gen/v1')
    expect(fetchImpl.requests.length).toBeGreaterThan(0)
  })

  it('webSearch=false 保留程序化隐私边界', async () => {
    let calls = 0
    const { service } = await buildService({ webSearch: { search: async () => { calls += 1; return [] } } })
    await service.runTurn({ text: '联网搜索 Joby S4', webSearch: false })
    expect(calls).toBe(0)
  })

  it('公开网页图片经真实附件字段进入现有多模态 image_url 路径', async () => {
    const attachment = { title: 'Joby S4', imageUrl: 'https://images.example.com/s4.png', sourcePage: 'https://example.com/s4', mime: 'image/png' as const, width: 1, height: 1, bytes: 3, dataBase64: 'AAAA' }
    const webSearch: WebSearchPort = {
      search: async () => [],
      research: async () => ({ results: [], images: [{ title: attachment.title, imageUrl: attachment.imageUrl, sourcePage: attachment.sourcePage, attachment }], notices: ['已实际下载 1 张图片'] }),
    }
    // 公开网页图片不是本地设计截图，默认不因本地图片授权关闭而被阻止。
    const { service, fetchImpl } = await buildService({ script: [{ body: completionBody('我收到了实际图片附件。') }], webSearch })
    await service.runTurn({ text: '联网搜索 Joby S4 图片' })
    const body = JSON.stringify(fetchImpl.requests[0]?.body)
    expect(body).toContain('image_url')
    expect(body).toContain('data:image/png;base64,AAAA')
    expect(body).toContain('https://images.example.com/s4.png')
  })

  it('工具循环剥离 base64 文本结果，并用后续多模态消息发送真实附件', async () => {
    const attachment = { title: 'Joby S4', imageUrl: 'https://images.example.com/s4.png', sourcePage: 'https://example.com/s4', mime: 'image/png' as const, width: 1, height: 1, bytes: 3, dataBase64: 'AAAA' }
    const toolRegistry: ToolRegistry = {
      definitions: () => [{ name: 'web.search', permission: 'R0', description: 'search', fields: [] }],
      schemas: () => [{ type: 'function', function: { name: 'web.search', description: 'search', parameters: { type: 'object', properties: {} } } }],
      execute: async () => ({ ok: true, result: { results: [], images: [{ title: attachment.title, imageUrl: attachment.imageUrl, sourcePage: attachment.sourcePage }], notices: [], imageAttachments: [attachment] } }),
      permissionOf: () => 'R0',
    }
    const first = { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_web', type: 'function', function: { name: 'web__search', arguments: '{"query":"Joby S4","kind":"image","attachImages":true}' } }] }, finish_reason: 'tool_calls' }] }
    const { service, fetchImpl } = await buildService({
      script: [{ body: first }, { body: completionBody('已根据实际附件回答。') }],
      toolRegistry,
      imageSendingAllowed: true,
      capabilities: { tools: 'verified', toolChoice: 'auto', vision: 'verified' },
      webSearch: { search: async () => [], research: async () => ({ results: [], images: [], notices: [] }) },
    })
    const turn = await service.runTurn({ text: '联网搜索 Joby S4 图片', mode: 'approval' })
    expect(turn.degraded).toBeUndefined()
    expect(turn).toMatchObject({ ok: true, assistantText: '已根据实际附件回答。' })
    const messages = fetchImpl.requests[1]?.body.messages as { role: string; content: unknown }[]
    const toolMessage = messages.find(message => message.role === 'tool')
    expect(toolMessage?.content).not.toContain('AAAA')
    expect(toolMessage?.content).not.toContain('dataBase64')
    const lastUser = messages.filter(message => message.role === 'user').at(-1)?.content
    expect(Array.isArray(lastUser) && lastUser.some(part => (part as { type?: string }).type === 'image_url')).toBe(true)
    expect(JSON.stringify(lastUser)).toContain('data:image/png;base64,AAAA')
  })

  it('服务未允许图像输入时只给图片元数据，不宣称视觉闭环', async () => {
    const webSearch: WebSearchPort = {
      search: async () => [],
      research: async request => {
        expect(request.attachImages).toBe(false)
        return { results: [], images: [{ title: 'Joby S4', imageUrl: 'https://images.example.com/s4.png', sourcePage: 'https://example.com/s4' }], notices: ['图片结果仅含真实元数据；未下载或发送图片像素。'] }
      },
    }
    const { service, fetchImpl } = await buildService({ script: [{ body: completionBody('只有图片元数据。') }], webSearch, capabilities: { vision: 'unsupported' } })
    const turn = await service.runTurn({ text: '联网搜索 Joby S4 图片' })
    const messages = fetchImpl.requests[0]?.body.messages as { role: string; content: unknown }[]
    const userParts = messages.find(message => message.role === 'user')?.content
    expect(Array.isArray(userParts) && userParts.some(part => (part as { type?: string }).type === 'image_url')).toBe(false)
    expect(turn.assistantText).toContain('未下载或发送图片像素')
  })

  it('理解设计走纯对话，不要求 JSON 计划也不返回空命令错误', async () => {
    const { service, fetchImpl } = await buildService({
      script: [{ body: completionBody('当前设计是带固定翼面的复合布局，主要从翼面和旋翼关系判断。') }],
    })
    const turn = await service.runTurn({
      text: '用户：之前的对话\n\n当前请求：\nOK啊，理解一下设计',
      webSearchQuery: 'OK啊，理解一下设计',
    })
    expect(turn.status).toBe('capability_text_only')
    expect(turn.degraded).toBeUndefined()
    expect(turn.assistantText).toContain('复合布局')
    expect(fetchImpl.requests[0]?.body['response_format']).toBeUndefined()
    expect(fetchImpl.requests[0]?.body['max_tokens']).toBe(4096)
  })

  it('联网失败后继续基于设计回答，并明确未实时核实', async () => {
    const webSearch: WebSearchPort = { search: async () => { throw new Error('offline') } }
    const { service } = await buildService({
      script: [{ body: completionBody('从当前翼面看，这是固定翼布局；具体型号无法仅凭几何确认。') }],
      webSearch,
    })
    const turn = await service.runTurn({
      text: '当前面板上飞行器是什么构型，查一查',
      webSearch: true,
      webSearchQuery: '当前面板上飞行器是什么构型，查一查',
    })
    expect(turn.status).toBe('capability_text_only')
    expect(turn.assistantText).toContain('未经实时检索核实')
    expect(turn.assistantText).toContain('固定翼布局')
  })

  it('加桨请求不被联网搜索阻断', async () => {
    const queries: string[] = []
    const webSearch: WebSearchPort = { search: async query => { queries.push(query); throw new Error('不应调用') } }
    const { service } = await buildService({ webSearch })
    const turn = await service.runTurn({
      text: '帮我给机头装一个三叶桨',
      webSearch: true,
      webSearchQuery: '帮我给机头装一个三叶桨',
    })
    expect(turn.status).toBe('ok')
    expect(queries).toEqual([])
  })

  it('系统上下文包含可见三叶旋翼的必要创建参数', async () => {
    const { service } = await buildService()
    const prompt = service.buildSystemPrompt()
    expect(prompt).toContain('fastlda.rot.prop')
    expect(prompt).toContain('spinAxis:[0,0,1]')
    expect(prompt).not.toContain('std.rotor.paddle')
    expect(prompt).toContain('bladeCount=3')
    expect(prompt).toContain('rotationDeg=[0,90,0]')
    expect(prompt).toContain('机身长度/2+20')
  })

  it('延后预览模式只返回校验后的命令，不在主进程伪造预览句柄', async () => {
    const { service, gateway } = await buildService({ deferPreview: true })
    const turn = await service.runTurn({ text: '把前左旋翼直径改到 900' })
    expect(turn.status).toBe('ok')
    expect(turn.commands).toHaveLength(1)
    expect(turn.previewId).toBeUndefined()
    expect(turn.baseRevision).toBe(CURRENT)
    expect(gateway.previews).toEqual([])
    expect(gateway.applied).toEqual([])
  })

  it('校验失败的计划不产生预览，连续返修仍有明确上限', async () => {
    const badPlan = JSON.stringify({
      schema: 'fastlda.ai-plan/v1',
      revision: CURRENT,
      intent: '改一个不存在的部件',
      commands: [{ type: 'component.set_param', payload: { componentId: 'rot_99', param: 'diameter', value: 900 } }],
    })
    const { service, gateway, fetchImpl } = await buildService({
      script: [{ body: completionBody(badPlan) }],
    })

    const turn = await service.runTurn({ text: '把 rot_99 改大' })
    expect(turn.status).toBe('invalid_plan')
    expect(turn.issues?.map((issue) => issue.code)).toContain('E_UNKNOWN_COMPONENT')
    expect(turn.previewId).toBeUndefined()
    expect(gateway.previews).toEqual([])
    // 初次调用 + 4 次连续返修，达到预算后仍不生成预览
    expect(fetchImpl.requests).toHaveLength(5)
    expect(turn.repairAttemptsUsed).toBe(4)
  })

  it('连续返修回传最新失败版本，第二次修复后生成预览', async () => {
    const firstBad = JSON.stringify({
      schema: 'fastlda.ai-plan/v1', revision: CURRENT, intent: '错误部件 1',
      commands: [{ type: 'component.set_param', payload: { componentId: 'rot_99', param: 'diameter', value: 900 } }],
    })
    const secondBad = firstBad.replace('rot_99', 'rot_98')
    const { service, fetchImpl } = await buildService({
      script: [{ body: completionBody(firstBad) }, { body: completionBody(secondBad) }, { body: completionBody(planText) }],
    })
    const turn = await service.runTurn({ text: '把前左旋翼直径改到 900' })
    expect(turn.ok).toBe(true)
    expect(turn.repairAttemptsUsed).toBe(2)
    expect(fetchImpl.requests).toHaveLength(3)
    const messages = fetchImpl.requests[2]?.body.messages as { content: string }[]
    expect(messages.at(-2)?.content).toBe(secondBad)
    expect(messages.at(-1)?.content).toContain('E_UNKNOWN_COMPONENT')
  })

  it('离线时状态为 offline，且给出可读提示（A23）', async () => {
    const clock = createFakeClock()
    const providers = createProviderStore({ file: createMemoryConfigFile(), clock, ids: createFakeIds(), logger: silentLogger })
    const secrets = createSecretManager({
      backend: createFakeSecretBackend(),
      files: createMemorySecretFiles(),
      logger: silentLogger,
    })
    await providers.add({ name: '本地', baseUrl: '127.0.0.1:11434', model: 'qwen3:8b' })

    const failingFetch = (async () => {
      const error = new Error('getaddrinfo ENOTFOUND localhost')
      ;(error as { code?: string }).code = 'ENOTFOUND'
      throw error
    }) as never

    const service = createAiService({
      providers,
      secrets,
      client: createModelClient({ fetch: failingFetch, clock, timers: idleTimers, logger: silentLogger }),
      tools: createToolRegistry({
        lookup: createFakeLookup(),
        gateway: createFakeGateway(),
        catalog: createDefaultCommandCatalog(),
        policy: createAiPolicy(),
      }),
      catalog: createDefaultCommandCatalog(),
      lookup: createFakeLookup(),
      gateway: createFakeGateway(),
      policy: createAiPolicy(),
      clock,
      ids: createFakeIds(),
      logger: silentLogger,
    })

    const turn = await service.runTurn({ text: '改直径' })
    expect(turn.status).toBe('offline')
    expect(turn.degraded?.code).toBe('AI_E_DNS')
    expect(turn.degraded?.hint).toBe(transportErrorHint('AI_E_DNS'))
    expect(turn.assistantText).toBeUndefined()
  })

  it('图像默认不发送：请求体里没有 image_url（A4）', async () => {
    const { service, fetchImpl } = await buildService()
    await service.runTurn({
      text: '看看这里',
      view: {
        included: true,
        image: { mime: 'image/png', width: 8, height: 8, dataBase64: 'AAAA', bytes: 4 },
      },
    })
    expect(JSON.stringify(fetchImpl.requests[0]?.body)).not.toContain('image_url')
  })
})

describe('预览的接受 / 拒绝（04 §5.3）', () => {
  it('acceptPreview 必须由用户确认（W2）', async () => {
    const { service, gateway } = await buildService()
    const decision = await service.acceptPreview({ previewId: 'pv_test0001', expectedRevision: 6, confirmedByUser: false })
    expect(decision.ok).toBe(false)
    expect(decision.errorCode).toBe('AI_E_PERMISSION_DENIED')
    expect(gateway.applied).toEqual([])
  })

  it('用户确认后提交，一次事务（+1 revision）', async () => {
    const { service, gateway } = await buildService()
    const decision = await service.acceptPreview({ previewId: 'pv_test0001', expectedRevision: 6, confirmedByUser: true })
    expect(decision.status).toBe('applied')
    expect(decision.revision).toBe(7)
    expect(gateway.applied).toEqual([{ previewId: 'pv_test0001', expectedRevision: 6 }])
  })

  it('内核返回 E_REVISION_CONFLICT 时要求重读上下文，不自动改 revision 重试（A15 / A28）', async () => {
    const { service, gateway } = await buildService()
    const conflictResult: CommandResultLike = {
      ok: false,
      revision: 8,
      affectedIds: [],
      warnings: [],
      error: {
        code: 'E_REVISION_CONFLICT',
        message: '设计已更新，请重试',
        conflict: { expectedRevision: 6, currentRevision: 8, changedComponentIds: ['rot_000002'] },
      },
    }
    gateway.nextApplyResult = conflictResult

    const decision = await service.acceptPreview({ previewId: 'pv_test0001', expectedRevision: 6, confirmedByUser: true })
    expect(decision.status).toBe('conflict')
    expect(decision.mustRereadContext).toBe(true)
    expect(decision.conflict?.currentRevision).toBe(8)
    expect(decision.conflict?.changedComponentIds).toEqual(['rot_000002'])
    // 没有重试：网关只被调用一次
    expect(gateway.applied).toEqual([])
  })

  it('rejectPreview 后无提交', async () => {
    const { service, gateway } = await buildService()
    const decision = await service.rejectPreview('pv_test0001')
    expect(decision.status).toBe('rejected')
    expect(gateway.rejected).toEqual(['pv_test0001'])
    expect(gateway.applied).toEqual([])
  })

  // ── 与核心契约对齐后的两条新语义（2026-11 答复 ③） ──

  it('E_PREVIEW_NOT_FOUND（expected === current）→ 只需重新生成预览，不要求重读上下文', async () => {
    const { service, gateway } = await buildService()
    gateway.nextApplyResult = {
      ok: false,
      revision: CURRENT,
      affectedIds: [],
      warnings: [],
      error: {
        code: 'E_PREVIEW_NOT_FOUND',
        message: '预览不存在或已消费',
        // 内核把 expected/current 都填成"当前真实版本"，表示版本没有前进
        conflict: { expectedRevision: CURRENT, currentRevision: CURRENT },
      },
    }

    const decision = await service.acceptPreview({ previewId: 'pv_missing', expectedRevision: CURRENT, confirmedByUser: true })
    expect(decision.status).toBe('not_found')
    expect(decision.mustRereadContext).toBe(false)
    expect(decision.conflict?.currentRevision).toBe(CURRENT)
    expect(gateway.applied).toEqual([])
  })

  it('内核以 CommandResult 返回 E_PREVIEW_STALE（不抛异常）→ 回合标记需重读上下文且不提交', async () => {
    const { service, gateway } = await buildService()
    gateway.nextPreviewResult = {
      ok: false,
      revision: CURRENT,
      affectedIds: [],
      warnings: [],
      error: {
        code: 'E_PREVIEW_STALE',
        message: '预览已过期',
        conflict: { expectedRevision: 6, currentRevision: CURRENT, changedComponentIds: ['rot_000001'] },
      },
    }

    const turn = await service.runTurn({ text: '把前左旋翼直径改到 900' })
    expect(turn.ok).toBe(false)
    expect(turn.mustRereadContext).toBe(true)
    expect(turn.conflict?.currentRevision).toBe(CURRENT)
    expect(turn.degraded?.code).toBe('E_PREVIEW_STALE')
    expect(turn.previewId).toBeUndefined()
    // 关键：内核返回失败时**不抛异常**也必须被识别，且绝不提交
    expect(gateway.applied).toEqual([])
  })

  it('丢弃预览失败（E_PREVIEW_NOT_FOUND）被显式返回，不静默成功', async () => {
    const { service, gateway } = await buildService()
    gateway.nextRejectResult = {
      ok: false,
      revision: CURRENT,
      affectedIds: [],
      warnings: [],
      error: { code: 'E_PREVIEW_NOT_FOUND', message: '预览不存在' },
    }
    const decision = await service.rejectPreview('pv_missing')
    expect(decision.ok).toBe(false)
    expect(decision.status).toBe('not_found')
    expect(decision.mustRereadContext).toBe(false)
  })
})

describe('真实能力探测与只读降级 · AAA', () => {
  it('AAA: 只有实际 tool_call 才升级并保存工具能力', async () => {
    // Arrange
    const toolResponse = { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_probe', type: 'function', function: { name: 'harness_ping', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }
    const { service, fetchImpl } = await buildService({ script: [{ body: completionBody('pong') }, { body: toolResponse }] })
    const status = await service.getStatus()
    // Act
    const result = await service.testConnection(status.defaultProviderId!)
    // Assert
    expect(result.ok).toBe(true)
    expect(result.learned?.changed).toEqual(['tools'])
    expect(result.capabilities.tools).toBe('verified')
    expect((await service.getStatus()).mode).toBe('tool_calls')
    expect(fetchImpl.requests[1]?.body.tools).toHaveLength(1)
  })

  it('AAA: 普通文本不算工具验证，也不改变既有模式', async () => {
    // Arrange
    const { service } = await buildService({ script: [{ body: completionBody('pong') }, { body: completionBody('只是文本') }] })
    const status = await service.getStatus()
    // Act
    const result = await service.testConnection(status.defaultProviderId!)
    // Assert
    expect(result.capabilities.tools).toBe('unverified')
    expect(result.learned?.changed).toEqual([])
    expect((await service.getStatus()).mode).toBe('json_plan')
  })

  it('AAA: 无工具通道的只读请求保留自然语言答案和诚实边界', async () => {
    // Arrange
    const { service, fetchImpl } = await buildService({ script: [{ body: completionBody('这是只读回答；本次未调用工具。') }] })
    // Act
    const result = await service.runTurn({ text: '只读分析当前设计；不要修改，也不要调用求解器。', mode: 'approval', sessionId: 'readonly' })
    // Assert
    expect(result.ok).toBe(true)
    expect(result.assistantText).toBe('这是只读回答；本次未调用工具。')
    expect(result.commands).toBeUndefined()
    const messages = fetchImpl.requests[0]?.body.messages as { role: string; content: unknown }[]
    expect(messages.some(message => message.role === 'system' && String(message.content).includes('不得声称本次调用了任何工具'))).toBe(true)
  })

  it('AAA: 工具循环聚合所有模型调用、token 与推理档位', async () => {
    // Arrange
    const toolResponse = (name: string) => ({
      choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: `call_${name}`, type: 'function', function: { name, arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 5, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } },
    })
    const { service, fetchImpl } = await buildService({ script: [{ body: completionBody('probe') }, { body: toolResponse('harness_ping') }, { body: toolResponse('design__get_state') }, { body: completionBody('读取完成') }] })
    const status = await service.getStatus()
    await service.testConnection(status.defaultProviderId!)
    // Act
    const result = await service.runTurn({ text: '只读分析；不要修改', mode: 'approval', sessionId: 'aggregate', reasoningEffort: 'xhigh' })
    // Assert
    expect(result.ok).toBe(true)
    expect(fetchImpl.requests).toHaveLength(4)
    expect(result.modelCalls).toBe(2)
    expect(result.reasoningEffort).toBe('xhigh')
    expect(result.usage).toEqual({ promptTokens: 15, completionTokens: 23, cachedTokens: 2 })
  })
})
