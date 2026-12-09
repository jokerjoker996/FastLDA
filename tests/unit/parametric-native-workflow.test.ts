import { describe, expect, it } from 'vitest'
import { createCommandBus } from '@fastlda/core'
import { compileDesignTreeGen } from '@fastlda/io'
import { createEditorStore } from '../../packages/ui/src/session/store'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts } from '../../packages/ui/src/ports'

function harness() {
  const generated = compileDesignTreeGen({
    schema: 'fastlda.design-tree-gen/v1',
    roots: [{
      ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600, width: 200, height: 100 },
      children: [{ ref: 'rotor', type: 'rot', geometry: { templateId: 'fastlda.rot.prop' }, params: { diameter: 300, bladeCount: 3 }, children: [] }],
    }],
  }, { seed: 'native-integration', appVersion: 'test' })
  const bus = createCommandBus(generated.document!)
  const listeners: ((event: AiRunEvent) => void)[] = []
  const responses: unknown[] = []
  const ai: AiPort = {
    isConfigured: () => true,
    requestDesign: async () => ({ ok: true, answer: 'unused' }),
    subscribe: listener => { listeners.push(listener); return () => undefined },
    respondNative: async (_callId, result) => { responses.push(result); return true },
  }
  const ports: EditorPorts = {
    bus: bus as unknown as EditorPorts['bus'],
    document: {
      getDocument: () => bus.document() as unknown as DocumentLike,
      subscribe: listener => bus.subscribe(document => listener(document as unknown as DocumentLike)),
    },
    ai,
  }
  const store = createEditorStore({ ports })
  const call = async (callId: string, toolName: string, args: Record<string, unknown>) => {
    const event: AiRunEvent = {
      type: 'native.call', aiRunId: 'native_parametric', sessionId: store.getSnapshot().ai.sessionId,
      timestampMs: 1, callId, toolName, args,
    }
    listeners.forEach(listener => listener(event))
    await new Promise(resolve => setImmediate(resolve))
  }
  return { bus, store, responses, call, rotorId: generated.idMap.rotor! }
}

describe('真实 EditorStore 参数候选集成 · AAA', () => {
  it('AAA: 候选定稿驱动真实视口，用户接受前正式文档不变且响应不泄漏 shadowDocument', async () => {
    // Arrange
    const { bus, store, responses, call, rotorId } = harness()
    // Act
    await call('preview_1', 'design.preview_parametric_edit', {
      schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters',
      items: [{ componentId: rotorId, param: 'diameter', value: 320 }],
      acceptance: [{ check: 'param_equals', componentId: rotorId, param: 'diameter', equals: 320 }],
      budget: { maxRepairAttempts: 1, maxGeometryMs: 5000 },
    })
    const unwrap = (value: unknown): Record<string, unknown> => {
      const record = value as Record<string, unknown>
      return record.ok === false ? record : (record.result ?? record) as Record<string, unknown>
    }
    const candidateId = String(unwrap(responses[0]).candidateId)
    await call('inspect_1', 'design.inspect_candidate', { candidateId })
    await call('finalize_1', 'design.finalize_candidate', { candidateId })
    const evidence = responses.map(unwrap)
    // Assert：定稿后视口读 shadow，正式文档仍保持原值。
    expect(evidence[0]).toMatchObject({ status: 'ready_for_user', validation: { preserve: 'pass' } })
    expect(evidence[1]).toMatchObject({ status: 'active', report: { status: 'ready_for_user' } })
    expect(store.activeDoc().components[rotorId]?.params.diameter).toBe(320)
    expect(bus.document().components[rotorId]?.params.diameter).toBe(300)
    expect(bus.revision()).toBe(0)
    const finalized = responses[2] as { preview: Record<string, unknown> }
    expect(finalized.preview.previewId).toBeTruthy()
    expect(finalized.preview.shadowDocument).toBeUndefined()
    expect(finalized.preview.candidateDocument).toBeUndefined()
    // Act：只有模拟真实用户接受后才提交。
    store.applyAiPreview()
    // Assert
    expect(bus.document().components[rotorId]?.params.diameter).toBe(320)
    expect(bus.revision()).toBe(1)
    store.dispose()
  })

  it('AAA: 重新载入项目清空候选账本，旧 candidateId 不能跨项目定稿', async () => {
    // Arrange
    const { bus, store, responses, call, rotorId } = harness()
    await call('preview_project', 'design.preview_parametric_edit', {
      schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters',
      items: [{ componentId: rotorId, param: 'diameter', value: 320 }],
      acceptance: [{ check: 'param_equals', componentId: rotorId, param: 'diameter', equals: 320 }],
    })
    const candidateId = (responses[0] as { result: { candidateId: string } }).result.candidateId
    // Act
    store.reloadFromPort()
    await call('finalize_project', 'design.finalize_candidate', { candidateId })
    // Assert
    expect(responses[1]).toMatchObject({ ok: false, code: 'E_CANDIDATE_NOT_FOUND' })
    expect(bus.document().components[rotorId]?.params.diameter).toBe(300)
    expect(bus.revision()).toBe(0)
    store.dispose()
  })
})
