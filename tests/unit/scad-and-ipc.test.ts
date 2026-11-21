/**
 * SimpleCADAPI 独立适配（04 §5.6）+ 主进程 IPC 边界（06 §5.4）
 *
 * IPC 部分直接加载 `apps/desktop/src/main/ai/ipc-handlers.ts`（该文件不 import electron），
 * 用来证明"渲染进程拿不到密钥、载荷被收窄、错误被脱敏"。
 */

import { describe, expect, it } from 'vitest'
import {
  ALLOWED_OUTPUT_EXTENSIONS,
  buildAssetReplaceCommand,
  buildScadRequest,
  createFakeSecretBackend,
  createMemoryConfigFile,
  createMemorySecretFiles,
  createModelClient,
  createProviderStore,
  createScadAdapter,
  createSecretManager,
  createToolRegistry,
  createAiPolicy,
  createAiService,
  createDefaultCommandCatalog,
  filteredChildEnv,
  isSafeOutputPath,
  parseScadStdout,
  validateScadRequest,
} from '../../packages/ai/src/index'
import type { ScadRequest, TimerPort } from '../../packages/ai/src/index'
import {
  createFakeClock,
  createFakeGateway,
  createFakeIds,
  createFakeLookup,
  createFakeScadRunner,
  createScriptedFetch,
  createFakeDesign,
  createSelectiveTimers,
  silentLogger,
} from '../../packages/ai/tests/helpers'

const CANARY = 'sk-test-LEAKCANARY-0001'

/* ────────────────────────── 协议 ────────────────────────── */

describe('SimpleCADAPI 协议', () => {
  it('请求校验：单位必须 mm、产物白名单、包围盒三元组', () => {
    const request = buildScadRequest(
      {
        partType: 'arm_custom',
        parameters: { length: 420 },
        requirementText: '带根部加强肋的空心碳管机臂',
        envelope: { maxBBox: [420, 60, 60], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
      },
      createFakeIds(),
    )
    expect(request.schema).toBe('fastlda.scad.request/v1')
    expect(request.units).toBe('mm')
    expect(validateScadRequest(request).ok).toBe(true)

    expect(validateScadRequest({ ...request, units: 'm' as never }).ok).toBe(false)
    expect(validateScadRequest({ ...request, outputs: ['exe' as never] }).ok).toBe(false)
    expect(validateScadRequest({ ...request, envelope: { ...request.envelope, maxBBox: [1, 2] as never } }).ok).toBe(false)
  })

  it('产物路径必须在受限目录内且扩展名白名单', () => {
    expect(isSafeOutputPath('part.stl')).toBe(true)
    expect(isSafeOutputPath('out/part.step')).toBe(true)
    expect(isSafeOutputPath('../escape.stl')).toBe(false)
    expect(isSafeOutputPath('C:/Windows/system32/x.dll')).toBe(false)
    expect(isSafeOutputPath('/etc/passwd')).toBe(false)
    expect(isSafeOutputPath('run.exe')).toBe(false)
    expect(ALLOWED_OUTPUT_EXTENSIONS).toContain('.glb')
  })

  it('子进程环境变量：白名单 + 过滤密钥类变量（04 §5.6）', () => {
    const env = filteredChildEnv({
      PATH: 'C:/bin',
      SystemRoot: 'C:/Windows',
      OPENAI_API_KEY: CANARY,
      MY_TOKEN: 'x',
      HTTPS_PROXY: 'http://p:8080',
      PYTHONPATH: 'C:/py',
      RANDOM_UNRELATED: 'y',
    })
    expect(env.PATH).toBe('C:/bin')
    expect(env.PYTHONPATH).toBe('C:/py')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.MY_TOKEN).toBeUndefined()
    expect(env.HTTPS_PROXY).toBeUndefined()
    expect(JSON.stringify(env)).not.toContain('LEAKCANARY')
  })

  it('stdout JSON lines 解析容忍噪声与截断行', () => {
    const parsed = parseScadStdout(
      [
        'INFO simplecadapi starting',
        JSON.stringify({ schema: 'fastlda.scad.response/v1', requestId: 'scad_1', ok: true, files: { stl: 'part.stl' } }),
        '{"schema":"fastlda.scad.response/v1","requestId":"scad_2"',
      ].join('\n'),
    )
    expect(parsed.responses).toHaveLength(1)
    expect(parsed.responses[0]?.files.stl).toBe('part.stl')
    expect(parsed.noise).toHaveLength(2)
  })

  it('成品替换命令走已注册键，且 source=ai / baseRevision 明确', () => {
    const command = buildAssetReplaceCommand({
      componentId: 'arm_000001',
      assetId: 'ast_1',
      baseRevision: 7,
      rationale: '定制机臂',
    })
    expect(command.type).toBe('asset.replace_component_asset')
    expect(command.source).toBe('ai')
    expect(command.baseRevision).toBe(7)
    expect(command.schema).toBe('fastlda.command/v1')
  })
})

/* ────────────────────────── 适配器 ────────────────────────── */

