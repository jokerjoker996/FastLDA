import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiTurnResult, HarnessToolContext, RunTurnInput, ToolExecution, ToolRegistry } from '@fastlda/ai'
import { createDesignRunOrchestrator, type DesignTaskSnapshot } from '../../apps/desktop/src/main/ai/harness/design-run-orchestrator'
import type { DesignTaskAutoRepairPolicy, DesignTaskBudget, DesignTaskInvocation, DesignTaskNodeInput } from '../../apps/desktop/src/main/ai/harness/evidence-types'

const roots: string[] = []
const cleanups: { dispose(): void }[] = []
const defaultBudget: DesignTaskBudget = { maxModelCalls: 8, maxToolCalls: 32, maxDurationMs: 60_000 }
const context: HarnessToolContext = { aiRunId: 'run_auto_repair', sessionId: 'session_auto_repair', mode: 'auto' }

interface FixtureOptions {
  budget?: Partial<DesignTaskBudget>
  autoRepair?: Partial<DesignTaskAutoRepairPolicy> | boolean
  validate?(call: number): ToolExecution | Promise<ToolExecution>
  measure?(call: number): ToolExecution
  run?(input: RunTurnInput, call: number, revision: number): AiTurnResult | Promise<AiTurnResult>
  beforeCommit?(args: Record<string, unknown>, revision: number): void
}

async function fixture(options: FixtureOptions = {}) {
  const appDataDir = await mkdtemp(join(process.cwd(), 'tmp', 'long-auto-repair-'))
  roots.push(appDataDir)
  let revision = 0
  let validateCalls = 0
  let measureCalls = 0
  let nonTarget = { owner: 'user', payload: 'keep-me' }
  const commits: Record<string, unknown>[] = []
  const tools: ToolRegistry = {
    definitions: () => [], schemas: () => [], permissionOf: () => 'R0',
    execute: async (_caller, name, _args, toolContext) => {
      if (name === 'design.get_state') return { ok: true, result: { revision, componentCount: 1, byType: { body: 1 } } }
      if (name === 'design.validate') {
        validateCalls += 1
        if (options.validate) return options.validate(validateCalls)
        return { ok: true, result: { ok: true, issues: [] } }
      }
      if (name === 'geometry.measure') {
        measureCalls += 1
        if (options.measure) return options.measure(measureCalls)
        return { ok: true, result: { revision, measurements: [{ id: 'body_1', status: 'ok', issues: [] }] } }
      }
      if (name === 'checks.run') return { ok: true, result: { revision, issues: [] } }
      if (name === 'design.commit_preview') throw new Error('commitPreview mock should handle commits')
      if ((toolContext?.signal as AbortSignal | undefined)?.aborted) return { ok: false, code: 'AI_E_CANCELLED', message: 'aborted' }
      return { ok: true, result: { ok: true } }
    },
  }
  const commitPreview = vi.fn(async (args: Record<string, unknown>) => {
    options.beforeCommit?.(args, revision)
    if (args.baseRevision !== revision) {
      const error = new Error(`E_REVISION_CONFLICT: expected ${String(args.baseRevision)}, current ${revision}`) as Error & { code: string }
      error.code = 'E_REVISION_CONFLICT'
      throw error
    }
    commits.push(structuredClone(args))
    revision += 1
    return { applied: true, previewId: args.previewId ?? 'pv_candidate', revision }
  })
  const runTurn = vi.fn(async (input: RunTurnInput): Promise<AiTurnResult> => {
    await input.modelCallBudget?.consume()
    const call = runTurn.mock.calls.length
    if (options.run) return options.run(input, call, revision)
    return { ok: true, status: 'ok', aiRunId: `model_${call}`, repairAttemptsUsed: 0, previewId: `pv_${call}`, baseRevision: revision }
  })
  const orchestrator = createDesignRunOrchestrator({ appDataDir, tools, runTurn, commitPreview, emit: () => undefined })
  cleanups.push(orchestrator)
  return {
    appDataDir, orchestrator, runTurn, commitPreview, commits, tools,
    get revision() { return revision },
    get nonTarget() { return nonTarget },
    setNonTarget(value: { owner: string; payload: string }) { nonTarget = value },
    externalEdit() { revision += 1; nonTarget = { owner: 'user', payload: 'concurrent-edit-kept' } },
  }
}

