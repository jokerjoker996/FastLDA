/** 真实 Step 长程节点验收：模型调用融合 → 原生提交 → 核心校验；不记录思考正文或凭据。 */
import { app } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { COMMAND_SCHEMA } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument, validateDocument } from '@fastlda/core'
import { compileDesignTreeGen, getModelingContext, measureGeometry, parseLlmDesignText, validateDesignCandidate, type FastLDADocument } from '@fastlda/io'
import { createAiPolicy, createDefaultCommandCatalog, createToolRegistry, type AiService, type ContextComponent, type ContextLink, type ContextRelation, type DesignCommand, type DesignLookupPort, type HarnessRunEvent, type ToolRegistry } from '@fastlda/ai'
import { createCommandGateway, createElectronAiModule } from '../apps/desktop/src/main/ai/index'
import { createNativeTools } from '../apps/desktop/src/main/ai/harness/native-tools'
import { createDesignRunOrchestrator } from '../apps/desktop/src/main/ai/harness/design-run-orchestrator'
import { ParametricCandidateLedger } from '../packages/ui/src/session/parametric-candidates'
import { createParametricWorkflowBus } from '../packages/ui/src/session/parametric-workflow-bus'
import { previewParametricCandidate, inspectParametricCandidateWorkflow, finalizeParametricCandidate } from '../packages/ui/src/session/parametric-workflow'
import { previewFuseFilletWorkflow } from '../packages/ui/src/session/fairing-workflow'
import { createFairingGeometryPort } from '../apps/desktop/src/renderer/src/bridge/fairing-port'

const ROOT = process.cwd()
const budget = { maxModelCalls: 4, maxToolCalls: 8, maxDurationMs: 240_000 }

function lookup(bus: ReturnType<typeof createCommandBus>): DesignLookupPort {
  return {
    getRevision: () => bus.revision(),
    getComponent: id => (bus.document().components[id] as unknown as ContextComponent | undefined) ?? null,
    listComponents: () => Object.values(bus.document().components) as unknown as ContextComponent[],
    getRelation: id => (bus.document().relations[id] as unknown as ContextRelation | undefined) ?? null,
    listRelations: () => Object.values(bus.document().relations) as unknown as ContextRelation[],
    getLink: id => (bus.document().links[id] as unknown as ContextLink | undefined) ?? null,
    listAvailableRules: () => [], getSelection: () => [],
    validate: () => validateDocument(bus.document()).warnings,
    validateDocument: () => validateDocument(bus.document()),
    violations: () => validateDocument(bus.document()).violations,
  }
}

function commit(bus: ReturnType<typeof createCommandBus>, args: Record<string, unknown>): Record<string, unknown> {
  let previewId = typeof args.previewId === 'string' ? args.previewId : ''
  if (args.candidateText) {
    const parsed = parseLlmDesignText(String(args.candidateText), { mode: 'design-tree-gen' })
    const compiled = compileDesignTreeGen(parsed.value, { seed: 'long-run-eval', appVersion: 'long-run-eval', createdAtMs: 0, baseRevision: bus.revision(), sourceHash: parsed.sourceHash })
    if (!compiled.ok || !compiled.document) throw new Error('E_CANDIDATE_COMPILE')
    const validation = validateDesignCandidate(compiled.document, { validationMode: 'strict' })
    if (!validation.ok) throw new Error('E_CANDIDATE_INVALID')
    const preview = bus.preview([{ schema: COMMAND_SCHEMA, type: 'doc.import_candidate', source: 'ai', baseRevision: bus.revision(), payload: { candidate: compiled.document, sourceFormat: 'design-tree-gen', contentHash: validation.contentHash, schemaHash: compiled.schemaHash } }], { source: 'ai', baseRevision: bus.revision(), label: '长程生成树' })
    if ('ok' in preview) throw new Error(preview.error?.message ?? 'E_PREVIEW_FAILED')
    previewId = preview.id
  } else if (Array.isArray(args.commands)) {
    const preview = bus.preview(args.commands as DesignCommand[], { source: 'ai', baseRevision: typeof args.baseRevision === 'number' ? args.baseRevision : bus.revision(), label: '长程原生命令' })
    if ('ok' in preview) throw new Error(preview.error?.message ?? 'E_PREVIEW_FAILED')
    previewId = preview.id
  }
  const preview = bus.readPreview(previewId)
  if (!preview) return { applied: false, code: 'E_PREVIEW_NOT_FOUND', message: '预览不存在或已被应用' }
  const applied = bus.applyPreview(preview.id, preview.baseRevision)
  return { applied: applied.ok, previewId, revision: bus.revision(), ...(applied.error ? { message: applied.error.message } : {}) }
}

