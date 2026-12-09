import { describe, expect, it, vi } from 'vitest'
import { createCommandBus, createEmptyDocument, type FastLDACommandBus } from '@fastlda/core'
import { COMMAND_SCHEMA } from '@fastlda/contracts'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../../packages/ui/src/ports'
import { createEditorStore } from '../../packages/ui/src/session/store'
import { createFairingGeometryPort } from '../../apps/desktop/src/renderer/src/bridge/fairing-port'

function fixture(components = false) {
  const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: '长程提交测试', createdAtMs: 0 }))
  let a = '', b = ''
  if (components) {
    const result = bus.commit([
      { schema: COMMAND_SCHEMA, type: 'component.create', payload: { type: 'body', parentId: null, clientId: 'a', name: '甲', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } }, source: 'user', baseRevision: 0 },
      { schema: COMMAND_SCHEMA, type: 'component.create', payload: { type: 'body', parentId: null, clientId: 'b', name: '乙', frame: { position: [120, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } }, source: 'user', baseRevision: 0 },
    ], { source: 'user' })
    expect(result.ok).toBe(true)
    a = result.created!.a!
    b = result.created!.b!
  }
  const responses: unknown[] = []
  let listener: ((event: AiRunEvent) => void) | undefined
  const ai: AiPort = {
    isConfigured: () => true,
    requestDesign: async () => ({ ok: true, answer: 'unused' }),
    subscribe: next => { listener = next; return () => undefined },
    respondNative: async (_callId, result) => { responses.push(result); return true },
  }
  const document = (): DocumentLike => bus.document() as unknown as DocumentLike
  const store = createEditorStore({ ports: {
    bus: bus as unknown as EditorPorts['bus'],
    document: { getDocument: document, subscribe: next => bus.subscribe(() => next(document())) },
    fairingGeometry: createFairingGeometryPort(), ai,
  } })
  store.setAiOptions({ mode: 'auto' })
  const emit = (toolName: string, callId: string, args: Record<string, unknown>, taskGraphId?: string): void => {
    listener?.({ type: 'native.call', aiRunId: 'run_task', sessionId: store.getSnapshot().ai.sessionId, timestampMs: 1, callId, toolName, args, status: 'running', ...(taskGraphId ? { taskGraphId } : {}) })
  }
  return { bus, store, responses, emit, a, b }
}

describe('长程预览提交 · AAA', () => {
  it('AAA: 融合预览提交产生真实 revision，撤销恢复源部件；无任务上下文拒绝', async () => {
    // Arrange
    const { bus, store, responses, emit, a, b } = fixture(true)
    // Act
    emit('design.fuse_fillet', 'fuse_call', { sourceA: a, sourceB: b, radius: 4 }, 'graph_commit')
    await vi.waitFor(() => { expect(responses).toHaveLength(1) })
    const previewId = store.getSnapshot().ai.preview!.previewId
    expect(bus.revision()).toBe(1)
    emit('design.commit_preview', 'commit_call', { previewId }, 'graph_commit')
    await vi.waitFor(() => { expect(responses).toHaveLength(2) })
    // Assert
    expect(responses[1]).toMatchObject({ applied: true, previewId, revision: 2 })
    expect(Object.keys(bus.document().components)).toHaveLength(1)
    expect(bus.document().components[a]).toBeUndefined()
    store.undo()
    expect(bus.document().components[a]).toBeDefined()
    expect(bus.document().components[b]).toBeDefined()
    const revision = bus.revision()
    emit('design.commit_preview', 'unauthorized_commit', { previewId: 'pv_unauthorized' })
    await vi.waitFor(() => { expect(responses).toHaveLength(3) })
    expect(responses[2]).toMatchObject({ ok: false, code: 'AI_E_PERMISSION_DENIED' })
    expect(bus.revision()).toBe(revision)
    store.dispose()
  })

  it('AAA: 完整生成树在自动任务中编译、验收、提交并可撤销', async () => {
    // Arrange
    const { bus, store, responses, emit } = fixture()
    const candidateText = JSON.stringify({
      schema: 'fastlda.design-tree-gen/v1', name: '长程机身',
      roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600, width: 200, height: 100 }, children: [] }],
      acceptance: [{ check: 'component_count', type: 'body', equals: 1 }],
    })
    // Act
    emit('design.commit_preview', 'candidate_commit', { candidateText }, 'graph_candidate')
    await vi.waitFor(() => { expect(responses).toHaveLength(1) })
    // Assert
    expect(responses[0]).toMatchObject({ applied: true, revision: 1 })
    expect(Object.values(bus.document().components)[0]?.name).toBe('body')
    expect(bus.canUndo()).toBe(true)
    store.undo()
    expect(Object.keys(bus.document().components)).toHaveLength(0)
    store.dispose()
  })

  it('AAA: 原生命令经真实预览后提交，不另建直接写入通道', async () => {
    // Arrange
    const { bus, store, responses, emit } = fixture()
    const commands = [{ type: 'component.create', payload: { type: 'body', parentId: null, clientId: 'body', name: '命令机身', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } }]
    // Act
    emit('design.commit_preview', 'commands_commit', { commands, baseRevision: 0, intent: '长程创建机身' }, 'graph_commands')
    await vi.waitFor(() => { expect(responses).toHaveLength(1) })
    // Assert
    expect(responses[0]).toMatchObject({ applied: true, revision: 1 })
    expect(Object.values(bus.document().components)[0]?.name).toBe('命令机身')
    expect(bus.previewIds()).toHaveLength(0)
    store.undo()
    expect(Object.keys(bus.document().components)).toHaveLength(0)
    store.dispose()
  })
})
