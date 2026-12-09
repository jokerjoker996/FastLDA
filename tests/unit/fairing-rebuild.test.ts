import { describe, expect, it, vi } from 'vitest'
import { COMMAND_SCHEMA, type DesignCommand } from '@fastlda/contracts'
import { createCommandBus, createEmptyDocument, type FastLDACommandBus } from '@fastlda/core'
import type { DocumentLike, EditorPorts, FairingGeometryPort } from '../../packages/ui/src/ports'
import { createEditorStore, type EditorStore } from '../../packages/ui/src/session/store'
import { createParametricWorkflowBus } from '../../packages/ui/src/session/parametric-workflow-bus'
import { previewFairingEvaluationWorkflow, previewFuseFilletWorkflow } from '../../packages/ui/src/session/fairing-workflow'
import { createFairingGeometryPort } from '../../apps/desktop/src/renderer/src/bridge/fairing-port'
import { inspectFairingRebuild, rebuildFuseFillet } from '../../apps/desktop/src/renderer/src/bridge/fairing-rebuild'

function command(type: string, payload: Record<string, unknown>): DesignCommand {
  return { schema: COMMAND_SCHEMA, type, payload, source: 'user', baseRevision: 0 }
}

function commit(bus: FastLDACommandBus, type: string, payload: Record<string, unknown>) {
  const result = bus.commit([{ ...command(type, payload), baseRevision: bus.revision() }], { source: 'user' })
  expect(result.ok, JSON.stringify(result.error)).toBe(true)
  return result
}

function workflow(bus: FastLDACommandBus) {
  return createParametricWorkflowBus({
    bus: bus as unknown as EditorPorts['bus'],
    document: { getDocument: () => bus.document() as unknown as DocumentLike, subscribe: () => () => undefined },
  }, () => bus.revision())
}

function fixture(sourcePolicy: 'consume' | 'preserve' = 'preserve') {
  const bus = createCommandBus(createEmptyDocument({ documentId: 'doc_01ARZ3NDEKTSV4RRFFQ69G5FAV', name: '配方重建', createdAtMs: 0 }))
  const created = bus.commit([
    command('component.create', { type: 'body', parentId: null, clientId: 'a', name: '机身', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } }),
    command('component.create', { type: 'body', parentId: null, clientId: 'b', name: '舱段', frame: { position: [120, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } }),
  ], { source: 'user' })
  expect(created.ok, JSON.stringify(created.error)).toBe(true)
  return { bus, a: created.created!.a!, b: created.created!.b! }
}

async function fuse(bus: FastLDACommandBus, a: string, b: string, sourcePolicy: 'consume' | 'preserve') {
  const before = new Set(Object.keys(bus.document().components))
  const result = await previewFuseFilletWorkflow(workflow(bus), { sourceA: a, sourceB: b, radius: 4, sourcePolicy }, createFairingGeometryPort())
  expect(result.validation.ok, JSON.stringify(result.validation.issues)).toBe(true)
  expect(bus.applyPreview(result.preview.id, result.preview.baseRevision).ok).toBe(true)
  const id = Object.keys(bus.document().components).find(key => !before.has(key))!
  return { id, initial: bus.document().components[id]! }
}

function storeWith(bus: FastLDACommandBus, geometry = createFairingGeometryPort()): EditorStore {
  const document = () => bus.document() as unknown as DocumentLike
  return createEditorStore({ ports: {
    bus: bus as unknown as EditorPorts['bus'],
    document: { getDocument: document, subscribe: listener => bus.subscribe(() => listener(document())) },
    fairingGeometry: geometry,
  } })
}

function changeLength(bus: FastLDACommandBus, id: string, value: number) {
  commit(bus, 'component.set_param', { componentId: id, param: 'length', value })
}

