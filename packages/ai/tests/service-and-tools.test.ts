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
import type { AiService, CommandResultLike, TimerPort } from '../src/index'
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

async function buildService(options: { script?: { status?: number; body: unknown }[]; deferPreview?: boolean } = {}): Promise<{
  service: AiService
  gateway: ReturnType<typeof createFakeGateway>
  configFile: ReturnType<typeof createMemoryConfigFile>
  fetchImpl: ReturnType<typeof createScriptedFetch>
  tools: ReturnType<typeof createToolRegistry>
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
  const lookup = createFakeLookup()
  const gateway = createFakeGateway()
  const catalog = createDefaultCommandCatalog()
  const policy = createAiPolicy()
  const tools = createToolRegistry({ lookup, gateway, catalog, policy })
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
  })

  await service.saveProvider({ name: '本地 Ollama', baseUrl: '127.0.0.1:11434', model: 'qwen3:8b' })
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

  it('校验失败的计划不产生预览，并只给一次修复机会', async () => {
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
    // 初次调用 + 1 次修复 = 2 次请求，不会无限修错
    expect(fetchImpl.requests).toHaveLength(2)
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