async function main(): Promise<number> {
  console.log(JSON.stringify({ stage: 'eval-app-wait' }))
  await app.whenReady()
  console.log(JSON.stringify({ stage: 'eval-app-ready' }))
  const events: HarnessRunEvent[] = []
  const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: '长程模型验收', createdAtMs: 0 }))
  const created = bus.commit([
    { schema: COMMAND_SCHEMA, type: 'component.create', source: 'user', baseRevision: 0, payload: { type: 'body', parentId: null, clientId: 'a', name: '机身甲', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } },
    { schema: COMMAND_SCHEMA, type: 'component.create', source: 'user', baseRevision: 0, payload: { type: 'body', parentId: null, clientId: 'b', name: '机身乙', frame: { position: [120, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } },
  ], { source: 'user' })
  if (!created.ok || !created.created?.a || !created.created.b) throw new Error('E_INITIAL_DESIGN')
  const sourceA = created.created.a, sourceB = created.created.b
  console.log(JSON.stringify({ stage: 'eval-bodies-ready' }))
  const ledger = new ParametricCandidateLedger()
  const workflow = createParametricWorkflowBus({ bus: bus as never, document: { getDocument: () => bus.document() as never, subscribe: () => () => undefined } }, () => bus.revision())
  let registry: ReturnType<typeof createNativeTools>
  let service: AiService | undefined
  const dispatch = (event: HarnessRunEvent): unknown => {
    if (event.type !== 'native.call') return undefined
    try {
      const name = event.toolName!
      const args = event.args ?? {}
      if (name === 'design.get_modeling_context') return getModelingContext(bus.document(), args)
      if (name === 'geometry.measure') return measureGeometry(bus.document(), args)
      if (name === 'design.commit_preview') return commit(bus, args)
      if (name === 'design.fuse_fillet') {
        void previewFuseFilletWorkflow(workflow, args as never, createFairingGeometryPort()).then(result => {
          registry.resolve(event.callId!, { intent: result.intent, evidence: result.evidence, preview: { previewId: result.preview.id, baseRevision: result.preview.baseRevision, commands: result.preview.commands } })
        }).catch(error => registry.resolve(event.callId!, { ok: false, code: 'E_FAIRING_FAILED', message: error instanceof Error ? error.message : String(error) }))
        return undefined
      }
      if (name === 'design.preview_parametric_edit') return previewParametricCandidate(workflow, ledger, args)
      if (name === 'design.inspect_candidate') return inspectParametricCandidateWorkflow(workflow, ledger, args)
      if (name === 'design.finalize_candidate') {
        const result = finalizeParametricCandidate(workflow, ledger, args)
        return { intent: result.intent, preview: { previewId: result.preview.id, baseRevision: result.preview.baseRevision, commands: result.preview.commands } }
      }
      return { ok: false, code: 'E_NATIVE_UNKNOWN', message: name }
    } catch (error) {
      return { ok: false, code: 'E_NATIVE_FAILED', message: error instanceof Error ? error.message : String(error) }
    }
  }
  registry = createNativeTools({
    emit: event => {
      events.push(event)
      const response = dispatch(event)
      if (event.type === 'native.call' && event.callId && response !== undefined) queueMicrotask(() => registry.resolve(event.callId!, response))
    },
    approvals: { request: async () => false },
  })
  const designTools = createToolRegistry({ lookup: lookup(bus), gateway: createCommandGateway(bus as never), catalog: createDefaultCommandCatalog(), policy: createAiPolicy() })
  const baseTools: ToolRegistry = {
    ...registry,
    execute: (caller, name, args, context) => designTools.permissionOf(name)
      ? designTools.execute(caller, name, args, context)
      : registry.execute(caller, name, args, context),
  }
  console.log(JSON.stringify({ stage: 'eval-orchestrator-create' }))
  const orchestrator = createDesignRunOrchestrator({
    appDataDir: resolve(ROOT, 'tmp/long-run-step-eval/app-data'), tools: baseTools,
    runTurn: input => service!.runTurn(input), emit: event => events.push(event),
  })
  const hostTools: ToolRegistry = {
    ...baseTools,
    definitions: () => [...registry.definitions(), ...orchestrator.tools.definitions()],
    schemas: context => [...registry.schemas(context), ...orchestrator.tools.schemas(context)],
    execute: (caller, name, args, context) => orchestrator.tools.permissionOf(name)
      ? orchestrator.tools.execute(caller, name, args, context)
      : orchestrator.track(caller, name, args, context, baseTools.execute),
  }
  console.log(JSON.stringify({ stage: 'eval-service-create' }))
  const module = await createElectronAiModule({
    appDataDir: app.getPath('appData'), appVersion: 'long-run-eval', gateway: createCommandGateway(bus as never),
    lookup: lookup(bus), hostTools, deferPreview: true, disableFileLog: true,
    onEvent: event => events.push(event),
  })
  service = module.service
  console.log(JSON.stringify({ stage: 'eval-service-ready' }))
  try {
    const status = await service.getStatus()
    console.log(JSON.stringify({ stage: 'eval-provider-status' }))
    const providers = await service.listProviders()
    const provider = providers.find(item => item.profile.id === status.defaultProviderId && item.profile.model === 'step-5')
      ?? providers.find(item => item.profile.model === 'step-5')
      ?? providers.find(item => item.profile.id === status.defaultProviderId)
      ?? providers[0]
    if (!provider) {
      console.log(JSON.stringify({ status: 'skipped', code: 'AI_E_NOT_CONFIGURED' }))
      return 3
    }
    console.log(JSON.stringify({ stage: 'eval-provider-selected' }))
    const task = {
      graphId: 'graph_real_step_fairing_v2', baseRevision: 1, budget,
      nodes: [{
        id: 'model_fuse', kind: 'model', role: 'modeling', baseRevision: 1, budget,
        task: { type: 'model', prompt: `请只调用一次 design.fuse_fillet：sourceA=${sourceA}，sourceB=${sourceB}，radius=5，sourcePolicy=consume。调用后简短说明结果，不要再次融合，不要调用 finalize_candidate。宿主会负责提交，不需要你请求用户继续。`, enabledTools: ['design.get_modeling_context', 'design.fuse_fillet'] },
      }, {
        id: 'verify', kind: 'gate', role: 'verifier', dependsOn: ['model_fuse'], baseRevision: 1, budget,
        task: { type: 'gate', toolName: 'design.validate', args: {}, expect: [{ path: 'ok', operator: 'eq', value: true }] },
      }],
    }
    const execution = await orchestrator.tools.execute('model', 'design.task_start', task, {
      aiRunId: 'run_real_long_eval', sessionId: 'session_long_eval', mode: 'auto',
    })
    const snapshot = execution.ok ? execution.result as unknown as { status: string; completedNodes: number; usage: { modelCalls: number; toolCalls: number }; stopReason: string | null; graph: { nodes: { id: string; status: string; error: string | null }[] } } : null
    const valid = validateDocument(bus.document())
    const reasoning = events.filter(event => event.type === 'model.reasoning')
    const report = {
      schema: 'fastlda.long-run-step-eval/v1', status: snapshot?.status === 'completed' && bus.revision() === 2 && Object.keys(bus.document().components).length === 1 && valid.ok ? 'passed' : 'failed',
      graphStatus: snapshot?.status ?? 'not_started', stopReason: snapshot?.stopReason ?? null,
      completedNodes: snapshot?.completedNodes ?? 0, usage: snapshot?.usage ?? null,
      actualModels: [...new Set(events.filter(event => event.actualModel).map(event => event.actualModel))],
      revision: bus.revision(), componentCount: Object.keys(bus.document().components).length,
      documentValid: valid.ok, approvalRequests: events.filter(event => event.type === 'approval.requested').length,
      reasoningEventCount: reasoning.length, reasoningCharacters: reasoning.at(-1)?.message?.length ?? 0,
      nodeErrors: snapshot?.graph.nodes.filter(node => node.error).map(node => ({ id: node.id, status: node.status, error: node.error })) ?? [],
      executionError: execution.ok ? null : execution.message,
    }
    await mkdir(resolve(ROOT, 'tmp/long-run-step-eval'), { recursive: true })
    await writeFile(resolve(ROOT, 'tmp/long-run-step-eval/result.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify(report))
    return report.status === 'passed' ? 0 : 5
  } finally {
    orchestrator.dispose()
    await module.dispose()
  }
}

main().then(code => app.exit(code)).catch(error => {
  console.error(JSON.stringify({ status: 'failed', code: 'E_LONG_RUN_EVAL', message: error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000) }))
  app.exit(1)
})
