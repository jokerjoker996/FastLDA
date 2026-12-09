/** 可选真实 Step：一次性 Joby 类整机 → 真实测量/校验 → 有界自动修复 → 最终验收；不输出凭据或思考正文。 */
import { app } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { COMMAND_SCHEMA } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument, validateDocument } from '@fastlda/core'
import { compileDesignTreeGen, getModelingContext, measureGeometry, parseLlmDesignText, validateDesignCandidate } from '@fastlda/io'
import { createAiPolicy, createDefaultCommandCatalog, createToolRegistry, type AiService, type ContextComponent, type ContextLink, type ContextRelation, type DesignCommand, type DesignLookupPort, type HarnessRunEvent, type ToolRegistry } from '@fastlda/ai'
import { createCommandGateway, createElectronAiModule } from '../apps/desktop/src/main/ai/index'
import { createNativeTools } from '../apps/desktop/src/main/ai/harness/native-tools'
import { createDesignRunOrchestrator, type DesignTaskSnapshot } from '../apps/desktop/src/main/ai/harness/design-run-orchestrator'
import { createWebSearch } from '../apps/desktop/src/main/ai/web-search'
import { createExtensionStore } from '../apps/desktop/src/main/ai/harness/extensions'
import { createHostTools } from '../apps/desktop/src/main/ai/harness/host-tools'
import { ParametricCandidateLedger } from '../packages/ui/src/session/parametric-candidates'
import { createParametricWorkflowBus } from '../packages/ui/src/session/parametric-workflow-bus'
import { previewParametricCandidate, inspectParametricCandidateWorkflow, finalizeParametricCandidate } from '../packages/ui/src/session/parametric-workflow'
import { previewFuseFilletWorkflow } from '../packages/ui/src/session/fairing-workflow'
import { createFairingGeometryPort } from '../apps/desktop/src/renderer/src/bridge/fairing-port'
import { inspectJobyDesign, JOBY_ASSUMPTIONS, JOBY_TECHNOLOGY_URL, type JobyPreviewTransaction } from './fastlda-joby-acceptance'

const ROOT = process.cwd()
const budget = { maxModelCalls: 10, maxToolCalls: 160, maxDurationMs: 600_000 }
const outputDir = resolve(ROOT, 'tmp/long-run-joby-eval')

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

function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/\b(?:sk|ak)-[A-Za-z0-9_-]{8,}/g, '[redacted]').slice(0, 1200)
}

function solidProblems(document: ReturnType<ReturnType<typeof createCommandBus>['document']>): string[] {
  const measured = measureGeometry(document, { scope: 'all', metrics: ['topology', 'volume'], space: 'both' })
  return measured.measurements.flatMap(part => {
    const problems: string[] = []
    if (part.status !== 'ok' || part.error) problems.push(`${part.id}: ${part.error?.code ?? part.status}`)
    if (part.watertight !== true) problems.push(`${part.id}: not-watertight`)
    if ((part.nonManifoldEdgeCount ?? 0) !== 0 || (part.inconsistentWindingCount ?? 0) !== 0 || (part.degenerateTriangleCount ?? 0) !== 0) problems.push(`${part.id}: non-manifold-or-degenerate`)
    if (typeof part.volumeMm3 !== 'number' || part.volumeMm3 <= 0 || part.volumeQuality === 'unavailable') problems.push(`${part.id}: invalid-volume`)
    return problems
  })
}

