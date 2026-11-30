import { describe, expect, it } from 'vitest'
import { createAeroWorkspace } from '../../apps/desktop/src/renderer/src/bridge/aero-workspace'
import { makeBus } from '../../packages/ui/test/fixtures/fakeBus'
import { createEditorStore } from '../../packages/ui/src/session/store'
import type { AiPort, AiRunEvent, DocumentLike, EditorPorts, AeroResultData } from '../../packages/ui/src/ports'

const resultFixture: AeroResultData = {
  summary: { referenceArea: 1, cl: 0.2, lift: 12.3, force: [1, 0, 2], moment: [0, 0, 0], maxNormalResidual: 1e-4, bodyCpMin: 0, bodyCpMax: 1 },
  conditions: { speed: 22, angleOfAttackDeg: 2, density: 1.2, freestream: [-22, 0, 0], solverMode: 'hybrid' },
  wingPanels: [], bodyPanels: [], filaments: [], rotorModels: [], wakes: [], displayMeshes: [], fieldSamples: [],
  iterations: 2, converged: true, residualHistory: [1, 0.1], warnings: [],
}

describe('共享 AeroWorkspace 与原生调用 · AAA', () => {
  it('AAA: 原生设置校验、运行和结果摘要共享同一 revision', async () => {
    // Arrange
    let observedSpeed = 0
    const workspace = createAeroWorkspace({ run: async (_document, options) => { observedSpeed = -options.freestream[0]!; return resultFixture } })
    const listeners: ((event: AiRunEvent) => void)[] = []
    const responses: unknown[] = []
    const fake = makeBus()
    const ai: AiPort = {
      isConfigured: () => true, requestDesign: async () => ({ ok: true, answer: 'unused' }),
      subscribe: listener => { listeners.push(listener); return () => undefined },
      respondNative: async (_callId, result) => { responses.push(result); return true },
    }
    const ports: EditorPorts = { bus: fake.bus, document: { getDocument: () => fake.bus.getDocument() as DocumentLike, subscribe: listener => fake.bus.subscribe(listener) }, ai, aeroWorkspace: workspace }
    const store = createEditorStore({ ports })
    const sessionId = store.getSnapshot().ai.sessionId
    // Act
    listeners.forEach(listener => listener({ type: 'native.call', aiRunId: 'r', sessionId, timestampMs: 1, callId: 'c1', toolName: 'aero.propose_setup', args: { setup: { speedMps: 22, useAirfoilPolars: false } } }))
    await new Promise(resolve => setImmediate(resolve))
    listeners.forEach(listener => listener({ type: 'native.call', aiRunId: 'r', sessionId, timestampMs: 2, callId: 'c2', toolName: 'aero.run', args: {} }))
    await new Promise(resolve => setImmediate(resolve))
    // Assert
    expect(responses).toHaveLength(2)
    expect(responses[1]).toMatchObject({ resultRevision: 3, summary: { lift: 12.3 }, converged: true })
    expect(observedSpeed).toBe(22)
    expect(workspace.getSnapshot().resultRevision).toBe(3)
    store.dispose()
  })

  it('AAA: 非法工况在启动前拒绝，不调用求解器', async () => {
    // Arrange
    let calls = 0
    const workspace = createAeroWorkspace({ run: async () => { calls += 1; return resultFixture } })
    // Act
    const invalid = (): void => { workspace.setSetup({ speedMps: 0 }) }
    // Assert
    expect(invalid).toThrow('E_AERO_SPEED')
    expect(calls).toBe(0)
  })
})