function modelAndGate(gate: DesignTaskInvocation = { type: 'gate', toolName: 'design.validate', args: {} }): DesignTaskNodeInput[] {
  const budget = { ...defaultBudget }
  return [
    { id: 'aircraft', kind: 'model', role: 'modeling', baseRevision: 0, budget, task: { type: 'model', prompt: '生成完整 Joby 类飞行器' } },
    { id: 'acceptance', kind: 'gate', role: 'verifier', dependsOn: ['aircraft'], baseRevision: 0, budget, task: gate },
  ]
}

async function start(orchestrator: ReturnType<typeof createDesignRunOrchestrator>, graphId: string, nodes: DesignTaskNodeInput[], options: FixtureOptions = {}) {
  const budget = { ...defaultBudget, ...options.budget }
  const normalizedNodes = nodes.map(node => ({ ...node, budget }))
  const result = await orchestrator.tools.execute('model', 'design.task_start', {
    graphId, baseRevision: 0, budget, nodes: normalizedNodes,
    ...(options.autoRepair === undefined ? {} : { autoRepair: options.autoRepair }),
  }, context)
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(result.message)
  return result.result as unknown as DesignTaskSnapshot
}

afterEach(async () => {
  while (cleanups.length) cleanups.pop()!.dispose()
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

describe('长程有界自动修复 · AAA', () => {
  it('AAA: 验收失败自动修复，无需人工 revise，且同一断言原样重跑', async () => {
    // Arrange
    const harness = await fixture({
      autoRepair: { preserve: ['六个五叶旋翼与四个电池包必须保持'] },
      validate: call => call === 1
        ? { ok: true, result: { ok: false, issues: [{ severity: 'error', message: 'rotor count must be 6' }] } }
        : { ok: true, result: { ok: true, issues: [] } },
    })
    // Act
    const snapshot = await start(harness.orchestrator, 'graph_auto_gate', modelAndGate(), { autoRepair: { preserve: ['六个五叶旋翼与四个电池包必须保持'] } })
    // Assert
    expect(snapshot.status).toBe('completed')
    expect(harness.runTurn).toHaveBeenCalledTimes(2)
    expect(harness.commitPreview).toHaveBeenCalledTimes(2)
    expect(harness.runTurn.mock.calls[1]?.[0].text).toContain('rotor count must be 6')
    expect(harness.runTurn.mock.calls[1]?.[0].text).toContain('"revision":1')
    expect(harness.runTurn.mock.calls[1]?.[0].text).toContain('六个五叶旋翼与四个电池包必须保持')
    expect(harness.runTurn.mock.calls[1]?.[0].enabledTools).toContain('design.get_state')
    const oldGate = snapshot.graph.nodes.find(node => node.id === 'acceptance')
    const newGate = snapshot.graph.nodes.find(node => node.id === 'acceptance__attempt2')
    expect(oldGate?.status).toBe('stale')
    expect(newGate?.status).toBe('completed')
    expect(newGate?.task).toEqual(oldGate?.task)
    expect(snapshot.graph.nodes.find(node => node.id === 'aircraft__attempt2')?.status).toBe('completed')
  })

  it('AAA: 候选生成失败会把真实错误交给同节点新 attempt', async () => {
    // Arrange
    const harness = await fixture({
      run: (_input, call, revision) => call === 1
        ? { ok: false, status: 'invalid_plan', aiRunId: 'bad_candidate', repairAttemptsUsed: 2, degraded: { code: 'AI_E_PLAN_INVALID', message: 'rotor bladeCount is invalid' } }
        : { ok: true, status: 'ok', aiRunId: 'fixed_candidate', repairAttemptsUsed: 0, previewId: 'pv_fixed', baseRevision: revision },
    })
    // Act
    const snapshot = await start(harness.orchestrator, 'graph_auto_candidate', modelAndGate())
    // Assert
    expect(snapshot.status).toBe('completed')
    expect(harness.runTurn).toHaveBeenCalledTimes(2)
    expect(harness.runTurn.mock.calls[1]?.[0].text).toContain('rotor bladeCount is invalid')
    expect(harness.commits).toHaveLength(1)
    expect(snapshot.graph.nodes.find(node => node.id === 'aircraft')?.status).toBe('stale')
  })

  it('AAA: 测量发现非实体后自动修复，第二次真实测量通过才完成', async () => {
    // Arrange
    const gate: DesignTaskInvocation = { type: 'gate', toolName: 'geometry.measure', args: { scope: 'all', metrics: ['topology', 'volume'] }, requireSolid: true }
    const harness = await fixture({
      measure: call => ({ ok: true, result: {
        revision: 1,
        measurements: [{
          id: 'rotor_1', status: 'ok', issues: [],
          watertight: call > 1, nonManifoldEdgeCount: 0, inconsistentWindingCount: 0, degenerateTriangleCount: 0,
          volumeMm3: call > 1 ? 1250 : null, volumeQuality: call > 1 ? 'sum-of-bodies' : 'unavailable',
        }],
      } }),
    })
    // Act
    const snapshot = await start(harness.orchestrator, 'graph_auto_measure', modelAndGate(gate))
    // Assert
    expect(snapshot.status).toBe('completed')
    expect(harness.runTurn).toHaveBeenCalledTimes(2)
    expect(harness.runTurn.mock.calls[1]?.[0].text).toContain('不是有效的闭合实体')
    expect(snapshot.graph.nodes.find(node => node.id === 'acceptance__attempt2')?.status).toBe('completed')
  })

  it('AAA: 总模型预算先于第三次修复停止，有效提交与失败证据保留', async () => {
    // Arrange
    const options: FixtureOptions = {
      budget: { maxModelCalls: 2 },
      autoRepair: { maxAttemptsPerNode: 5, maxRepeatedDiagnostics: 8 },
      validate: call => ({ ok: true, result: { ok: false, issues: [{ severity: 'error', message: `failure-${call}` }] } }),
    }
    const harness = await fixture(options)
    // Act
    const snapshot = await start(harness.orchestrator, 'graph_auto_model_budget', modelAndGate(), options)
    // Assert
    expect(snapshot).toMatchObject({ status: 'failed', stopReason: 'budget_exhausted', completedNodes: 1 })
    expect(snapshot.usage.modelCalls).toBe(2)
    expect(harness.runTurn).toHaveBeenCalledTimes(2)
    expect(harness.commits).toHaveLength(2)
    expect(snapshot.graph.nodes.find(node => node.id === 'acceptance__attempt2')?.error).toContain('failure-2')
  })

  it('AAA: 每节点最大尝试独立生效，不能用不同诊断绕过', async () => {
    // Arrange
    const options: FixtureOptions = {
      autoRepair: { maxAttemptsPerNode: 2, maxRepeatedDiagnostics: 8, maxNoProgress: 8 },
      validate: call => ({ ok: true, result: { ok: false, issues: [{ severity: 'error', message: `different-${call}` }] } }),
    }
    const harness = await fixture(options)
    // Act
    const snapshot = await start(harness.orchestrator, 'graph_auto_attempt_limit', modelAndGate(), options)
    // Assert
    expect(snapshot).toMatchObject({ status: 'failed', stopReason: 'repair_exhausted' })
    expect(harness.runTurn).toHaveBeenCalledTimes(2)
    expect(snapshot.graph.nodes.find(node => node.id === 'aircraft__attempt2')?.status).toBe('completed')
    expect(snapshot.graph.nodes.some(node => node.id === 'aircraft__attempt3')).toBe(false)
  })

  it('AAA: 相同诊断与连续无 revision 进展均有界停止', async () => {
    // Arrange: 相同诊断
    const repeated = await fixture({
      autoRepair: { maxAttemptsPerNode: 6, maxRepeatedDiagnostics: 2 },
      validate: () => ({ ok: true, result: { ok: false, issues: [{ severity: 'error', message: 'same-diagnostic' }] } }),
    })
    const repeatedResult = await start(repeated.orchestrator, 'graph_auto_same_error', modelAndGate(), { autoRepair: { maxAttemptsPerNode: 6, maxRepeatedDiagnostics: 2 } })
    expect(repeatedResult.stopReason).toBe('no_progress')
    expect(repeated.runTurn).toHaveBeenCalledTimes(2)

    // Act: 每次诊断不同，但修复只有文字、没有候选或 revision 进展
    const stalled = await fixture({
      autoRepair: { maxAttemptsPerNode: 6, maxRepeatedDiagnostics: 8, maxNoProgress: 2 },
      validate: call => ({ ok: true, result: { ok: false, issues: [{ severity: 'error', message: `changing-${call}` }] } }),
      run: (_input, call, revision) => call === 1
        ? { ok: true, status: 'ok', aiRunId: 'initial', repairAttemptsUsed: 0, previewId: 'pv_initial', baseRevision: revision }
        : { ok: true, status: 'capability_text_only', aiRunId: `text_${call}`, repairAttemptsUsed: 0, assistantText: '没有生成候选', baseRevision: revision },
    })
    const stalledResult = await start(stalled.orchestrator, 'graph_auto_no_progress', modelAndGate(), { autoRepair: { maxAttemptsPerNode: 6, maxRepeatedDiagnostics: 8, maxNoProgress: 2 } })
    // Assert
    expect(stalledResult.stopReason).toBe('no_progress')
    expect(stalled.runTurn).toHaveBeenCalledTimes(3)
    expect(stalled.commits).toHaveLength(1)
    expect(stalledResult.graph.nodes.find(node => node.id === 'aircraft__attempt3')?.error).toContain('E_TASK_MODEL_NO_ARTIFACT')
    expect(stalledResult.graph.nodes.find(node => node.id === 'acceptance__attempt3')?.error).toBeNull()
  })

  it('AAA: 取消后恢复不重复提交已经完成的模型事务', async () => {
    // Arrange
    let rejectGate: ((error: Error) => void) | undefined
    const harness = await fixture({
      validate: () => new Promise<ToolExecution>((_resolve, reject) => { rejectGate = reject }),
    })
    const originalExecute = harness.tools.execute
    harness.tools.execute = (caller, name, args, toolContext) => {
      if (name === 'design.validate') {
        return new Promise<ToolExecution>((_resolve, reject) => {
          rejectGate = reject
          const signal = toolContext?.signal as unknown as AbortSignal | undefined
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('AI_E_CANCELLED'), { code: 'AI_E_CANCELLED' })), { once: true })
        })
      }
      return originalExecute(caller, name, args, toolContext)
    }
    // Act
    const pending = start(harness.orchestrator, 'graph_auto_cancel', modelAndGate())
    await vi.waitFor(() => { expect(rejectGate).toBeTypeOf('function') }, { timeout: 5000 })
    await harness.orchestrator.cancel('graph_auto_cancel', 'session_auto_repair')
    const cancelled = await pending
    const resumed = await harness.orchestrator.tools.execute('model', 'design.task_resume', { graphId: 'graph_auto_cancel' }, context)
    // Assert
    expect(cancelled.status).toBe('cancelled')
    expect(resumed.ok).toBe(true)
    expect(harness.commitPreview).toHaveBeenCalledTimes(1)
    expect(harness.runTurn).toHaveBeenCalledTimes(1)
    expect(harness.commits[0]?.previewId).toBe('pv_1')
  })

  it('AAA: 修复预览遇到并发非目标修改时拒绝过期提交，不重写 revision', async () => {
    // Arrange: 在第二个预览提交前模拟真实用户事务，使 baseRevision 过期。
    const withRace = await fixture({
      validate: call => call === 1
        ? { ok: true, result: { ok: false, issues: [{ severity: 'error', message: 'repair-needed' }] } }
        : { ok: true, result: { ok: true, issues: [] } },
      beforeCommit: (_args, revision) => { if (revision === 1) withRace.externalEdit() },
    })
    // Act
    const snapshot = await start(withRace.orchestrator, 'graph_auto_non_target', modelAndGate())
    // Assert
    expect(snapshot).toMatchObject({ status: 'failed', stopReason: 'failed' })
    expect(withRace.nonTarget.payload).toBe('concurrent-edit-kept')
    expect(withRace.revision).toBe(2)
    expect(withRace.commits).toHaveLength(1)
    expect(withRace.runTurn).toHaveBeenCalledTimes(2)
    expect(snapshot.graph.nodes.find(node => node.id === 'aircraft__attempt2')?.error).toContain('E_REVISION_CONFLICT')
  })
})