const MODEL_PROMPT = `请一次性生成完整的 Joby 类 eVTOL 参数化整机，不要只给建议或等待用户“继续”。
官方事实来源 ${JOBY_TECHNOLOGY_URL}：6 个 electric tilt-propeller units、每个 5 桨叶、4 个电池包。以下尺寸全部是 user-assumption，不是官方实测：${JSON.stringify(JOBY_ASSUMPTIONS)}。
只输出一个 fastlda.design-tree-gen/v1 JSON 对象，不要输出 fastlda.ai-plan/v1，不要包裹 doc.import_candidate，不要附加解释。顶层只允许 schema、name、roots、globals、relations、links、acceptance，不得带 revision、intent、commands、assumptions。所有 roots 节点只用 {ref,type,name,role,tags,geometry:{templateId},params,frame,children}，role 和 tags 必须与 params 同级，绝不能放进 params；不得出现 key、id 或 parentId；根节点直接放在 roots 数组中。
1. ref=fuselage：body/fastlda.body，tags=[joby_fuselage]，shape=ellipsoid，length=6000,width=1800,height=1600。ref=cabin：同模板，tags=[joby_cabin]，length=2400,width=1600,height=1200,frame.position=[1200,0,700]。
2. ref=main_wing：wing/fastlda.wing.template，role=main_wing,tags=[joby_fixed_wing]，wingMode=template,span=5500（单侧，总翼展假设 11000）,rootChord=1400,tipChord=700,airfoilId=""。ref=h_tail：role=h_tail，span=1800,rootChord=600,tipChord=350；ref=v_tail：role=v_tail，span=1000,rootChord=600,tipChord=350。尾翼 tags 包含 joby_tail_surface，frame.position 分别为 [-2800,0,700]、[-2800,0,900]，v_tail rotationDeg=[90,0,0]。
3. 恰好六个 rot/fastlda.rot.prop，全部 diameter=1800,bladeCount=5,display=blades,spinAxis=[0,0,1],rotationDeg=[0,90,0]。ref、专属 tag、所属组与坐标：
- wing_front_left / joby_prop_wing_front_left / joby_wing_propulsion / [1100,-3600,500]
- wing_front_right / joby_prop_wing_front_right / joby_wing_propulsion / [1100,3600,500]
- wing_rear_left / joby_prop_wing_rear_left / joby_wing_propulsion / [-1100,-4600,500]
- wing_rear_right / joby_prop_wing_rear_right / joby_wing_propulsion / [-1100,4600,500]
- tail_left / joby_prop_tail_left / joby_tail_propulsion / [-2800,-1300,900]
- tail_right / joby_prop_tail_right / joby_tail_propulsion / [-2800,1300,900]
不得用 disk 代替真实桨叶。slot tag 必须与 ref 完全一致，不能只写槽位名称而忘记标签。
4. 前四个旋翼各有一条 {ref:"tilt_对应ref",kind:"tilt",members:["对应旋翼ref"],linkPolicy:"independent",rule:{tiltAxis:[0,1,0],pivotLocal:[0,0,0],tiltAngleDeg:90,neutralDeg:0,minDeg:0,maxDeg:90,states:[{name:"cruise",deg:0},{name:"hover",deg:90}]}}。relations 用 members，不能用 memberIds 或 memberKeys。
5. 恰好四个 body/fastlda.body 电池包，ref=battery_1…battery_4，tags 包含 joby_battery_pack，shape=ellipsoid,length=1200,width=800,height=300，位置和尺寸有限。
6. globals 包含 referenceUrl="${JOBY_TECHNOLOGY_URL}",dimensionBasis="user-assumption",aircraftLengthMm=6000,wingSpanMm=11000,wingSemiSpanMm=5500,rotorDiameterMm=1800。
links 必须使用以下真实契约，不得使用 globalKey/componentKey：
{ref:"link_length",from:{scope:"global",key:"aircraftLengthMm"},to:{ref:"fuselage",param:"length"},enabled:true}
{ref:"link_span",from:{scope:"global",key:"wingSemiSpanMm"},to:{ref:"main_wing",param:"span"},enabled:true}
再为每个旋翼建立 {ref:"link_对应ref",from:{scope:"global",key:"rotorDiameterMm"},to:{ref:"对应旋翼ref",param:"diameter"},enabled:true}。
7. 所有部件必须有真实可测量闭合几何，不要添加无模板装饰件。宿主负责预览提交、逐部件实体测量、布局/参数链接/事务验收和最终复核。失败时根据真实诊断、当前 revision 和保持项自动修复；若验收指出旋翼不应嵌套在机身下，用 component.reparent 把这些旋翼的 newParentId 设为 null，并设置 keepWorldTransform=true，保持原世界坐标，不要删除或重建其他合格部件。不得修改验收或仅凭外观宣布通过。`