function timedOutRunner(): ReturnType<typeof createFakeScadRunner> {
  return createFakeScadRunner({ outcome: { timedOut: true, exitCode: null, stdoutTail: '' } })
}

describe('SimpleCADAPI 适配器', () => {
  it('成功生成 → 两条候选命令（替换资产 + 标记未绑定），但不执行', async () => {
    const runner = createFakeScadRunner()
    const adapter = createScadAdapter({ runner, clock: createFakeClock(), ids: createFakeIds(), logger: silentLogger })

    const result = await adapter.generate({
      componentId: 'arm_000001',
      baseRevision: 7,
      partType: 'arm_custom',
      parameters: { length: 420 },
      requirementText: '空心碳管机臂',
      envelope: { maxBBox: [420, 60, 60], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
      assetId: 'ast_custom_1',
    })

    expect(result.ok).toBe(true)
    expect(result.commands.map((command) => command.type)).toEqual([
      'asset.replace_component_asset',
      'component.set_mount',
    ])
    expect(result.commands[1]?.payload.mount).toEqual({ unbound: true })
    expect(result.response?.measured?.units).toBe('mm')
  })

  it('未提供 assetId 时不产出命令（必须先去登记资产）', async () => {
    const adapter = createScadAdapter({
      runner: createFakeScadRunner(),
      clock: createFakeClock(),
      ids: createFakeIds(),
      logger: silentLogger,
    })
    const result = await adapter.generate({
      componentId: 'arm_000001',
      baseRevision: 7,
      partType: 'arm_custom',
      parameters: {},
      requirementText: '',
      envelope: { maxBBox: [1, 1, 1], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
    })
    expect(result.ok).toBe(true)
    expect(result.commands).toEqual([])
    expect(result.message).toContain('尚未登记资产')
  })

  it('超时 → 无命令、原部件保留（A22）', async () => {
    const adapter = createScadAdapter({
      runner: timedOutRunner(),
      clock: createFakeClock(),
      ids: createFakeIds(),
      logger: silentLogger,
    })
    const result = await adapter.generate({
      componentId: 'arm_000001',
      baseRevision: 7,
      partType: 'arm_custom',
      parameters: {},
      requirementText: '',
      envelope: { maxBBox: [1, 1, 1], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
      assetId: 'ast_1',
    })
    expect(result.ok).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.commands).toEqual([])
    expect(result.errors[0]?.code).toBe('SCAD_E_TIMEOUT')
  })

  it('未安装 SimpleCADAPI → 入口不可用 + 安装指引（A20）', async () => {
    const adapter = createScadAdapter({
      runner: createFakeScadRunner({ available: false }),
      clock: createFakeClock(),
      ids: createFakeIds(),
      logger: silentLogger,
    })
    const probe = await adapter.probe()
    expect(probe.available).toBe(false)
    expect(probe.hint).toContain('simplecadapi')

    const result = await adapter.generate({
      componentId: 'arm_000001',
      baseRevision: 7,
      partType: 'arm_custom',
      parameters: {},
      requirementText: '',
      envelope: { maxBBox: [1, 1, 1], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
      assetId: 'ast_1',
    })
    expect(result.ok).toBe(false)
    expect(result.errors[0]?.code).toBe('SCAD_E_UNAVAILABLE')
  })

  it('非流形/几何检查失败 → 无命令（A21）', async () => {
    const adapter = createScadAdapter({
      runner: createFakeScadRunner(),
      clock: createFakeClock(),
      ids: createFakeIds(),
      logger: silentLogger,
      inspect: {
        check: () => ({
          ok: false,
          issues: [{ code: 'SCAD_E_NON_MANIFOLD', message: '壁厚 0.4 mm 小于最小可制造厚度', hint: '把 wallThickness 提到 ≥1.2 mm' }],
        }),
      },
    })
    const result = await adapter.generate({
      componentId: 'arm_000001',
      baseRevision: 7,
      partType: 'arm_custom',
      parameters: { wallThickness: 0.4 },
      requirementText: '',
      envelope: { maxBBox: [1, 1, 1], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
      assetId: 'ast_1',
    })
    expect(result.ok).toBe(false)
    expect(result.commands).toEqual([])
    expect(result.errors[0]?.code).toBe('SCAD_E_NON_MANIFOLD')
  })

  it('产物路径穿越 workspace → 拒绝', async () => {
    const runner = createFakeScadRunner({
      outcome: { files: { stl: '../evil.stl', glb: 'part.glb' }, stdoutTail: '' },
    })
    // 让子进程返回带穿越路径的响应
    runner.run = async (request: ScadRequest) => ({
      exitCode: 0,
      timedOut: false,
      files: { stl: '../evil.stl', glb: 'part.glb' },
      stdoutTail: JSON.stringify({
        schema: 'fastlda.scad.response/v1',
        requestId: request.requestId,
        ok: true,
        files: { stl: '../evil.stl', glb: 'part.glb' },
        measured: { bbox: [1, 1, 1], units: 'mm' },
      }),
      stderrTail: '',
      workspaceDirRef: 'workspace/scad_1',
    })

    const adapter = createScadAdapter({ runner, clock: createFakeClock(), ids: createFakeIds(), logger: silentLogger })
    const result = await adapter.generate({
      componentId: 'arm_000001',
      baseRevision: 7,
      partType: 'arm_custom',
      parameters: {},
      requirementText: '',
      envelope: { maxBBox: [1, 1, 1], mountPoint: [0, 0, 0], axis: [1, 0, 0] },
      assetId: 'ast_1',
    })
    expect(result.ok).toBe(false)
    expect(result.errors[0]?.code).toBe('SCAD_E_OUTPUT_UNSAFE')
  })
})

/* ────────────────────────── 主进程 IPC 边界 ────────────────────────── */

/** 退避立即触发、请求超时永不触发（避免超时计时器抢在 fetch 之前 reject） */
const idleTimers: TimerPort = createSelectiveTimers()

async function buildHandlers() {
  const { createAiIpcHandlers, bindAiIpcHandlers } = await import('../../apps/desktop/src/main/ai/ipc-handlers')
  const { AI_IPC } = await import('../../apps/desktop/src/main/ai/ipc-channels')

  const clock = createFakeClock()
  const ids = createFakeIds()
  const configFile = createMemoryConfigFile()
  const providers = createProviderStore({ file: configFile, clock, ids, logger: silentLogger })
  const secretFiles = createMemorySecretFiles()
  const secrets = createSecretManager({ backend: createFakeSecretBackend(), files: secretFiles, logger: silentLogger })
  const gateway = createFakeGateway()
  const lookup = createFakeLookup(createFakeDesign())
  const catalog = createDefaultCommandCatalog()
  const policy = createAiPolicy()
  const tools = createToolRegistry({ lookup, gateway, catalog, policy })
  const client = createModelClient({
    fetch: createScriptedFetch([
      {
        body: {
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  schema: 'fastlda.ai-plan/v1',
                  revision: 7,
                  intent: '改直径',
                  commands: [{ type: 'component.set_param', payload: { componentId: 'rot_000001', param: 'diameter', value: 900 } }],
                }),
              },
              finish_reason: 'stop',
            },
          ],
        },
      },
    ]),
    clock,
    timers: idleTimers,
    logger: silentLogger,
  })
  const service = createAiService({ providers, secrets, client, tools, catalog, lookup, gateway, policy, clock, ids, logger: silentLogger })

  const handlers = createAiIpcHandlers({ service, clearEphemeralSecrets: () => secrets.clearEphemeral() })
  const registered = new Map<string, (payload: unknown) => Promise<unknown>>()
  bindAiIpcHandlers(handlers, (channel, handler) => registered.set(channel, handler))

  return { registered, AI_IPC, configFile, secretFiles, gateway }
}