describe('光顺配方稳定 ID 与自动重建 · AAA', () => {
  it('AAA: preserve 读取最新源参数，原子替换网格并保留派生 ID', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id, initial } = await fuse(bus, a, b, 'preserve')
    const assembly = commit(bus, 'component.create', { type: 'body', parentId: null, clientId: 'parent', name: '独立父级', frame: { position: [500, 500, 500] }, params: { shape: 'ellipsoid', length: 50, width: 50, height: 50 } })
    const parentId = assembly.created!.parent!
    commit(bus, 'component.reparent', { componentId: id, newParentId: parentId, keepWorldTransform: true })
    expect(inspectFairingRebuild(bus.document(), id).status).toBe('ready')
    // Act
    changeLength(bus, a, 220)
    expect(inspectFairingRebuild(bus.document(), id).status).toBe('stale')
    const evaluated = await rebuildFuseFillet(bus.document(), id)
    const preview = previewFairingEvaluationWorkflow(workflow(bus), evaluated, createFairingGeometryPort())
    // Assert
    expect(preview.validation.ok, JSON.stringify(preview.validation.issues)).toBe(true)
    expect(evaluated.commands[0]?.type).toBe('component.update_derived')
    expect(bus.applyPreview(preview.preview.id, preview.preview.baseRevision).ok).toBe(true)
    const rebuilt = bus.document().components[id]!
    expect(rebuilt.id).toBe(id)
    expect(rebuilt.parentId).toBe(parentId)
    expect(rebuilt.mesh).not.toEqual(initial.mesh)
    expect(rebuilt.params.sourceHash).toBe(inspectFairingRebuild(bus.document(), id).sourceHash)
    expect(bus.document().components[a]?.params.length).toBe(220)
    expect(bus.document().components[b]).toBeDefined()
    bus.undo()
    expect(bus.document().components[id]?.mesh).toEqual(initial.mesh)
  })

  it('AAA: consume 用快照重建且不复活源部件', async () => {
    // Arrange
    const { bus, a, b } = fixture('consume')
    const { id } = await fuse(bus, a, b, 'consume')
    // Act
    const evaluated = await rebuildFuseFillet(bus.document(), id)
    const preview = previewFairingEvaluationWorkflow(workflow(bus), evaluated, createFairingGeometryPort())
    // Assert
    expect(preview.validation.ok, JSON.stringify(preview.validation.issues)).toBe(true)
    expect(bus.applyPreview(preview.preview.id, preview.preview.baseRevision).ok).toBe(true)
    expect(bus.document().components[id]?.params.sourceHash).toMatch(/^sha256:/)
    expect(bus.document().components[a]).toBeUndefined()
    expect(bus.document().components[b]).toBeUndefined()
    expect(inspectFairingRebuild(bus.document(), id).status).toBe('ready')
  })

  it('AAA: 自动模式不请求审批，源修改后只重建一次且可单次撤销', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id, initial } = await fuse(bus, a, b, 'preserve')
    const base = createFairingGeometryPort()
    const geometry: FairingGeometryPort = { ...base, rebuild: vi.fn(base.rebuild!) }
    const store = storeWith(bus, geometry)
    store.setAiOptions({ mode: 'auto' })
    // Act
    changeLength(bus, a, 240)
    await vi.waitFor(() => {
      expect(bus.document().components[id]?.params.sourceHash).toBe(inspectFairingRebuild(bus.document(), id).sourceHash)
    }, { timeout: 10000, interval: 25 })
    // Assert
    expect(geometry.rebuild).toHaveBeenCalledTimes(1)
    expect(bus.document().components[id]?.id).toBe(id)
    expect(store.getSnapshot().ai.pendingApproval).toBeNull()
    expect(store.getSnapshot().fairingRebuilds[id]).toBeUndefined()
    const rebuiltMesh = bus.document().components[id]?.mesh
    bus.undo()
    expect(bus.document().components[id]?.mesh).toEqual(initial.mesh)
    expect(bus.document().components[a]?.params.length).toBe(240)
    expect(rebuiltMesh).not.toEqual(initial.mesh)
    store.dispose()
  })

  it('AAA: 审批模式只标过期，显式重建才提交；计划模式保持只读', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id } = await fuse(bus, a, b, 'preserve')
    const base = createFairingGeometryPort()
    const geometry: FairingGeometryPort = { ...base, rebuild: vi.fn(base.rebuild!) }
    const store = storeWith(bus, geometry)
    // Act
    changeLength(bus, a, 220)
    await vi.waitFor(() => { expect(store.getSnapshot().fairingRebuilds[id]?.status).toBe('stale') })
    // Assert
    expect(geometry.rebuild).not.toHaveBeenCalled()
    const before = bus.revision()
    store.setAiOptions({ mode: 'plan' })
    expect(await store.rebuildFuseFillet(id)).toBe(false)
    expect(bus.revision()).toBe(before)
    store.setAiOptions({ mode: 'approval' })
    expect(await store.rebuildFuseFillet(id)).toBe(true)
    expect(bus.document().components[id]?.params.sourceHash).toBe(inspectFairingRebuild(bus.document(), id).sourceHash)
    store.dispose()
  })

  it('AAA: 失败保留旧网格且不无限重试，缺失源明确报错', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id, initial } = await fuse(bus, a, b, 'preserve')
    const base = createFairingGeometryPort()
    const geometry: FairingGeometryPort = { ...base, rebuild: vi.fn(base.rebuild!) }
    const store = storeWith(bus, geometry)
    store.setAiOptions({ mode: 'auto' })
    // Act：远离另一源，真实布尔失败而不是伪造通过。
    commit(bus, 'component.set_frame', { componentId: a, frame: { position: [600, 0, 0] } })
    await vi.waitFor(() => { expect(store.getSnapshot().fairingRebuilds[id]?.status).toBe('rebuild_failed') }, { timeout: 10000, interval: 25 })
    await new Promise(resolve => setTimeout(resolve, 120))
    // Assert
    expect(geometry.rebuild).toHaveBeenCalledTimes(1)
    expect(bus.document().components[id]?.mesh).toEqual(initial.mesh)
    expect(store.getSnapshot().fairingRebuilds[id]?.message).toContain('旧结果未删除')
    commit(bus, 'component.delete', { componentIds: [b], cascade: 'subtree' })
    expect(store.getSnapshot().fairingRebuilds[id]?.status).toBe('missing_source')
    expect(bus.document().components[id]?.mesh).toEqual(initial.mesh)
    store.dispose()
  })

  it('AAA: 派生更新命令拒绝普通部件与跨模板改写', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id, initial } = await fuse(bus, a, b, 'preserve')
    // Act
    const wrongTemplate = bus.commit([{ ...command('component.update_derived', {
      componentId: id, params: initial.params,
      geometry: { templateId: 'fastlda.body', generatorVersion: '1' },
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
    }), baseRevision: bus.revision() }], { source: 'user' })
    const ordinary = bus.commit([{ ...command('component.update_derived', {
      componentId: a, params: {}, geometry: { templateId: 'fastlda.operation.fuse_fillet', generatorVersion: '1' },
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
    }), baseRevision: bus.revision() }], { source: 'user' })
    // Assert
    expect(wrongTemplate.error?.code).toBe('E_IMMUTABLE_FIELD')
    expect(ordinary.error?.code).toBe('E_IMMUTABLE_FIELD')
    expect(bus.document().components[id]?.mesh).toEqual(initial.mesh)
    expect(bus.document().components[b]).toBeDefined()
  })
})