async function main(): Promise<number> {
  console.log(JSON.stringify({ stage: 'joby-eval-app-wait' }))
  await app.whenReady()
  const events: HarnessRunEvent[] = []
  const transactions: JobyPreviewTransaction[] = []
  const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: 'Joby 类长程整机验收', createdAtMs: 0 }))

  function commit(args: Record<string, unknown>): Record<string, unknown> {
    const expectedBase = typeof args.baseRevision === 'number' ? args.baseRevision : bus.revision()
    if (expectedBase !== bus.revision()) return { applied: false, code: 'E_REVISION_CONFLICT', message: `候选基于 revision=${expectedBase}，当前为 ${bus.revision()}` }
    let previewId = typeof args.previewId === 'string' ? args.previewId : ''
    if (args.candidateText) {
      const parsed = parseLlmDesignText(String(args.candidateText), { mode: 'design-tree-gen' })
      const compiled = compileDesignTreeGen(parsed.value, { seed: 'joby-long-run-eval', appVersion: 'joby-long-run-eval', createdAtMs: 0, baseRevision: expectedBase, sourceHash: parsed.sourceHash })
      if (!compiled.ok || !compiled.document) throw new Error(`E_CANDIDATE_COMPILE: ${compiled.issues.map(issue => `${issue.path}:${issue.code}`).join(';').slice(0, 900)}`)
      const validation = validateDesignCandidate(compiled.document, { validationMode: 'strict' })
      if (!validation.ok) throw new Error(`E_CANDIDATE_INVALID: ${validation.issues.map(issue => `${issue.path}:${issue.code}`).join(';').slice(0, 900)}`)
      const preview = bus.preview([{ schema: COMMAND_SCHEMA, type: 'doc.import_candidate', source: 'ai', baseRevision: expectedBase, payload: { candidate: compiled.document, sourceFormat: 'design-tree-gen', contentHash: validation.contentHash, schemaHash: compiled.schemaHash } }], { source: 'ai', baseRevision: expectedBase, label: 'Joby 长程生成树' })
      if ('ok' in preview) throw new Error(preview.error?.message ?? 'E_PREVIEW_FAILED')
      previewId = preview.id
    } else if (Array.isArray(args.commands)) {
      const preview = bus.preview(args.commands as DesignCommand[], { source: 'ai', baseRevision: expectedBase, label: 'Joby 长程原生命令' })
      if ('ok' in preview) throw new Error(preview.error?.message ?? 'E_PREVIEW_FAILED')
      previewId = preview.id
    }
    const preview = bus.readPreview(previewId)
    if (!preview) return { applied: false, code: 'E_PREVIEW_NOT_FOUND', message: '预览不存在或已被应用' }
    if (preview.baseRevision !== bus.revision()) return { applied: false, code: 'E_REVISION_CONFLICT', message: '预览已过期，未应用' }
    const applied = bus.applyPreview(preview.id, preview.baseRevision)
    if (applied.ok) transactions.push({ previewId, baseRevision: preview.baseRevision, revision: bus.revision(), applied: true, ...(applied.transactionId ? { transactionId: applied.transactionId } : {}) })
    return { applied: applied.ok, previewId, revision: bus.revision(), ...(applied.transactionId ? { transactionId: applied.transactionId } : {}), ...(applied.error ? { message: applied.error.message } : {}) }
  }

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
      if (name === 'checks.run') return { ok: true, result: inspectJobyDesign(bus.document(), transactions) }
      if (name === 'design.commit_preview') return commit(args)
      if (name === 'design.fuse_fillet') {
        void previewFuseFilletWorkflow(workflow, args as never, createFairingGeometryPort()).then(result => {
          registry.resolve(event.callId!, { intent: result.intent, evidence: result.evidence, preview: { previewId: result.preview.id, baseRevision: result.preview.baseRevision, commands: result.preview.commands } })
        }).catch(error => registry.resolve(event.callId!, { ok: false, code: 'E_FAIRING_FAILED', message: safeMessage(error) }))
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
      return { ok: false, code: 'E_NATIVE_FAILED', message: safeMessage(error) }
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
  const extensions = await createExtensionStore(resolve(outputDir, 'app-data'), ROOT)
  const webTools = createHostTools({ extensions, approvals: { request: async () => false }, webSearch: createWebSearch() })
  const baseTools: ToolRegistry = {
    ...registry,
    execute: (caller, name, args, context) => designTools.permissionOf(name)
      ? designTools.execute(caller, name, args, context)
      : webTools.permissionOf(name) ? webTools.execute(caller, name, args, context)
        : registry.execute(caller, name, args, context),
  }
  let modelNodeTurns = 0
  let modelRequestCount = 0
  let multimodalRequestCount = 0
  // 只记录请求形态，绝不保存请求头、完整提示或 base64 图片内容。
  const fetchWithMetrics: typeof fetch = (input, init) => {
    if (String(input).includes('/chat/completions')) {
      modelRequestCount += 1
      try {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { messages?: unknown }
        if (JSON.stringify(body.messages ?? []).includes('"image_url"')) multimodalRequestCount += 1
      } catch { /* 非 JSON 请求不进入模型多模态统计。 */ }
    }
    return fetch(input, init)
  }
  const orchestrator = createDesignRunOrchestrator({
    appDataDir: resolve(outputDir, 'app-data'), tools: baseTools,
    runTurn: input => { modelNodeTurns += 1; return service!.runTurn(input) }, emit: event => events.push(event),
  })
  const hostTools: ToolRegistry = {
    ...baseTools,
    definitions: () => [...registry.definitions(), ...webTools.definitions(), ...orchestrator.tools.definitions()],
    schemas: context => [...registry.schemas(context), ...webTools.schemas(context), ...orchestrator.tools.schemas(context)],
    execute: (caller, name, args, context) => orchestrator.tools.permissionOf(name)
      ? orchestrator.tools.execute(caller, name, args, context)
      : orchestrator.track(caller, name, args, context, baseTools.execute),
  }
  const module = await createElectronAiModule({
    appDataDir: app.getPath('appData'), appVersion: 'joby-long-run-eval', gateway: createCommandGateway(bus as never),
    lookup: lookup(bus), hostTools, deferPreview: true, disableFileLog: true, fetchImpl: fetchWithMetrics,
    onEvent: event => events.push(event),
  })
  service = module.service
  try {
    const status = await service.getStatus()
    const providers = await service.listProviders()
    const provider = providers.find(item => item.profile.id === status.defaultProviderId && item.profile.model === 'step-5')
      ?? providers.find(item => item.profile.model === 'step-5')
      ?? providers.find(item => item.profile.id === status.defaultProviderId)
      ?? providers[0]
    if (!provider) {
      const report = { schema: 'fastlda.joby-long-run-eval/v1', status: 'skipped', code: 'AI_E_NOT_CONFIGURED', realModelExecuted: false }
      await mkdir(outputDir, { recursive: true })
      await writeFile(resolve(outputDir, 'result.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      console.log(JSON.stringify(report))
      return 3
    }
    const graphId = `graph_joby_step_${process.pid}`
    const nodes = [
      { id: 'reference_research', kind: 'model', role: 'concept', baseRevision: 0, budget, task: { type: 'model', prompt: '请自行使用 web.search 检索公开技术资料，公开搜索主题只用“Joby aircraft 技术资料”，不要把完整指令或工具设置发给搜索引擎，优先官方来源。设置 kind=all、includeContent=true、attachImages=true，最多两个参考来源或图片；实际读取能获取的正文和公开图片，说明来源与不能确认的尺寸。只做研究，不修改设计，不把链接当成已阅读图片。', includeDesign: false, enabledTools: ['web.search'] } },
      { id: 'model_joby', kind: 'model', role: 'modeling', dependsOn: ['reference_research'], baseRevision: 0, budget, task: { type: 'model', prompt: MODEL_PROMPT, includeDesign: true, enabledTools: ['design.get_state', 'design.list_parts', 'design.get_modeling_context', 'design.get_available_rules', 'design.validate', 'geometry.measure', 'checks.run', 'design.preview_commands', 'design.preview_parametric_edit', 'design.inspect_candidate', 'design.finalize_candidate'] } },
      { id: 'validate_structure', kind: 'gate', role: 'verifier', dependsOn: ['model_joby'], baseRevision: 0, budget, task: { type: 'gate', toolName: 'design.validate', args: {}, expect: [{ path: 'ok', operator: 'eq', value: true }] } },
      { id: 'measure_solids', kind: 'gate', role: 'verifier', dependsOn: ['validate_structure'], baseRevision: 0, budget, task: { type: 'gate', toolName: 'geometry.measure', args: { scope: 'all', metrics: ['topology', 'volume'], space: 'both' }, requireSolid: true } },
      { id: 'verify_joby', kind: 'gate', role: 'verifier', dependsOn: ['measure_solids'], baseRevision: 0, budget, task: { type: 'gate', toolName: 'checks.run', args: {}, expect: [
        { path: 'ok', operator: 'eq', value: true },
        { path: 'counts.propellers', operator: 'eq', value: 6 },
        { path: 'counts.wingPropellers', operator: 'eq', value: 4 },
        { path: 'counts.tailPropellers', operator: 'eq', value: 2 },
        { path: 'counts.batteryPacks', operator: 'eq', value: 4 },
        { path: 'previewTransactions', operator: 'gte', value: 1 },
      ] } },
      { id: 'final_validate', kind: 'gate', role: 'verifier', dependsOn: ['verify_joby'], baseRevision: 0, budget, task: { type: 'gate', toolName: 'design.validate', args: {}, expect: [{ path: 'ok', operator: 'eq', value: true }] } },
    ]
    const execution = await orchestrator.tools.execute('model', 'design.task_start', {
      graphId, baseRevision: 0, budget,
      autoRepair: { enabled: true, maxAttemptsPerNode: 4, maxRepeatedDiagnostics: 2, maxNoProgress: 2, preserve: ['六个五叶推进单元、4+2 布局、四个电池包和全部 user-assumption 尺寸链接'] },
      nodes,
    }, { aiRunId: 'run_joby_long_eval', sessionId: 'session_joby_long_eval', mode: 'auto' })
    const snapshot = execution.ok ? execution.result as unknown as DesignTaskSnapshot : null
    const valid = validateDocument(bus.document())
    const acceptance = inspectJobyDesign(bus.document(), transactions)
    const geometryProblems = solidProblems(bus.document())
    const reasoning = events.filter(event => event.type === 'model.reasoning')
    const passed = snapshot?.status === 'completed' && valid.ok && acceptance.ok && geometryProblems.length === 0
    const report = {
      schema: 'fastlda.joby-long-run-eval/v1', status: passed ? 'passed' : 'failed',
      graphStatus: snapshot?.status ?? 'not_started', stopReason: snapshot?.stopReason ?? null,
      completedNodes: snapshot?.completedNodes ?? 0, usage: snapshot?.usage ?? null,
      providerModel: provider.profile.model, modelNodeTurns, modelRequestCount, multimodalRequestCount,
      research: events.filter(event => event.type === 'tool.completed' && event.toolName === 'web.search').map(event => {
        const result = event.result && typeof event.result === 'object' ? event.result as Record<string, unknown> : {}
        return {
          results: Array.isArray(result.results) ? result.results.slice(0, 4) : [],
          images: Array.isArray(result.images) ? result.images.slice(0, 4) : [],
          notices: Array.isArray(result.notices) ? result.notices.slice(0, 6) : [],
        }
      }),
      realModelExecuted: modelNodeTurns > 0,
      actualModels: [...new Set(events.filter(event => event.actualModel).map(event => event.actualModel))],
      revision: bus.revision(), componentCount: Object.keys(bus.document().components).length,
      documentValid: valid.ok, geometryProblems, acceptance,
      previewTransactions: transactions,
      approvalRequests: events.filter(event => event.type === 'approval.requested').length,
      reasoningEventCount: reasoning.length,
      nodeErrors: snapshot?.graph.nodes.filter(node => node.error).map(node => ({ id: node.id, status: node.status, error: node.error })) ?? [],
      executionError: execution.ok ? null : safeMessage(execution.message),
      limitations: ['只验收声明的参数化布局、真实实体与事务，不承诺任意外观相似度、气动性能、结构强度或适航性', '真实模型未能产出合格整机时保持 failed，不用本地样例替代模型结果'],
    }
    await mkdir(outputDir, { recursive: true })
    await writeFile(resolve(outputDir, 'result.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify(report))
    return passed ? 0 : 5
  } finally {
    orchestrator.dispose()
    await module.dispose()
  }
}

main().then(code => app.exit(code)).catch(error => {
  console.error(JSON.stringify({ status: 'failed', code: 'E_JOBY_LONG_RUN_EVAL', message: safeMessage(error) }))
  app.exit(1)
})