describe('主进程 AI IPC', () => {
  it('保存配置：返回值只有 hasSecret，明文密钥不进返回值/配置文件', async () => {
    const { registered, AI_IPC, configFile } = await buildHandlers()
    const handler = registered.get(AI_IPC.saveProvider)
    expect(handler).toBeDefined()

    const result = (await handler?.({
      name: '带密钥的服务',
      baseUrl: 'http://10.0.0.12:8000',
      model: 'Qwen2.5-14B-Instruct',
      authMode: 'bearer',
      secret: CANARY,
    })) as { hasSecret: boolean }

    expect(result.hasSecret).toBe(true)
    expect(JSON.stringify(result)).not.toContain('LEAKCANARY')
    expect(configFile.snapshot() ?? '').not.toContain('LEAKCANARY')
  })

  it('回合：返回 previewId，但绝不提交', async () => {
    const { registered, AI_IPC, gateway } = await buildHandlers()
    const saveHandler = registered.get(AI_IPC.saveProvider)
    await saveHandler?.({ name: '本地', baseUrl: '127.0.0.1:11434', model: 'qwen3:8b' })

    const run = registered.get(AI_IPC.runTurn)
    const turn = (await run?.({ text: '把直径改到 900' })) as { status: string; previewId?: string }
    expect(turn.status).toBe('ok')
    expect(turn.previewId).toBe('pv_test0001')
    expect(gateway.applied).toEqual([])
  })

  it('accept-preview 未带用户确认 → 拒绝（错误被包装成脱敏载荷）', async () => {
    const { registered, AI_IPC } = await buildHandlers()
    const accept = registered.get(AI_IPC.acceptPreview)
    const decision = (await accept?.({ previewId: 'pv_test0001', expectedRevision: 6 })) as {
      ok: boolean
      errorCode?: string
    }
    expect(decision.ok).toBe(false)
    expect(decision.errorCode).toBe('AI_E_PERMISSION_DENIED')
  })

  it('非法载荷被包装为脱敏错误对象（不抛出裸堆栈）', async () => {
    const { registered, AI_IPC } = await buildHandlers()
    const run = registered.get(AI_IPC.runTurn)
    expect(run).toBeDefined()
    const error = await Promise.resolve(run?.({ text: 123 })).catch((caught: unknown) => caught)
    expect(error).toBeDefined()
    expect(typeof (error as { code?: unknown }).code).toBe('string')
    expect(JSON.stringify(error)).not.toContain('LEAKCANARY')
  })
})
