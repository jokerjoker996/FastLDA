import { describe, expect, it, vi } from 'vitest'
import { COMMAND_SCHEMA, type DesignCommand } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument, type FastLDACommandBus } from '@fastlda/core'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../../packages/ui/src/ports'
import { createEditorStore, type EditorStore } from '../../packages/ui/src/session/store'
import { createParametricWorkflowBus } from '../../packages/ui/src/session/parametric-workflow-bus'
import { previewFuseFilletWorkflow } from '../../packages/ui/src/session/fairing-workflow'
import { evaluateFuseFillet } from '../../apps/desktop/src/renderer/src/bridge/fairing'
import { createFairingGeometryPort } from '../../apps/desktop/src/renderer/src/bridge/fairing-port'

function createComponent(payload: Record<string, unknown>): DesignCommand {
  return { schema: COMMAND_SCHEMA, type: 'component.create', payload, source: 'user', baseRevision: 0 }
}

function commit(bus: FastLDACommandBus, commands: DesignCommand[]): Record<string, string> {
  const result = bus.commit(commands.map(command => ({ ...command, baseRevision: bus.revision() })), { source: 'user' })
  expect(result.ok, JSON.stringify(result.error)).toBe(true)
  if (!result.created) throw new Error('测试部件创建失败')
  return result.created
}

function busWithBodies(): { bus: FastLDACommandBus; a: string; b: string } {
  const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: '融合测试', createdAtMs: 0 }))
  const created = commit(bus, [
    createComponent({ type: 'body', parentId: null, clientId: 'a', name: '椭球甲', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } }),
    createComponent({ type: 'body', parentId: null, clientId: 'b', name: '椭球乙', frame: { position: [120, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } }),
  ])
  return { bus, a: created.a!, b: created.b! }
}

function storeWithBus(bus: FastLDACommandBus, ai?: AiPort): EditorStore {
  const document = (): DocumentLike => bus.document() as unknown as DocumentLike
  return createEditorStore({ ports: {
    bus: bus as unknown as EditorPorts['bus'],
    document: { getDocument: document, subscribe: listener => bus.subscribe(() => listener(document())) },
    fairingGeometry: createFairingGeometryPort(),
    ...(ai ? { ai } : {}),
  } })
}

function workflowWithBus(bus: FastLDACommandBus) {
  return createParametricWorkflowBus({
    bus: bus as never,
    document: { getDocument: () => bus.document() as unknown as DocumentLike, subscribe: () => () => undefined },
  }, () => bus.revision())
}

function previewForTest(bus: FastLDACommandBus, input: Parameters<typeof previewFuseFilletWorkflow>[1]) {
  return previewFuseFilletWorkflow(workflowWithBus(bus), input, createFairingGeometryPort())
}

