/** 真实 Step 对照评测：有限 Electron 宿主、正式安全配置、真实几何验收、逐次脱敏结果。 */
import { app } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createCommandBus, cloneDocument, loadDesignDocument, serializeDesignDocument, validateDocument } from '@fastlda/core'
import type { FastLDACommandBus } from '@fastlda/core'
import { compileDesignTreeGen, getModelingContext, measureGeometry, parseLlmDesignText, validateDesignCandidate, type FastLDADocument } from '@fastlda/io'
import type { AiTurnResult, ContextComponent, ContextLink, ContextRelation, DesignLookupPort, HarnessRunEvent, ToolRegistry } from '@fastlda/ai'
import { createCommandGateway, createElectronAiModule } from '../apps/desktop/src/main/ai/index'
import { createNativeTools, type NativeToolRegistry } from '../apps/desktop/src/main/ai/harness/native-tools'
import { ParametricCandidateLedger } from '../packages/ui/src/session/parametric-candidates'
import { finalizeParametricCandidate, inspectParametricCandidateWorkflow, previewParametricCandidate, type ParametricWorkflowBus } from '../packages/ui/src/session/parametric-workflow'
import { previewFuseFilletWorkflow } from '../packages/ui/src/session/fairing-workflow'
import { createFairingGeometryPort } from '../apps/desktop/src/renderer/src/bridge/fairing-port'
import { evaluateNativeCandidateDocument, type NativeModelingManifest, type NativeModelingTask } from './fastlda-native-eval'

const ROOT = process.cwd()
const OUT_DEFAULT = resolve(ROOT, 'tmp/step-native-eval')
const MODEL_TASK_IDS = ['B01', 'B02', 'B03', 'B04', 'C01', 'C02', 'C03', 'C04'] as const
const BASE_TOOLS = [
  'design.get_state', 'design.get_selection', 'design.list_parts', 'design.query_spatial',
  'design.get_available_rules', 'design.validate', 'design.preview_commands', 'design.reject_preview',
]
const OBSERVE_TOOLS = ['design.get_modeling_context', 'geometry.measure']
const CANDIDATE_TOOLS = ['design.preview_parametric_edit', 'design.inspect_candidate', 'design.finalize_candidate', 'design.fuse_fillet']
type Variant = 'B0' | 'B1' | 'B2'
type Effort = 'medium' | 'high'
interface Options {
  taskIds: string[]
  variants: Variant[]
  efforts: Effort[]
  outputDir: string
  force: boolean
  probeOnly: boolean
}
interface TurnRecord {
  status: AiTurnResult['status']
  ok: boolean
  actualModel: string | null | undefined
  modelCalls: number | undefined
  repairAttemptsUsed: number
  usage: AiTurnResult['usage']
  cost: AiTurnResult['cost']
  assistantText?: string
  degraded?: AiTurnResult['degraded']
  previewId?: string
  toolNames: string[]
  commandTypes: string[]
  commands?: AiTurnResult['commands']
  issues?: AiTurnResult['issues']
  candidateText?: string
  reasoningEventCount: number
  reasoningCharacters: number
}
interface EpisodeRecord {
  schema: 'fastlda.step-native-episode/v1'
  taskId: string
  variant: Variant
  mode: 'approval' | 'auto'
  requestedEffort: Effort
  requestedModel: 'step-5'
  actualModels: string[]
  status: 'passed' | 'failed'
  prompt: string[]
  turns: TurnRecord[]
  failures: { code: string; message: string }[]
  modelCalls: number
  repairAttemptsUsed: number
  usage: { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null }
  estimatedCostCny: number | null
  final?: ReturnType<typeof evaluateNativeCandidateDocument>
}

