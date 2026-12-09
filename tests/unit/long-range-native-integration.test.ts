import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COMMAND_SCHEMA, type DesignCommand } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument, validateDocument } from '@fastlda/core'
import { createAiPolicy, createDefaultCommandCatalog, createToolRegistry, type DesignLookupPort } from '@fastlda/ai'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../../packages/ui/src/ports'
import { createEditorStore } from '../../packages/ui/src/session/store'
import { createFairingGeometryPort } from '../../apps/desktop/src/renderer/src/bridge/fairing-port'
import { createNativeTools } from '../../apps/desktop/src/main/ai/harness/native-tools'
import { createDesignRunOrchestrator } from '../../apps/desktop/src/main/ai/harness/design-run-orchestrator'
import type { DesignTaskNodeInput } from '../../apps/desktop/src/main/ai/harness/evidence-types'

const roots: string[] = []
const cleanups: { dispose(): void }[] = []
afterEach(async () => {
  while (cleanups.length) cleanups.pop()!.dispose()
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

describe('真实原生工具的长程执行 · AAA', () => {
  it('AAA: 融合预览、自动提交和真实设计校验无需人工继续', async () => {
    // Arrange
    const appDataDir = await mkdtemp(join(process.cwd(), 'tmp', 'long-native-'))
    roots.push(appDataDir)
    const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: '长程原生融合', createdAtMs: 0 }))
    const created = bus.commit([
      { schema: COMMAND_SCHEMA, type: 'component.create', source: 'user', baseRevision: 0, payload: { type: 'body', parentId: null, clientId: 'a', name: '甲', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } },
      { schema: COMMAND_SCHEMA, type: 'component.create', source: 'user', baseRevision: 0, payload: { type: 'body', parentId: null, clientId: 'b', name: '乙', frame: { position: [120, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } },
    ] as DesignCommand[], { source: 'user' })
    expect(created.ok).toBe(true)
    const a = created.created!.a!, b = created.created!.b!
    const document = (): DocumentLike => bus.document() as unknown as DocumentLike
    let listener: ((event: AiRunEvent) => void) | undefined
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async () => ({ ok: true, answer: 'unused' }),
      subscribe: next => { listener = next; return () => undefined },
      respondNative: async () => true,
    }
    const store = createEditorStore({ ports: {
      bus: bus as unknown as EditorPorts['bus'],
      document: { getDocument: document, subscribe: next => bus.subscribe(() => next(document())) },
      fairingGeometry: createFairingGeometryPort(), ai,
    } })
    store.setAiOptions({ mode: 'auto' })
    cleanups.push(store)
    const native = createNativeTools({
      emit: event => {
        if (event.type === 'native.call') listener?.(event as AiRunEvent)
      },
      approvals: { request: async () => { throw new Error('自动融合不应请求逐项审批') } },
    })
    ai.respondNative = async (callId, result) => {
      const input = result as Record<string, unknown>
      const { document: _document, ...toolResult } = input
      return native.resolve(callId, toolResult)
    }
    const lookup: DesignLookupPort = {
      getRevision: () => bus.revision(),
      getComponent: id => bus.document().components[id] as never ?? null,
      listComponents: () => Object.values(bus.document().components) as never,
      getRelation: () => null, listRelations: () => [], getLink: () => null,
      listAvailableRules: () => [], getSelection: () => [],
      validate: () => validateDocument(bus.document()).warnings,
      validateDocument: () => validateDocument(bus.document()),
      violations: () => validateDocument(bus.document()).violations,
    }
    const designTools = createToolRegistry({ lookup, gateway: {} as never, catalog: createDefaultCommandCatalog(), policy: createAiPolicy() })
    const baseTools = {
      ...native,
      execute: ((caller, name, args, context) => designTools.permissionOf(name)
        ? designTools.execute(caller, name, args, context)
        : native.execute(caller, name, args, context)) as typeof native.execute,
    }
    const orchestrator = createDesignRunOrchestrator({
      appDataDir, tools: baseTools, runTurn: async () => { throw new Error('本测试只调用原生工具节点') },
      emit: () => undefined,
    })
    cleanups.push(orchestrator)
    const budget = { maxModelCalls: 1, maxToolCalls: 4, maxDurationMs: 60_000 }
    const nodes: DesignTaskNodeInput[] = [
      { id: 'fuse', kind: 'tool', role: 'modeling', baseRevision: 1, budget, task: { type: 'tool', toolName: 'design.fuse_fillet', args: { sourceA: a, sourceB: b, radius: 4 } } },
      { id: 'verify', kind: 'gate', role: 'verifier', dependsOn: ['fuse'], baseRevision: 1, budget, task: { type: 'gate', toolName: 'design.validate', args: {}, expect: [{ path: 'ok', operator: 'eq', value: true }] } },
    ]
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', {
      graphId: 'graph_native_fairing', baseRevision: 1, budget, nodes,
    }, { aiRunId: 'run_native_task', sessionId: store.getSnapshot().ai.sessionId, mode: 'auto' })
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result).toMatchObject({ status: 'completed', completedNodes: 2, usage: { toolCalls: 3, modelCalls: 0 } })
    expect(bus.revision()).toBe(2)
    expect(Object.keys(bus.document().components)).toHaveLength(1)
    expect(validateDocument(bus.document()).ok).toBe(true)
    store.undo()
    expect(bus.document().components[a]).toBeDefined()
    expect(bus.document().components[b]).toBeDefined()
  })
})
