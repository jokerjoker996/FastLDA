import { describe, expect, it } from 'vitest'
import { createNativeTools } from '../../apps/desktop/src/main/ai/harness/native-tools'
import type { HarnessRunEvent } from '@fastlda/ai'
import { makeBus } from '../../packages/ui/test/fixtures/fakeBus'
import { createEditorStore } from '../../packages/ui/src/session/store'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../../packages/ui/src/ports'
import type { FastLDADocument } from '@fastlda/contracts'

const context = { aiRunId: 'run_modeling', sessionId: 's', mode: 'plan' as const }

describe('建模只读原生工具 Schema 与权限 · AAA', () => {
  it('AAA: 计划模式暴露两个 R0 工具及完整目标/测量 Schema', () => {
    // Arrange
    const tools = createNativeTools({ emit: () => undefined, approvals: { request: async () => { throw new Error('R0 不应审批') } } })
    // Act
    const schemas = tools.schemas(context)
    const contextSchema = schemas.find(item => item.function.name === 'design.get_modeling_context')
    const measureSchema = schemas.find(item => item.function.name === 'geometry.measure')
    // Assert
    expect(contextSchema).toBeDefined()
    expect(measureSchema).toBeDefined()
    expect(contextSchema?.function.parameters.properties).toHaveProperty('targetIds')
    expect(contextSchema?.function.parameters.properties).toHaveProperty('include')
    expect(measureSchema?.function.parameters.properties).toHaveProperty('metrics')
    expect(measureSchema?.function.parameters.properties).toHaveProperty('space')
    expect(measureSchema?.function.parameters.properties).toHaveProperty('densityKgPerM3')
    expect(tools.permissionOf('design.get_modeling_context')).toBe('R0')
    expect(tools.permissionOf('geometry.measure')).toBe('R0')
  })

  it('AAA: 计划模式 R0 调用无需审批，仍经 native.call 回传', async () => {
    // Arrange
    const events: HarnessRunEvent[] = []
    const tools = createNativeTools({ emit: event => events.push(event), approvals: { request: async () => { throw new Error('R0 不应审批') } } })
    // Act
    const pending = tools.execute('model', 'geometry.measure', { scope: 'targets', targetIds: [], metrics: ['bbox'] }, context)
    await new Promise(resolve => setImmediate(resolve))
    const call = events.find(event => event.type === 'native.call')
    const resolved = tools.resolve(call!.callId!, { ok: true, result: { revision: 3, measurements: [], unknown: [], skipped: [] } })
    const result = await pending
    // Assert
    expect(call?.toolName).toBe('geometry.measure')
    expect(resolved).toBe(true)
    expect(result).toMatchObject({ ok: true, result: { revision: 3, measurements: [] } })
  })
})

describe('UI native.call 建模只读执行 · AAA', () => {
  it('AAA: 渲染侧返回深层真实参数、链接和局部/世界测量', async () => {
    // Arrange
    const listeners: ((event: AiRunEvent) => void)[] = []
    const responses: unknown[] = []
    const fake = makeBus()
    const document = fake.bus.getDocument() as unknown as FastLDADocument
    Object.assign(document, {
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      axes: { forward: '+X', right: '+Y', up: '+Z', eulerOrder: 'Rz*Ry*Rx' },
      globals: {}, airfoils: {},
    })
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async () => ({ ok: true, answer: 'unused' }),
      subscribe: listener => { listeners.push(listener); return () => undefined },
      respondNative: async (_callId, result) => { responses.push(result); return true },
    }
    const ports: EditorPorts = {
      bus: fake.bus,
      document: { getDocument: () => fake.bus.getDocument() as DocumentLike, subscribe: listener => fake.bus.subscribe(listener) },
      ai,
    }
    const store = createEditorStore({ ports })
    const sessionId = store.getSnapshot().ai.sessionId
    // Act
    listeners.forEach(listener => listener({
      type: 'native.call', aiRunId: 'r', sessionId, timestampMs: 1, callId: 'context',
      toolName: 'design.get_modeling_context', args: { scope: 'targets', targetIds: ['asm_1'], depth: 4 },
    }))
    await new Promise(resolve => setImmediate(resolve))
    listeners.forEach(listener => listener({
      type: 'native.call', aiRunId: 'r', sessionId, timestampMs: 2, callId: 'measure',
      toolName: 'geometry.measure', args: { scope: 'targets', targetIds: ['rot_1'], metrics: ['bbox', 'topology'], space: 'both' },
    }))
    await new Promise(resolve => setImmediate(resolve))
    // Assert
    expect(responses).toHaveLength(2)
    const contextResult = responses[0] as { parts: { id: string; params?: Record<string, unknown> }[]; links: unknown[]; validation: { ok: boolean | null } }
    expect(contextResult.parts.find(part => part.id === 'rot_1')?.params?.diameter).toBe(254)
    expect(contextResult.links).toHaveLength(1)
    expect(contextResult.validation.ok).toBe(true)
    const measureResult = responses[1] as { measurements: { localBBox: unknown; worldBBox: unknown; watertight: boolean | null }[] }
    expect(measureResult.measurements[0]?.localBBox).not.toBeNull()
    expect(measureResult.measurements[0]?.worldBBox).not.toBeNull()
    expect(measureResult.measurements[0]?.watertight).not.toBeNull()
    store.dispose()
  })
})
