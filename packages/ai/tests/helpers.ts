/**
 * 测试替身（全部在内存里，不碰文件系统、不碰网络、不碰时钟）
 *
 * 与 06 §6.2 测试红线一致：不依赖公网、真实密钥、用户真实目录；时间与随机全部固定种子。
 */

import type {
  AbortLike,
  AiPlanIssue,
  ChatCompletionResult,
  ClockPort,
  CommandGatewayPort,
  CommandResultLike,
  ComponentId,
  ContextComponent,
  ContextLink,
  ContextRelation,
  DesignCommand,
  DesignLookupPort,
  FetchLike,
  FetchResponseLike,
  IdFactoryPort,
  PreviewSessionLike,
  ProviderProfile,
  ScadOutputKind,
  ScadRequest,
  ScadRunOutcome,
  ScadRunnerPort,
  TimerPort,
  AvailableRule,
  CommandWarningLike,
} from '../src/index'
import { createDefaultCommandCatalog } from '../src/index'

/* ────────────────────────── 时钟 / ID / 计时器 ────────────────────────── */

export function createFakeClock(start = 1_700_000_000_000): ClockPort & { advance(ms: number): void } {
  let current = start
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
    },
  }
}

export function createFakeIds(): IdFactoryPort {
  const counters = new Map<string, number>()
  return {
    next(kind: string): string {
      const next = (counters.get(kind) ?? 0) + 1
      counters.set(kind, next)
      return `${kind}_test${String(next).padStart(6, '0')}`
    },
  }
}

/** 计时器替身：不真正等待，`runAll()` 手动推进 */
export function createFakeTimers(): TimerPort & { runAll(): void; pending(): number } {
  let queue: { fn: () => void; cancelled: boolean }[] = []
  return {
    schedule(fn) {
      const entry = { fn, cancelled: false }
      queue.push(entry)
      return () => {
        entry.cancelled = true
      }
    },
    runAll() {
      const current = queue
      queue = []
      for (const entry of current) {
        if (!entry.cancelled) entry.fn()
      }
    },
    pending: () => queue.filter((entry) => !entry.cancelled).length,
  }
}

/**
 * **选择性**计时器替身（默认用于大部分用例）：
 * 只让"短延迟"（重试退避，如 250 ms）立刻触发，而**请求超时**（`timeoutMs`，默认 60 s）永不触发。
 *
 * 为什么需要它：`TimerPort` 同时承载两件事——① 请求超时；② 重试退避 sleep。
 * 若一律"立即触发"，超时计时器会在 fetch 之前就 reject，导致任何网络异常都被误分类为
 * `AI_E_TIMEOUT`（这正是先前两个用例失败的原因）。真实定时器不会这样，替身也不该这样。
 */
export function createSelectiveTimers(fireBelowMs = 10_000): TimerPort {
  return {
    schedule(fn, ms) {
      if (typeof ms === 'number' && ms < fireBelowMs) fn()
      return () => undefined
    },
  }
}

/** 永不触发的计时器：用于"超时不该发生"的用例（等价于 `timeoutMs` 远大于测试时间） */
export function createNeverTimers(): TimerPort {
  return { schedule: () => () => undefined }
}

/** 立即触发的计时器：专门用于**验证超时分类**的用例（配合永不返回的 fetch） */
export const immediateTimers: TimerPort = {
  schedule(fn) {
    fn()
    return () => undefined
  },
}

export const noopAborter = {
  create(): AbortLike {
    return { signal: undefined, abort: () => undefined }
  },
}

/* ────────────────────────── fetch 替身 ────────────────────────── */

export interface RecordedRequest {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

export interface ScriptedResponse {
  status?: number
  body: unknown
  /** 直接返回原始文本（用于非法 JSON 场景） */
  rawText?: string
}

export function createScriptedFetch(script: ScriptedResponse[]): FetchLike & { requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = []
  let index = 0
  const fetchImpl = (async (url: string, init): Promise<FetchResponseLike> => {
    const body = init.body.length === 0 ? {} : (JSON.parse(init.body) as Record<string, unknown>)
    requests.push({ url, headers: init.headers, body })
    const entry = script[Math.min(index, script.length - 1)]
    index += 1
    if (entry === undefined) throw new Error('没有更多脚本响应')
    const status = entry.status ?? 200
    const text = entry.rawText ?? JSON.stringify(entry.body)
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
    }
  }) as FetchLike & { requests: RecordedRequest[] }
  fetchImpl.requests = requests
  return fetchImpl
}