describe('两两光顺融合 · AAA', () => {
  it('AAA: 两椭球并集圆角有实测边界、真实体积和稳定配方哈希', async () => {
    // Arrange
    const { bus, a, b } = busWithBodies()
    // Act
    const result = await evaluateFuseFillet(bus.document(), { sourceA: a, sourceB: b, radius: 5 })
    // Assert
    expect(result.evidence.valid).toBe(true)
    expect(result.evidence.resultShapeType).toBe('solid')
    expect(result.evidence.edgeCount).toBe(2)
    expect(result.evidence.triangleCount).toBeGreaterThan(3)
    expect(result.evidence.volumeMm3).toBeGreaterThan(0)
    expect(result.evidence.bbox.xmin).toBeCloseTo(-100, 4)
    expect(result.evidence.bbox.xmax).toBeCloseTo(220, 4)
    expect(result.evidence.bbox.ymin).toBeCloseTo(-50, 4)
    expect(result.commands[0]?.type).toBe('component.create')
    expect(result.commands[1]?.type).toBe('component.delete')
    const again = await evaluateFuseFillet(bus.document(), { sourceA: a, sourceB: b, radius: 5 })
    expect(again.evidence.sourceHash).toBe(result.evidence.sourceHash)
  })

  it('AAA: 机身机臂变半径预览保留源部件，应用和撤销均走真实事务', async () => {
    // Arrange
    const { bus, a } = busWithBodies()
    const arm = commit(bus, [createComponent({
      type: 'arm', parentId: null, clientId: 'arm', name: '圆机臂',
      frame: { position: [60, 0, 0] },
      params: { root: [0, 0, 0], tip: [120, 0, 0], section: 'round', diameter: 30, taper: 1 },
    })])
    const store = storeWithBus(bus)
    // Act
    const result = await previewForTest(bus, { sourceA: a, sourceB: arm.arm!, radius: { start: 3, end: 5 }, sourcePolicy: 'preserve' })
    // Assert
    expect(result.validation.ok, JSON.stringify(result.validation.issues)).toBe(true)
    expect(Object.keys(result.preview.shadowDocument.components)).toHaveLength(4)
    expect(result.evidence.sourceHash).toMatch(/^sha256:/)
    const applied = bus.applyPreview(result.preview.id, result.preview.baseRevision)
    expect(applied.ok).toBe(true)
    expect(Object.keys(bus.document().components)).toHaveLength(4)
    expect(bus.revision()).toBe(3)
    bus.undo()
    expect(Object.keys(bus.document().components)).toHaveLength(3)
    expect(bus.canUndo()).toBe(true)
    store.dispose()
  })

  it('AAA: 手动与 AI 入口共用候选预览和撤销', async () => {
    // Arrange
    const { bus, a, b } = busWithBodies()
    let listener: ((event: AiRunEvent) => void) | undefined
    const responses: unknown[] = []
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async () => ({ ok: true, answer: 'unused' }),
      subscribe: next => { listener = next; return () => undefined },
      respondNative: async (_callId, result) => { responses.push(result); return true },
    }
    const store = storeWithBus(bus, ai)
    const sessionId = store.getSnapshot().ai.sessionId
    // Act: 手动入口
    const accepted = await store.previewFuseFillet({ sourceA: a, sourceB: b, radius: 5, sourcePolicy: 'preserve' })
    expect(accepted, store.getSnapshot().ai.message ?? undefined).toBe(true)
    expect(store.getSnapshot().ai.preview?.candidateReport?.validation?.geometryStatus).toBe('pass')
    store.applyAiPreview()
    expect(Object.keys(bus.document().components)).toContain(a)
    const afterManual = bus.revision()
    // Act: AI 原生工具入口
    listener?.({ type: 'native.call', aiRunId: 'run-fairing', sessionId, timestampMs: 1, callId: 'native-fairing', toolName: 'design.fuse_fillet', args: { sourceA: a, sourceB: b, radius: 4, sourcePolicy: 'preserve' }, status: 'running' })
    await vi.waitFor(() => { expect(responses.length).toBe(1) })
    // Assert
    expect(store.getSnapshot().ai.preview?.candidateReport?.validation?.geometryStatus).toBe('pass')
    expect(store.getSnapshot().ai.preview?.commands[0]?.type).toBe('component.create')
    expect(bus.revision()).toBe(afterManual)
    store.applyAiPreview()
    expect(bus.canUndo()).toBe(true)
    store.dispose()
  })

  it('AAA: consume 消耗源部件，单次撤销恢复两个源', async () => {
    // Arrange
    const { bus, a, b } = busWithBodies()
    const before = bus.document().components
    // Act
    const result = await previewForTest(bus, { sourceA: a, sourceB: b, radius: 4 })
    expect(result.validation.ok, JSON.stringify(result.validation.issues)).toBe(true)
    expect(bus.applyPreview(result.preview.id, result.preview.baseRevision).ok).toBe(true)
    // Assert
    expect(bus.document().components[a]).toBeUndefined()
    expect(bus.document().components[b]).toBeUndefined()
    const derived = Object.values(bus.document().components).find(component => component.geometry?.templateId === 'fastlda.operation.fuse_fillet')
    expect(derived?.params['sourceHash']).toMatch(/^sha256:/)
    expect(derived?.mesh?.indices.length).toBeGreaterThan(3)
    bus.undo()
    expect(bus.document().components).toEqual(before)
  })

  it('AAA: 分离部件、非法半径、重复源和不支持模板不会创建候选', async () => {
    // Arrange
    const { bus, a, b } = busWithBodies()
    const store = storeWithBus(bus)
    const separated = commit(bus, [createComponent({ type: 'body', parentId: null, clientId: 'separated', name: '分离椭球', frame: { position: [600, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } })])
    // Act / Assert
    await expect(evaluateFuseFillet(bus.document(), { sourceA: a, sourceB: a })).rejects.toMatchObject({ code: 'E_FAIRING_SOURCES' })
    await expect(evaluateFuseFillet(bus.document(), { sourceA: a, sourceB: b, radius: 0 })).rejects.toMatchObject({ code: 'E_FAIRING_RADIUS' })
    await expect(evaluateFuseFillet(bus.document(), { sourceA: a, sourceB: separated.separated!, radius: 5 })).rejects.toMatchObject({ code: 'E_FAIRING_DISCONNECTED' })
    const wing = commit(bus, [createComponent({ type: 'wing', parentId: null, clientId: 'wing', name: '未知翼面模板', geometry: { templateId: 'custom.wing', generatorVersion: '1' }, params: { wingMode: 'template', span: 100, rootChord: 50, tipChord: 30 } })])
    await expect(evaluateFuseFillet(bus.document(), { sourceA: wing.wing!, sourceB: b, radius: 5 })).rejects.toMatchObject({ code: 'E_FAIRING_UNSUPPORTED_TEMPLATE' })
    expect(await store.previewFuseFillet({ sourceA: a, sourceB: b, radius: -1 })).toBe(false)
    expect(bus.previewIds()).toHaveLength(0)
    expect(store.getSnapshot().ai.preview).toBeNull()
    store.dispose()
  })
})