describe('光顺配方并发与销毁保护 · AAA', () => {
  it('AAA: 重建期间继续改参会丢弃旧候选，并按最新源再算', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id } = await fuse(bus, a, b, 'preserve')
    const base = createFairingGeometryPort()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    const geometry: FairingGeometryPort = {
      ...base,
      rebuild: vi.fn(async (document, componentId) => {
        calls += 1
        const evaluated = await base.rebuild!(document, componentId)
        if (calls === 1) await gate
        return evaluated
      }),
    }
    const store = storeWith(bus, geometry)
    store.setAiOptions({ mode: 'auto' })
    // Act
    changeLength(bus, a, 220)
    await vi.waitFor(() => { expect(geometry.rebuild).toHaveBeenCalledTimes(1) }, { timeout: 10000 })
    changeLength(bus, a, 240)
    release()
    await vi.waitFor(() => {
      expect(geometry.rebuild).toHaveBeenCalledTimes(2)
      expect(bus.document().components[id]?.params.sourceHash).toBe(inspectFairingRebuild(bus.document(), id).sourceHash)
    }, { timeout: 10000, interval: 25 })
    // Assert
    expect(bus.document().components[a]?.params.length).toBe(240)
    expect(store.getSnapshot().fairingRebuilds[id]).toBeUndefined()
    store.dispose()
  })

  it('AAA: dispose 后完成中的几何也不得写回正式文档', async () => {
    // Arrange
    const { bus, a, b } = fixture()
    const { id } = await fuse(bus, a, b, 'preserve')
    const base = createFairingGeometryPort()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const geometry: FairingGeometryPort = {
      ...base,
      rebuild: vi.fn(async (document, componentId) => {
        const evaluated = await base.rebuild!(document, componentId)
        await gate
        return evaluated
      }),
    }
    const store = storeWith(bus, geometry)
    changeLength(bus, a, 220)
    // Act
    const pending = store.rebuildFuseFillet(id)
    await vi.waitFor(() => { expect(store.getSnapshot().fairingRebuilds[id]?.status).toBe('rebuilding') }, { timeout: 10000 })
    const before = bus.revision()
    store.dispose()
    release()
    // Assert
    expect(await pending).toBe(false)
    expect(bus.revision()).toBe(before)
    expect(bus.document().components[id]?.params.sourceHash).not.toBe(inspectFairingRebuild(bus.document(), id).sourceHash)
  })
})