export function completion(options: {
  content?: string
  toolCalls?: { name: string; arguments: string }[]
}): ChatCompletionResult {
  return {
    content: options.content ?? '',
    toolCalls: (options.toolCalls ?? []).map((call, index) => ({
      id: `call_${index}`,
      type: 'function' as const,
      function: { name: call.name, arguments: call.arguments },
    })),
    finishReason: 'stop',
    usage: { promptTokens: 1, completionTokens: 1, cachedTokens: null },
    status: 200,
    latencyMs: 1,
    requestShape: { sentTools: false, sentToolChoice: 'none', sentJsonSchema: false, sentImage: false },
  }
}

/* ────────────────────────── 设计只读视图替身 ────────────────────────── */

export function makeComponent(overrides: Partial<ContextComponent> & { id: string; type: string }): ContextComponent {
  return {
    id: overrides.id,
    type: overrides.type,
    name: overrides.name ?? overrides.id,
    parentId: overrides.parentId ?? null,
    order: overrides.order ?? 0,
    frame: overrides.frame ?? { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: overrides.params ?? {},
    ...(overrides.role === undefined ? {} : { role: overrides.role }),
    ...(overrides.paramSources === undefined ? {} : { paramSources: overrides.paramSources }),
    ...(overrides.assetId === undefined ? {} : { assetId: overrides.assetId }),
    ...(overrides.mount === undefined ? {} : { mount: overrides.mount }),
    ...(overrides.tags === undefined ? {} : { tags: overrides.tags }),
    ...(overrides.notes === undefined ? {} : { notes: overrides.notes }),
  }
}

export interface FakeDesign {
  revision: number
  components: ContextComponent[]
  relations: ContextRelation[]
  links: ContextLink[]
  selection: ComponentId[]
  availableRules: AvailableRule[]
  warnings: CommandWarningLike[]
}

export function createFakeDesign(overrides: Partial<FakeDesign> = {}): FakeDesign {
  return {
    revision: overrides.revision ?? 7,
    components: overrides.components ?? [
      makeComponent({ id: 'body_000001', type: 'body', name: '机身', params: { length: 600 } }),
      makeComponent({ id: 'arm_000001', type: 'arm', parentId: 'body_000001', name: '左机臂', params: { length: 420 } }),
      makeComponent({ id: 'rot_000001', type: 'rot', parentId: 'arm_000001', name: '左前旋翼', params: { diameter: 800 } }),
      makeComponent({ id: 'rot_000002', type: 'rot', parentId: 'arm_000001', name: '左后旋翼', params: { diameter: 800 } }),
    ],
    relations: overrides.relations ?? [],
    links: overrides.links ?? [],
    selection: overrides.selection ?? ['rot_000001', 'rot_000002'],
    availableRules:
      overrides.availableRules ?? [
        {
          kind: 'coaxial',
          fields: [{ name: 'spacingMm', type: 'number', default: 260, min: 60, max: 900 }],
          memberCount: { exact: 2 },
        },
      ],
    warnings: overrides.warnings ?? [],
  }
}

export function createFakeLookup(design: FakeDesign = createFakeDesign()): DesignLookupPort {
  return {
    getRevision: () => design.revision,
    getComponent: (id) => design.components.find((component) => component.id === id) ?? null,
    listComponents: () => design.components.slice(),
    getRelation: (id) => design.relations.find((relation) => relation.id === id) ?? null,
    listRelations: () => design.relations.slice(),
    getLink: (id) => design.links.find((link) => link.id === id) ?? null,
    listAvailableRules: () => design.availableRules.slice(),
    getSelection: () => design.selection.slice(),
    validate: () => design.warnings.slice(),
  }
}

/* ────────────────────────── 命令网关替身 ────────────────────────── */

export interface FakeGateway extends CommandGatewayPort {
  previews: { commands: DesignCommand[]; opts: { source: string; baseRevision: number; label?: string } }[]
  applied: { previewId: string; expectedRevision: number }[]
  rejected: string[]
  /** 让 applyPreview 返回指定失败结果 */
  nextApplyResult: CommandResultLike | null
  /** 让 preview 返回内核"失败即返回"的 CommandResult（对齐 bus.preview 的真实形态） */
  nextPreviewResult: CommandResultLike | null
  nextPreviewError: Error | null
  /** 让 rejectPreview 返回失败结果（预览不存在） */
  nextRejectResult: CommandResultLike | null
}

export function createFakeGateway(options: { previewId?: string } = {}): FakeGateway {
  const previewId = options.previewId ?? 'pv_test0001'
  const gateway: FakeGateway = {
    previews: [],
    applied: [],
    rejected: [],
    nextApplyResult: null,
    nextPreviewResult: null,
    nextPreviewError: null,
    nextRejectResult: null,
    preview(commands, opts): PreviewSessionLike | CommandResultLike {
      if (gateway.nextPreviewError !== null) {
        const error = gateway.nextPreviewError
        gateway.nextPreviewError = null
        throw error
      }
      if (gateway.nextPreviewResult !== null) {
        const result = gateway.nextPreviewResult
        gateway.nextPreviewResult = null
        return result
      }
      gateway.previews.push({ commands, opts })
      return {
        id: previewId,
        baseRevision: opts.baseRevision,
        commands,
        affectedIds: commands.flatMap((command) => collectIds(command.payload)),
        warnings: [],
        diff: [],
      }
    },
    applyPreview(id, expectedRevision) {
      if (gateway.nextApplyResult !== null) {
        const result = gateway.nextApplyResult
        gateway.nextApplyResult = null
        return result
      }
      gateway.applied.push({ previewId: id, expectedRevision })
      return { ok: true, revision: expectedRevision + 1, transactionId: 'tx_1', affectedIds: [], warnings: [] }
    },
    rejectPreview(id) {
      if (gateway.nextRejectResult !== null) {
        const result = gateway.nextRejectResult
        gateway.nextRejectResult = null
        return result
      }
      gateway.rejected.push(id)
      return undefined
    },
  }
  return gateway
}

function collectIds(payload: Record<string, unknown>): ComponentId[] {
  const ids: ComponentId[] = []
  const push = (value: unknown): void => {
    if (typeof value === 'string' && /^(body|arm|rot|prop|duct|wing|asm|motor|misc)_/.test(value)) ids.push(value)
  }
  for (const key of Object.keys(payload)) {
    const value = payload[key]
    if (Array.isArray(value)) value.forEach(push)
    else push(value)
  }
  return ids
}

/* ────────────────────────── SimpleCADAPI 子进程替身 ────────────────────────── */

export function createFakeScadRunner(options: {
  available?: boolean
  outcome?: Partial<ScadRunOutcome>
  response?: Record<string, unknown>
} = {}): ScadRunnerPort & { requests: ScadRequest[] } {
  const requests: ScadRequest[] = []
  const runner = {
    requests,
    async probe() {
      return options.available === false
        ? { available: false, reason: '未检测到 simplecadapi' }
        : { available: true, sdkVersion: '2.2.7b1' }
    },
    async run(request: ScadRequest): Promise<ScadRunOutcome> {
      requests.push(request)
      const files: Partial<Record<ScadOutputKind, string>> =
        options.outcome?.files ?? { stl: 'part.stl', glb: 'part.glb' }
      const payload =
        options.response ??
        {
          schema: 'fastlda.scad.response/v1',
          requestId: request.requestId,
          ok: true,
          files,
          measured: { bbox: [420, 48.2, 48.1], units: 'mm', volumeMm3: 128900 },
          provenance: {
            sdk: 'simplecadapi',
            sdkVersion: '2.2.7b1',
            script: 'part.py',
            scriptHash: 'sha256:deadbeef',
            requirementTextHash: 'sha256:cafebabe',
            generatedAtMs: 1,
          },
        }
      return {
        exitCode: 0,
        timedOut: false,
        files,
        stdoutTail: JSON.stringify(payload),
        stderrTail: '',
        workspaceDirRef: 'workspace/scad_1',
        ...options.outcome,
      }
    },
  }
  return runner
}

/* ────────────────────────── Profile 工厂 ────────────────────────── */

export const silentLogger = {
  log: () => undefined,
  records: () => [],
}

export function makeProfile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    schema: 'fastlda.ai.provider/v1',
    id: 'prov_test0001',
    name: '测试服务',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'test-model',
    auth: { mode: 'none', secretRef: null },
    capabilities: {
      tools: 'unverified',
      toolChoice: 'none',
      jsonSchema: 'unverified',
      vision: 'unverified',
      streaming: 'unverified',
    },
    params: {
      temperature: 0.2,
      topP: null,
      maxTokens: 2048,
      timeoutMs: 60_000,
      maxRetries: 1,
      parallelToolCalls: false,
      reasoningEffort: null,
    },
    transport: { proxy: 'system', verifyTLS: true },
    ui: { imageSendingAllowed: false, showAdvanced: false },
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    ...overrides,
  }
}

export function issueCodes(issues: AiPlanIssue[]): string[] {
  return issues.map((issue) => issue.code)
}

/** 默认命令目录（测试里多处需要） */
export const catalog = createDefaultCommandCatalog()