function parseList<T extends string>(value: string | undefined, fallback: readonly T[]): T[] {
  return (value ? value.split(',') : fallback).map(item => item.trim() as T).filter(Boolean)
}
function options(argv: string[]): Options {
  const value = (name: string): string | undefined => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  return {
    taskIds: parseList(value('tasks'), MODEL_TASK_IDS),
    variants: parseList(value('variants'), ['B0', 'B1', 'B2'] as const),
    efforts: parseList(value('efforts'), ['medium', 'high'] as const),
    outputDir: value('out') ? resolve(ROOT, value('out')!) : OUT_DEFAULT,
    force: argv.includes('--force'),
    probeOnly: argv.includes('--probe-only'),
  }
}
function enabledTools(variant: Variant): string[] {
  return [...BASE_TOOLS, ...(variant === 'B0' ? [] : OBSERVE_TOOLS), ...(variant === 'B2' ? CANDIDATE_TOOLS : [])]
}
function promptFor(taskId: string): string[] {
  const arm1 = 'arm_00000000000000000000000001'
  const arm2 = 'arm_00000000000000000000000002'
  const rot1 = 'rot_00000000000000000000000001'
  const rot2 = 'rot_00000000000000000000000002'
  const body = 'body_00000000000000000000000001'
  const preserve = `保持 ${body}、${arm2}、${rot2} 及其他非目标内容不变。`
  const prompts: Record<string, string[]> = {
    A01: ['创建一个机身，length=220 mm、width=90 mm、height=60 mm，世界位置为 [0,0,40]。'],
    UI_QUAD: ['创建一个四旋翼无人机，整机包络盒尺寸为 1000 mm × 1000 mm × 300 mm（即 1 m × 1 m × 30 cm）。'],
    UI_QUAD_DJI: ['创建一个四旋翼无人机，尺寸接近 DJI 悟 2。'],
    UI_EH216: ['帮我建模一架类似亿航 EH216 的载人多旋翼飞机，采用 8 组共轴、总计 16 个旋翼的布局。'],
    B01: [`将部件 ${rot1} 的 diameter 改为 280 mm。${preserve}`],
    B02: [`将部件 ${arm1} 的 diameter 改为 20 mm。${preserve}`],
    B03: [`仅将部件 ${rot1} 的局部 frame.position 改为 [180,0,24]，保持其 rotationDeg 和其他非目标内容不变。`],
    B04: [
      `第一步：将 ${rot1} 的 diameter 改为 300 mm，保持其他非目标内容不变。`,
      `第二步：在上一修改已接受并重开项目后，将 ${rot1} 的 bladeCount 改为 3；保留 diameter=300，其他非目标内容不变。`,
    ],
    C01: [`以 yz 平面、原点 [0,0,0] 镜像复制 ${rot1}，linkPolicy=independent，形成 mirror 关系；旋向按原生规则处理。${preserve}`],
    C02: [`以 ${arm1} 为源创建总数 4 的 z 轴环形阵列，center=[0,0,40]、radiusMm=400、startAngleDeg=0、rotateMembers=true、linkPolicy=independent。${preserve}`],
    C03: [`为 ${rot1} 创建共轴旋翼，spacingMm=120、alternateSpin=true、linkPolicy=independent。${preserve}`],
    C04: [`为 ${arm1} 和 ${arm2} 建立 array 关系：layoutMode=linear、count=2、direction=[0,1,0]、spacingMm=500、linkPolicy=independent。`],
  }
  return prompts[taskId] ?? [`完成任务 ${taskId}，并满足给定验收条件。`]
}
function workflowBus(bus: FastLDACommandBus): ParametricWorkflowBus {
  return {
    document: () => bus.document(),
    revision: () => bus.revision(),
    preview: (commands, opts) => bus.preview(commands, opts),
    rejectPreview: id => bus.rejectPreview(id),
  }
}
function nativeRegistry(bus: FastLDACommandBus, ledger: ParametricCandidateLedger, events: HarnessRunEvent[] = []): ToolRegistry {
  let registry: NativeToolRegistry
  const dispatch = (event: HarnessRunEvent): unknown => {
    if (event.type !== 'native.call' || !event.callId || !event.toolName) return undefined
    try {
      const name = event.toolName
      const args = event.args ?? {}
      if (name === 'design.get_modeling_context') return getModelingContext(bus.document(), args)
      if (name === 'geometry.measure') return measureGeometry(bus.document(), args)
      if (name === 'design.fuse_fillet') {
        void previewFuseFilletWorkflow(workflowBus(bus), args as never, createFairingGeometryPort()).then(evaluated => {
          registry.resolve(event.callId!, {
            intent: evaluated.intent, evidence: evaluated.evidence,
            preview: {
              previewId: evaluated.preview.id, baseRevision: evaluated.preview.baseRevision,
              commands: evaluated.preview.commands, affectedIds: evaluated.preview.affectedIds,
              warnings: evaluated.preview.warnings, diff: evaluated.preview.diff,
            },
          })
        }).catch(error => {
          registry.resolve(event.callId!, {
            ok: false,
            code: typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : 'E_FAIRING_FAILED',
            message: error instanceof Error ? error.message : String(error),
          })
        })
        return undefined
      }
      if (name === 'design.preview_parametric_edit') return previewParametricCandidate(workflowBus(bus), ledger, args)
      if (name === 'design.inspect_candidate') return inspectParametricCandidateWorkflow(workflowBus(bus), ledger, args)
      if (name === 'design.finalize_candidate') {
        const finalized = finalizeParametricCandidate(workflowBus(bus), ledger, args)
        return {
          intent: finalized.intent,
          preview: {
            previewId: finalized.preview.id,
            baseRevision: finalized.preview.baseRevision,
            commands: finalized.preview.commands,
            affectedIds: finalized.preview.affectedIds,
            warnings: finalized.preview.warnings,
            diff: finalized.preview.diff,
          },
        }
      }
      return { ok: false, code: 'E_NATIVE_UNKNOWN', message: name }
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : 'E_NATIVE_FAILED'
      return { ok: false, code, message: error instanceof Error ? error.message : String(error) }
    }
  }
  registry = createNativeTools({
    emit: event => {
      const response = dispatch(event)
      if (event.type === 'native.call' && event.callId) queueMicrotask(() => registry.resolve(event.callId!, response))
    },
    approvals: { request: async request => {
      events.push({ type: 'notice', aiRunId: request.context.aiRunId, sessionId: request.context.sessionId, timestampMs: Date.now(), message: `评测审批请求：${request.toolName}` })
      return true
    } },
  })
  return registry
}
function lookup(bus: FastLDACommandBus): DesignLookupPort {
  return {
    getRevision: () => bus.revision(),
    getComponent: (id: string) => (bus.document().components[id] as unknown as ContextComponent | undefined) ?? null,
    listComponents: () => Object.values(bus.document().components) as unknown as ContextComponent[],
    getRelation: (id: string) => (bus.document().relations[id] as unknown as ContextRelation | undefined) ?? null,
    listRelations: () => Object.values(bus.document().relations) as unknown as ContextRelation[],
    getLink: (id: string) => (bus.document().links[id] as unknown as ContextLink | undefined) ?? null,
    listAvailableRules: () => [],
    getSelection: () => [],
    validate: () => bus.validate(),
    validateDocument: () => validateDocument(bus.document()),
    violations: () => bus.violations(),
  }
}
function diagnosticFetch(): typeof fetch {
  return async (input, init) => {
    const mode = process.env.FASTLDA_STEP_PARAM_MODE
    if (mode) {
      try {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (mode === 'no-thinking') delete body.thinking
        if (mode === 'no-strict') {
          const format = body.response_format as Record<string, unknown> | undefined
          const schema = format?.json_schema as Record<string, unknown> | undefined
          if (schema) schema.strict = false
        }
        if (mode === 'json-object') body.response_format = { type: 'json_object' }
        if (mode === 'no-response-format') delete body.response_format
        init = { ...init, body: JSON.stringify(body) }
      } catch { /* 消融只改合成请求，不影响其他流量。 */ }
    }
    let requestShape: Record<string, unknown> = {}
    try {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const responseFormat = body.response_format as Record<string, unknown> | undefined
      const jsonSchema = responseFormat?.json_schema as Record<string, unknown> | undefined
      requestShape = {
        model: body.model, max_tokens: body.max_tokens, reasoning_effort: body.reasoning_effort,
        thinking: body.thinking, stream: body.stream, responseFormatType: responseFormat?.type,
        strict: jsonSchema?.strict, toolChoice: body.tool_choice,
        toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
      }
    } catch { /* 只保留安全请求形态，不输出正文或密钥。 */ }
    console.log(JSON.stringify({ stage: 'http-request', requestShape }))
    const response = await fetch(input, init)
    if (!response.ok) {
      const text = await response.clone().text()
      console.log(JSON.stringify({
        stage: 'http-error', status: response.status, requestShape,
        response: text.replace(/ak-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 1600),
      }))
    }
    return response
  }
}
async function createService(bus: FastLDACommandBus, ledger: ParametricCandidateLedger, variant: Variant, events: HarnessRunEvent[] = []) {
  return createElectronAiModule({
    appDataDir: app.getPath('appData'),
    appVersion: 'step-native-eval',
    gateway: createCommandGateway(bus as unknown as Parameters<typeof createCommandGateway>[0]),
    fetchImpl: diagnosticFetch(),
    lookup: lookup(bus),
    hostTools: nativeRegistry(bus, ledger, events),
    deferPreview: true,
    disableFileLog: true,
    onEvent: event => events.push(event),
    harnessInstructions: () => (variant === 'B0'
      ? '本评测只允许实际提供的低层读取与 design.preview_commands，不存在候选测量工具。'
      : variant === 'B1'
        ? '优先用 design.get_modeling_context 与 geometry.measure 取得证据；本组没有候选修复工作流。'
        : '参数编辑优先走 preview_parametric_edit → inspect_candidate → 有界修复 → finalize_candidate；其他操作仍可用 preview_commands。只能使用实际提供工具。')
      + '；component.mirror 的 plane 只能是小写 xy/xz/yz，component.array 的 axis 只能是小写 x/y/z，layoutMode 只能是小写 linear/circular。',
  })
}
async function selectProvider(service: Awaited<ReturnType<typeof createService>>['service']) {
  const baseUrl = process.env.FASTLDA_STEP_BASE_URL?.trim()
  const credential = process.env.FASTLDA_STEP_API_KEY?.trim()
  let providers = await service.listProviders()
  if (baseUrl && credential) {
    const existing = providers.find(item => item.profile.baseUrl === baseUrl && item.profile.model === 'step-5')
    if (existing) await service.updateProvider(existing.profile.id, { secret: credential, model: 'step-5', authMode: 'bearer' })
    else await service.saveProvider({
      name: 'StepThesis 科研通道', baseUrl, model: 'step-5', secret: credential, makeDefault: false,
      authMode: 'bearer', params: { maxTokens: 8192, timeoutMs: 120_000, maxRetries: 0 },
    })
    providers = await service.listProviders()
  }
  const status = await service.getStatus()
  const selected = baseUrl
    ? providers.find(item => item.profile.baseUrl === baseUrl && item.profile.model === 'step-5') ?? null
    : providers.find(item => item.profile.id === status.defaultProviderId && item.profile.model === 'step-5')
      ?? providers.find(item => item.profile.model === 'step-5')
      ?? providers.find(item => item.profile.id === status.defaultProviderId)
      ?? providers[0]
      ?? null
  if (selected && selected.hasSecret && selected.profile.auth.mode === 'none') {
    return service.updateProvider(selected.profile.id, { authMode: 'bearer' })
  }
  return selected
}
function turnRecord(turn: AiTurnResult, events: HarnessRunEvent[] = []): TurnRecord & { thoughtSummaries: string[]; notices: string[] } {
  return {
    status: turn.status,
    ok: turn.ok,
    actualModel: turn.actualModel,
    modelCalls: turn.modelCalls,
    repairAttemptsUsed: turn.repairAttemptsUsed,
    usage: turn.usage,
    cost: turn.cost,
    ...(turn.assistantText ? { assistantText: turn.assistantText.slice(0, 2000) } : {}),
    ...(turn.degraded ? { degraded: turn.degraded } : {}),
    ...(turn.previewId ? { previewId: turn.previewId } : {}),
    toolNames: [...new Set(events.map(event => event.toolName).filter((name): name is string => typeof name === 'string'))],
    commandTypes: [...new Set((turn.commands ?? []).map(command => command.type))],
    ...(turn.commands ? { commands: turn.commands } : {}),
    ...(turn.issues ? { issues: turn.issues } : {}),
    ...(turn.candidateText ? { candidateText: turn.candidateText.slice(0, 1_500_000) } : {}),
    thoughtSummaries: events.filter(event => event.type === 'thought.summary' && event.message).map(event => event.message!),
    reasoningEventCount: events.filter(event => event.type === 'model.reasoning').length,
    reasoningCharacters: events.filter(event => event.type === 'model.reasoning').at(-1)?.message?.length ?? 0,
    notices: events.filter(event => event.type === 'notice' && event.message).map(event => event.message!),
  }
}
function inferCreated(task: NativeModelingTask, initial: FastLDADocument, candidate: FastLDADocument): Record<string, string> {
  const created: Record<string, string> = {}
  const newIds = Object.keys(candidate.components).filter(id => initial.components[id] === undefined)
  const refs = [...(task.acceptance ?? []), ...(task.nativeChecks ?? [])]
  for (const rule of refs) {
    for (const value of Object.values(rule as Record<string, unknown>)) {
      if (typeof value !== 'string' || !value.startsWith('$created:')) continue
      const key = value.slice('$created:'.length)
      const sourceId = key.endsWith(':copy') ? key.slice(0, -':copy'.length) : key
      const sourceType = initial.components[sourceId]?.type
      const matches = newIds.filter(id => candidate.components[id]?.type === sourceType)
      if (sourceType && matches.length === 1) created[key] = matches[0]!
    }
  }
  return created
}
function stageTask(task: NativeModelingTask, stage: number): NativeModelingTask {
  if (task.id !== 'B04') return task
  return {
    ...task,
    acceptance: stage === 0
      ? [{ check: 'param_equals', ref: 'rot_00000000000000000000000001', param: 'diameter', equals: 300 }]
      : task.acceptance,
    // 版本增量只能在两次候选都被接受后相对原始文档验收，不能要求第二次预览提前达到终态。
    nativeChecks: (task.nativeChecks ?? []).filter(rule => rule.check !== 'revision_delta'),
  }
}
function evaluationMode(): 'approval' | 'auto' {
  return process.env.FASTLDA_STEP_MODE === 'auto' ? 'auto' : 'approval'
}
async function runStage(input: {
  task: NativeModelingTask
  stage: number
  variant: Variant
  effort: Effort
  bus: FastLDACommandBus
  prompt: string
}): Promise<{ turn?: AiTurnResult; failure?: { code: string; message: string }; created: Record<string, string>; events: HarnessRunEvent[]; evaluation?: ReturnType<typeof evaluateNativeCandidateDocument> }> {
  const { task, stage, variant, effort, bus, prompt } = input
  const events: HarnessRunEvent[] = []
  const ledger = new ParametricCandidateLedger()
  const module = await createService(bus, ledger, variant, events)
  try {
    const provider = await selectProvider(module.service)
    if (!provider) return { failure: { code: 'AI_E_NOT_CONFIGURED', message: '没有可用模型服务' }, created: {}, events }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10 * 60_000)
    let turn: AiTurnResult
    try {
      turn = await module.service.runTurn({
        text: prompt,
        providerId: provider.profile.id,
        reasoningEffort: effort,
        mode: evaluationMode(),
        sessionId: `${task.id}-${stage}-${variant}-${effort}`,
        history: [],
        enabledTools: enabledTools(variant),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeout)
    }
    if (!turn.ok) return { turn, failure: { code: turn.degraded?.code ?? 'E_MODEL_TURN', message: turn.degraded?.message ?? '模型回合失败' }, created: {}, events }
    let preview = turn.previewId ? bus.readPreview(turn.previewId) : null
    if (!preview && turn.candidateText) {
      try {
        const parsed = parseLlmDesignText(turn.candidateText, { mode: 'design-tree-gen' })
        const compiled = compileDesignTreeGen(parsed.value, {
          seed: `${task.id}-${stage}-${variant}-${effort}`,
          appVersion: 'step-native-eval', createdAtMs: 0, baseRevision: bus.revision(), sourceHash: parsed.sourceHash,
        })
        if (!compiled.ok || !compiled.document) {
          return { turn, failure: { code: compiled.issues[0]?.code ?? 'E_CANDIDATE_COMPILE', message: compiled.issues[0]?.message ?? '生成树编译失败' }, created: {}, events }
        }
        const validation = validateDesignCandidate(compiled.document, { acceptance: compiled.acceptance, idMap: compiled.idMap, validationMode: 'strict' })
        if (!validation.ok) {
          return { turn, failure: { code: validation.issues.find(issue => issue.severity === 'error')?.code ?? 'E_CANDIDATE_INVALID', message: validation.issues.find(issue => issue.severity === 'error')?.message ?? '生成树几何校验失败' }, created: {}, events }
        }
        const created = bus.preview([{
          schema: 'fastlda.command/v1', type: 'doc.import_candidate', source: 'ai', baseRevision: bus.revision(),
          payload: { candidate: compiled.document, sourceFormat: 'design-tree-gen', contentHash: validation.contentHash, schemaHash: compiled.schemaHash },
        }], { source: 'ai', baseRevision: bus.revision(), label: `${task.id}-${variant}` })
        if ('ok' in created) return { turn, failure: { code: created.error?.code ?? 'E_PREVIEW_FAILED', message: created.error?.message ?? '生成树预览失败' }, created: {}, events }
        preview = created
      } catch (error) {
        return { turn, failure: { code: 'E_CANDIDATE_COMPILE', message: error instanceof Error ? error.message : String(error) }, created: {}, events }
      }
    }
    if (!preview && turn.commands?.length) {
      const created = bus.preview(turn.commands, { source: 'ai', baseRevision: bus.revision(), label: `${task.id}-${variant}` })
      if ('ok' in created) return { turn, failure: { code: created.error?.code ?? 'E_PREVIEW_FAILED', message: created.error?.message ?? '候选预览失败' }, created: {}, events }
      preview = created
    }
    if (!preview) return { turn, failure: { code: 'E_NO_VALID_PREVIEW', message: '模型没有留下可验收的候选或没有完成 finalize' }, created: {}, events }
    const initial = bus.document()
    const currentTask = stageTask(task, stage)
    const created = inferCreated(currentTask, initial, preview.shadowDocument)
    const expectedHistory = task.id === 'B04' && stage === 1 ? 2 : 1
    const evaluation = evaluateNativeCandidateDocument(currentTask, initial, preview.shadowDocument, created, expectedHistory)
    if (!evaluation.ok) return { turn, failure: evaluation.failures[0] ?? { code: 'E_VALIDATION_FAILED', message: '候选未通过验收' }, created: {}, events, evaluation }
    const applied = bus.applyPreview(preview.id, preview.baseRevision)
    if (!applied.ok) return { turn, failure: { code: applied.error?.code ?? 'E_APPLY_FAILED', message: applied.error?.message ?? '模拟用户接受失败' }, created: {}, events }
    return { turn, created: { ...created, ...(applied.created ?? {}) }, events }
  } finally {
    await module.dispose()
  }
}
async function runEpisode(task: NativeModelingTask, initial: FastLDADocument, variant: Variant, effort: Effort, outputDir: string): Promise<EpisodeRecord> {
  const prompts = promptFor(task.id)
  const turns: TurnRecord[] = []
  const failures: { code: string; message: string }[] = []
  const actualModels = new Set<string>()
  const created: Record<string, string> = {}
  let bus = createCommandBus(cloneDocument(initial))
  let final: ReturnType<typeof evaluateNativeCandidateDocument> | undefined
  let modelCalls = 0
  let repairAttemptsUsed = 0
  let cost = 0
  let costComplete = true
  const usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 }
  const usageComplete = { promptTokens: true, completionTokens: true, cachedTokens: true }

  for (let stage = 0; stage < prompts.length; stage += 1) {
    const stageResult = await runStage({ task, stage, variant, effort, bus, prompt: prompts[stage]! })
    if (stageResult.turn) {
      const turn = stageResult.turn
      turns.push(turnRecord(turn, stageResult.events))
      if (turn.actualModel) actualModels.add(turn.actualModel)
      modelCalls += turn.modelCalls ?? 0
      repairAttemptsUsed += turn.repairAttemptsUsed
      for (const key of ['promptTokens', 'completionTokens', 'cachedTokens'] as const) {
        const value = turn.usage?.[key]
        if (typeof value === 'number') usage[key] += value
        else usageComplete[key] = false
      }
      if (typeof turn.cost?.totalCny === 'number') cost += turn.cost.totalCny
      else costComplete = false
    }
    Object.assign(created, stageResult.created)
    if (stageResult.evaluation) final = stageResult.evaluation
    if (stageResult.failure) {
      failures.push(stageResult.failure)
      break
    }
    if (task.id === 'B04' && stage === 0) {
      const loaded = loadDesignDocument(serializeDesignDocument(bus.document()))
      if (!loaded.ok || !loaded.document) {
        failures.push({ code: loaded.error?.code ?? 'E_REOPEN_FAILED', message: loaded.error?.message ?? '重开失败' })
        break
      }
      bus = createCommandBus(cloneDocument(loaded.document))
    }
  }
  if (failures.length === 0) {
    final = evaluateNativeCandidateDocument(task, initial, bus.document(), created, bus.history().length)
    if (!final.ok) failures.push(...final.failures)
  }
  return {
    schema: 'fastlda.step-native-episode/v1',
    taskId: task.id,
    variant,
    mode: evaluationMode(),
    requestedEffort: effort,
    requestedModel: 'step-5',
    actualModels: [...actualModels].sort(),
    status: failures.length === 0 ? 'passed' : 'failed',
    prompt: prompts,
    turns,
    failures,
    modelCalls,
    repairAttemptsUsed,
    usage: {
      promptTokens: usageComplete.promptTokens ? usage.promptTokens : null,
      completionTokens: usageComplete.completionTokens ? usage.completionTokens : null,
      cachedTokens: usageComplete.cachedTokens ? usage.cachedTokens : null,
    },
    estimatedCostCny: costComplete ? cost : null,
    ...(final ? { final } : {}),
  }
}
function episodePath(options: Options, taskId: string, variant: Variant, effort: Effort): string {
  return resolve(options.outputDir, `${taskId}-${variant}-${effort}.json`)
}
async function exists(path: string): Promise<boolean> {
  try { await readFile(path, 'utf8'); return true } catch { return false }
}
async function probe(): Promise<number> {
  console.log(JSON.stringify({ stage: 'probe-create-service' }))
  const bus = createCommandBus(createEmptyEvalDocument())
  const ledger = new ParametricCandidateLedger()
  const module = await createService(bus, ledger, 'B2')
  try {
    console.log(JSON.stringify({ stage: 'probe-select-provider' }))
    const provider = await selectProvider(module.service)
    if (!provider) {
      console.log(JSON.stringify({ ok: false, code: 'AI_E_NOT_CONFIGURED' }))
      return 3
    }
    console.log(JSON.stringify({ stage: 'probe-test-connection', providerId: provider.profile.id }))
    const result = await module.service.testConnection(provider.profile.id)
    console.log(JSON.stringify({
      ok: result.ok,
      providerId: provider.profile.id,
      requestedModel: provider.profile.model,
      hasSecret: provider.hasSecret,
      probe: result.probe,
      capabilities: result.capabilities,
      learned: result.learned,
    }))
    return result.ok && result.capabilities.tools === 'verified' ? 0 : 4
  } finally {
    await module.dispose()
  }
}
function createEmptyEvalDocument(): FastLDADocument {
  return loadDesignDocument({
    schema: 'fastlda.design/v1', schemaVersion: 1, documentId: 'doc_step_probe', revision: 0,
    units: { length: 'mm', angle: 'deg' }, axes: { forward: '+X', right: '+Y', up: '+Z', eulerOrder: 'Rz*Ry*Rx' },
    meta: { name: 'probe', createdAtMs: 0, appVersion: 'step-eval' },
    globals: {}, assets: {}, components: {}, links: {}, relations: {}, rootOrder: [], airfoils: {},
  }).document!
}
async function main(): Promise<number> {
  console.log(JSON.stringify({ stage: 'host-start' }))
  await app.whenReady()
  console.log(JSON.stringify({ stage: 'app-ready' }))
  const opts = options(process.argv.slice(2))
  if (opts.probeOnly) return probe()
  await mkdir(opts.outputDir, { recursive: true })
  const manifest = JSON.parse(await readFile(resolve(ROOT, 'tests/fixtures/native-modeling/manifest.json'), 'utf8')) as NativeModelingManifest
  const quadTemplate = manifest.tasks.find(task => task.id === 'A01')
  if (!quadTemplate) throw new Error('缺少空文档初始设计')
  // UI_QUAD 只用于真实 UI 提示词评测，不改写原生 A01 的机身基线。
  const uiTask = (id: string, title: string, acceptance: unknown[]): NativeModelingTask => ({
    ...quadTemplate, id, title, steps: [], acceptance,
    nativeChecks: [{ check: 'revision_delta', equals: 1 }],
  })
  const tasks = [...manifest.tasks,
    uiTask('UI_QUAD', '空文档创建 1000 mm 四旋翼整机', [
      { check: 'component_count', type: 'rot', equals: 4 },
      { check: 'assembly_bbox_size', equals: [1000, 1000, 300] },
    ]),
    uiTask('UI_QUAD_DJI', '自由尺寸四旋翼；不核验真机尺寸', [
      { check: 'component_count', type: 'rot', equals: 4 },
    ]),
    uiTask('UI_EH216', '8 组共轴 16 旋翼载人多旋翼；不核验真机尺寸与气动', [
      { check: 'component_count', type: 'rot', equals: 16 },
    ]),
  ].filter(task => opts.taskIds.includes(task.id))
  const initialByFile = new Map<string, FastLDADocument>()
  for (const task of tasks) {
    if (task.kind !== 'create' && task.kind !== 'edit') continue
    if (!initialByFile.has(task.initial)) {
      const loaded = loadDesignDocument(JSON.parse(await readFile(resolve(ROOT, 'tests/fixtures/native-modeling', manifest.initialDesigns[task.initial]!), 'utf8')))
      if (!loaded.ok || !loaded.document) throw new Error(`初始设计 ${task.initial} 无法加载`)
      initialByFile.set(task.initial, loaded.document)
    }
    const initial = initialByFile.get(task.initial)!
    for (const variant of opts.variants) {
      for (const effort of opts.efforts) {
        const path = episodePath(opts, task.id, variant, effort)
        if (!opts.force && await exists(path)) {
          console.log(JSON.stringify({ skip: true, taskId: task.id, variant, effort, reason: 'existing_result' }))
          continue
        }
        console.log(JSON.stringify({ start: true, taskId: task.id, variant, effort }))
        const record = await runEpisode(task, initial, variant, effort, opts.outputDir)
        await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
        console.log(JSON.stringify({ done: true, taskId: task.id, variant, effort, status: record.status, failures: record.failures, modelCalls: record.modelCalls, estimatedCostCny: record.estimatedCostCny }))
      }
    }
  }
  const records: EpisodeRecord[] = []
  for (const task of tasks) {
    if (task.kind !== 'create' && task.kind !== 'edit') continue
    for (const variant of opts.variants) for (const effort of opts.efforts) {
      const path = episodePath(opts, task.id, variant, effort)
      if (await exists(path)) records.push(JSON.parse(await readFile(path, 'utf8')) as EpisodeRecord)
    }
  }
  const byCell = opts.variants.flatMap(variant => opts.efforts.map(effort => {
    const cell = records.filter(record => record.variant === variant && record.requestedEffort === effort)
    return {
      variant, effort: effort,
      total: cell.length,
      passed: cell.filter(record => record.status === 'passed').length,
      failed: cell.filter(record => record.status === 'failed').length,
      modelCalls: cell.reduce((sum, record) => sum + record.modelCalls, 0),
      estimatedCostCny: cell.every(record => typeof record.estimatedCostCny === 'number')
        ? cell.reduce((sum, record) => sum + (record.estimatedCostCny ?? 0), 0)
        : null,
      usage: {
        promptTokens: cell.every(record => typeof record.usage.promptTokens === 'number') ? cell.reduce((sum, record) => sum + (record.usage.promptTokens ?? 0), 0) : null,
        completionTokens: cell.every(record => typeof record.usage.completionTokens === 'number') ? cell.reduce((sum, record) => sum + (record.usage.completionTokens ?? 0), 0) : null,
        cachedTokens: cell.every(record => typeof record.usage.cachedTokens === 'number') ? cell.reduce((sum, record) => sum + (record.usage.cachedTokens ?? 0), 0) : null,
      },
    }
  }))
  const summary = {
    schema: 'fastlda.step-native-summary/v1',
    tasks: tasks.map(task => task.id),
    variants: opts.variants,
    efforts: opts.efforts,
    total: records.length,
    passed: records.filter(record => record.status === 'passed').length,
    failed: records.filter(record => record.status === 'failed').length,
    byCell,
  }
  // 子集复测保留独立汇总，避免覆盖完整 48 组对照的 summary.json。
  const isFullComparison = opts.taskIds.join(',') === MODEL_TASK_IDS.join(',')
    && opts.variants.join(',') === 'B0,B1,B2' && opts.efforts.join(',') === 'medium,high'
  const summaryName = isFullComparison ? 'summary.json' : `summary-${opts.taskIds.join('-')}.json`
  await writeFile(resolve(opts.outputDir, summaryName), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify({ summary: true, ...summary }))
  return summary.failed === 0 ? 0 : 5
}

main()
  .then(code => app.exit(code))
  .catch(error => {
    console.error(JSON.stringify({ ok: false, code: 'E_STEP_EVAL_HOST', message: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) }))
    app.exit(1)
  })
