import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiTurnResult, HarnessToolContext, ToolExecution, ToolRegistry, RunTurnInput } from '@fastlda/ai'
import { createDesignRunOrchestrator, type DesignTaskSnapshot } from '../../apps/desktop/src/main/ai/harness/design-run-orchestrator'
import { createDesignRunGraphStore } from '../../apps/desktop/src/main/ai/harness/design-run-graph'
import { createArtifactStore } from '../../apps/desktop/src/main/ai/harness/artifact-store'
import type { DesignTaskBudget, DesignTaskInvocation, DesignTaskNodeInput } from '../../apps/desktop/src/main/ai/harness/evidence-types'

const roots: string[] = []
const cleanups: { dispose(): void }[] = []
const budget: DesignTaskBudget = { maxModelCalls: 4, maxToolCalls: 16, maxDurationMs: 60_000 }

function context(mode: 'plan' | 'approval' | 'auto' | 'develop' = 'auto'): HarnessToolContext {
  return { aiRunId: 'run_test', sessionId: 'session_1', mode }
}

function node(id: string, task: DesignTaskInvocation, dependsOn: string[] = []): DesignTaskNodeInput {
  return { id, kind: task.type, role: task.type === 'gate' ? 'verifier' : 'modeling', dependsOn, baseRevision: 0, budget: { ...budget }, task }
}

function start(nodes: DesignTaskNodeInput[], graphId: string, overrides: Partial<DesignTaskBudget> = {}) {
  return { graphId, baseRevision: 0, budget: { ...budget, ...overrides }, nodes }
}

async function fixture() {
  const appDataDir = await mkdtemp(join(process.cwd(), 'tmp', 'long-run-'))
  roots.push(appDataDir)
  const calls: string[] = []
  const executions: ToolExecution[] = []
  const tools: ToolRegistry = {
    definitions: () => [], schemas: () => [], permissionOf: () => 'R0',
    execute: async (_caller, name, _args, _context) => {
      calls.push(name)
      if (name === 'web.search') return { ok: true, result: { results: [{ title: '公开资料', url: 'https://example.com/public-reference', snippet: '正文', kind: 'web' }], images: [{ title: '公开参考图', imageUrl: 'https://example.com/reference.png', sourcePage: 'https://example.com/public-reference' }], notices: [], imageAttachments: [{ dataBase64: 'PUBLIC_IMAGE_BYTES_NOT_LOGGED' }] } }
      if (name === 'design.fuse_fillet' && _args.radius === 100) return { ok: false, code: 'E_FAIRING_RADIUS', message: 'radius rejected' }
      if (name === 'design.fuse_fillet') return { ok: true, result: { preview: { previewId: 'pv_fuse', baseRevision: 0 }, valid: true } }
      const result: ToolExecution = { ok: true, result: { ok: true, issues: [], revision: 1 } }
      executions.push(result)
      return result
    },
  }
  let revision = 0
  const commitPreview = vi.fn(async (args: Record<string, unknown>) => ({ applied: true, previewId: args.previewId ?? 'pv_candidate', revision: ++revision }))
  const runTurn = vi.fn(async (input: RunTurnInput): Promise<AiTurnResult> => {
    await input.modelCallBudget?.consume()
    if (input.text.includes('自动融合')) {
      await orchestrator.track('model', 'design.fuse_fillet', { radius: 4 }, {
        aiRunId: 'nested_tool', sessionId: input.sessionId!, mode: 'auto', taskGraphId: input.taskGraphId, taskPhase: 'model',
      }, tools.execute)
      return { ok: true, status: 'capability_text_only', aiRunId: 'model_fairing', assistantText: '融合已调用', repairAttemptsUsed: 0, previewId: 'pv_fuse', baseRevision: 0 }
    }
    if (input.text.includes('包装生成树')) return {
      ok: true, status: 'capability_text_only', aiRunId: 'model_wrapped', repairAttemptsUsed: 0,
      assistantText: JSON.stringify({ schema: 'fastlda.ai-plan/v1', revision: 0, intent: '真实外层计划', commands: [{ type: 'doc.import_candidate', payload: { schema: 'fastlda.design-tree-gen/v1', roots: [], globals: {}, relations: [], links: [] } }] }),
    }
    if (input.text.includes('再次请求模型')) await input.modelCallBudget?.consume()
    return { ok: true, status: 'ok', aiRunId: `model_${runTurn.mock.calls.length}`, repairAttemptsUsed: 0, previewId: 'pv_model', baseRevision: 0 }
  })
  const orchestrator = createDesignRunOrchestrator({ appDataDir, tools, runTurn, commitPreview, emit: () => undefined })
  cleanups.push(orchestrator)
  return { appDataDir, calls, executions, tools, commitPreview, runTurn, orchestrator }
}

afterEach(async () => {
  while (cleanups.length) cleanups.pop()!.dispose()
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

describe('长程 DAG 执行器 · AAA', () => {
  it('AAA: 模型提交后自动推进验收，预算与真实回执一起持久化', async () => {
    // Arrange
    const { orchestrator, calls, commitPreview, runTurn } = await fixture()
    const nodes = [
      node('model', { type: 'model', prompt: '生成一个部件' }),
      node('gate', { type: 'gate', toolName: 'design.validate', args: {}, expect: [{ path: 'ok', operator: 'eq', value: true }] }, ['model']),
    ]
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start(nodes, 'graph_auto'), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const snapshot = result.result as unknown as { status: string; completedNodes: number; usage: { modelCalls: number; toolCalls: number } }
    expect(snapshot.status).toBe('completed')
    expect(snapshot.completedNodes).toBe(2)
    expect(snapshot.usage).toMatchObject({ modelCalls: 1, toolCalls: 2 })
    expect(runTurn).toHaveBeenCalledTimes(1)
    expect(commitPreview).toHaveBeenCalledWith({ previewId: 'pv_model', baseRevision: 0 }, expect.objectContaining({ taskGraphId: 'graph_auto' }))
    expect(calls).toEqual(['design.validate'])
    expect(runTurn.mock.calls[0]?.[0].enabledTools).not.toContain('design.task_start')
  })

  it('AAA: 模型内融合即使只返回文字也提交一次，后续验收继续', async () => {
    // Arrange
    const { orchestrator, calls, commitPreview } = await fixture()
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('model', { type: 'model', prompt: '自动融合' }),
      node('gate', { type: 'gate', toolName: 'design.validate', args: {} }, ['model']),
    ], 'graph_model_fairing'), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.status).toBe('completed')
    expect(result.result.usage).toMatchObject({ modelCalls: 1, toolCalls: 3 })
    expect(calls).toEqual(['design.fuse_fillet', 'design.validate'])
    expect(commitPreview).toHaveBeenCalledTimes(1)
  })

  it('AAA: 失败不执行下游，新尝试只重跑受影响分支', async () => {
    // Arrange
    const { orchestrator, calls, commitPreview } = await fixture()
    const nodes = [
      node('read', { type: 'tool', toolName: 'checks.run', args: {} }),
      node('fuse', { type: 'tool', toolName: 'design.fuse_fillet', args: { radius: 100 } }, ['read']),
      node('gate', { type: 'gate', toolName: 'design.validate', args: {} }, ['fuse']),
    ]
    // Act
    const failed = await orchestrator.tools.execute('model', 'design.task_start', start(nodes, 'graph_repair'), context())
    expect(failed.ok).toBe(true)
    if (!failed.ok) return
    expect(failed.result.status).toBe('failed')
    expect(calls).toEqual(['checks.run', 'design.fuse_fillet'])
    const repaired = await orchestrator.tools.execute('model', 'design.task_revise', {
      graphId: 'graph_repair', nodeId: 'fuse', task: { type: 'tool', toolName: 'design.fuse_fillet', args: { radius: 3 } },
    }, context())
    // Assert
    expect(repaired.ok).toBe(true)
    if (!repaired.ok) return
    expect(repaired.result.status).toBe('completed')
    expect(calls).toEqual(['checks.run', 'design.fuse_fillet', 'design.fuse_fillet', 'design.validate'])
    expect(commitPreview).toHaveBeenCalledTimes(1)
    const graph = repaired.result.graph as { nodes: { id: string; status: string; attempt: number }[] }
    expect(graph.nodes.find(item => item.id === 'fuse')).toMatchObject({ status: 'stale', attempt: 1 })
    expect(graph.nodes.find(item => item.id === 'fuse__attempt2')).toMatchObject({ status: 'completed', attempt: 2 })
  })

  it('AAA: 恢复已完成节点不重复执行，未完成的依赖继续推进', async () => {
    // Arrange
    const { appDataDir, orchestrator, calls } = await fixture()
    const store = createDesignRunGraphStore({ appDataDir })
    const nodes = [
      node('done', { type: 'tool', toolName: 'checks.run', args: {} }),
      node('remaining', { type: 'tool', toolName: 'checks.run', args: {} }, ['done']),
    ]
    await store.create({ id: 'graph_resume', sessionId: 'session_1', budget, nodes })
    await createArtifactStore({ appDataDir }).put({
      id: 'artifact_done', kind: 'geometry-report', content: { result: { ok: true } }, sourceRevision: 0,
      producer: { agentId: 'test', tool: 'checks.run', toolVersion: 'test' }, evidence: 'measured',
    })
    await store.start('graph_resume', 'done')
    await store.complete('graph_resume', 'done', ['artifact_done'])
    // Act
    const resumed = await orchestrator.tools.execute('model', 'design.task_resume', { graphId: 'graph_resume' }, context())
    // Assert
    expect(resumed.ok).toBe(true)
    if (!resumed.ok) return
    expect(resumed.result.status).toBe('completed')
    expect(calls).toEqual(['checks.run'])
    expect(resumed.result.completedNodes).toBe(2)
  })

  it('AAA: 模型预算在请求前停止，不能用续写绕过上限', async () => {
    // Arrange
    const { orchestrator, commitPreview } = await fixture()
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('model', { type: 'model', prompt: '第一次模型调用后，再次请求模型' }),
    ], 'graph_model_budget', { maxModelCalls: 1 }), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.status).toBe('failed')
    expect(result.result.stopReason).toBe('budget_exhausted')
    expect(result.result.usage).toMatchObject({ modelCalls: 1, toolCalls: 0 })
    expect(commitPreview).not.toHaveBeenCalled()
  })

  it('AAA: 工具预算停止下一节点，已执行节点保持完成', async () => {
    // Arrange
    const { orchestrator, calls } = await fixture()
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('first', { type: 'tool', toolName: 'checks.run', args: {} }),
      node('second', { type: 'tool', toolName: 'checks.run', args: {} }),
    ], 'graph_tool_budget', { maxToolCalls: 1 }), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.status).toBe('failed')
    expect(result.result.stopReason).toBe('budget_exhausted')
    expect(result.result.completedNodes).toBe(1)
    expect(calls).toEqual(['checks.run'])
  })

  it('AAA: 节点完成后发现超时也不能误标为完成', async () => {
    // Arrange
    const appDataDir = await mkdtemp(join(process.cwd(), 'tmp', 'long-run-duration-'))
    roots.push(appDataDir)
    let clock = 0
    const orchestrator = createDesignRunOrchestrator({
      appDataDir, now: () => clock, emit: () => undefined,
      runTurn: async () => { throw new Error('本测试只使用工具节点') },
      tools: {
        definitions: () => [], schemas: () => [], permissionOf: () => 'R0',
        execute: async () => { clock += 10; return { ok: true, result: { ok: true } } },
      },
    })
    cleanups.push(orchestrator)
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('slow', { type: 'tool', toolName: 'checks.run', args: {} }),
    ], 'graph_duration', { maxDurationMs: 1 }), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.status).toBe('failed')
    expect(result.result.stopReason).toBe('budget_exhausted')
    expect(result.result.completedNodes).toBe(0)
  })

  it('AAA: 取消中止当前节点，计划模式、嵌套任务和敏感参数被拒绝', async () => {
    // Arrange
    const { orchestrator } = await fixture()
    const plan = await orchestrator.tools.execute('model', 'design.task_start', start([node('x', { type: 'tool', toolName: 'checks.run', args: {} })], 'graph_plan'), context('plan'))
    expect(plan.ok).toBe(false)
    expect(orchestrator.tools.schemas(context('plan')).some(schema => schema.function.name === 'design.task_start')).toBe(false)
    const nested = await orchestrator.tools.execute('model', 'design.task_start', start([node('x', { type: 'tool', toolName: 'checks.run', args: {} })], 'graph_nested'), { ...context(), taskGraphId: 'graph_other' })
    expect(nested).toMatchObject({ ok: false, code: 'E_TASK_NESTED' })
    const secret = await orchestrator.tools.execute('model', 'design.task_start', start([node('x', { type: 'model', prompt: 'api_key=not-a-real-key' })], 'graph_secret'), context())
    expect(secret).toMatchObject({ ok: false, code: 'E_TASK_SENSITIVE_INPUT' })
    // Act: 独立可控的阻塞模型节点
    const cancelRoot = await mkdtemp(join(process.cwd(), 'tmp', 'long-run-cancel-'))
    roots.push(cancelRoot)
    const blockedModel = vi.fn((input: RunTurnInput) => new Promise<AiTurnResult>((_resolve, reject) => {
      ;(input.signal as AbortSignal).addEventListener('abort', () => reject(Object.assign(new Error('AI_E_CANCELLED'), { code: 'AI_E_CANCELLED' })))
    }))
    const blocked = createDesignRunOrchestrator({
      appDataDir: cancelRoot, tools: {
        definitions: () => [], schemas: () => [], permissionOf: () => 'R0', execute: async () => ({ ok: true, result: {} }),
      },
      runTurn: blockedModel,
      emit: () => undefined,
    })
    cleanups.push(blocked)
    const pending = blocked.tools.execute('model', 'design.task_start', start([
      node('model', { type: 'model', prompt: '等待取消' }),
      node('next', { type: 'tool', toolName: 'checks.run', args: {} }, ['model']),
    ], 'graph_cancel'), context())
    await vi.waitFor(() => { expect(blockedModel).toHaveBeenCalledTimes(1) })
    await blocked.cancel('graph_cancel', 'session_1')
    const cancelled = await pending
    // Assert
    expect(cancelled.ok).toBe(true)
    if (!cancelled.ok) return
    expect(cancelled.result.status).toBe('cancelled')
    expect(cancelled.result.completedNodes).toBe(0)
  })
})


describe('长程大预算与可选研究节点 · AAA', () => {
  it('AAA: 大预算在 Schema、执行器和持久化图中保持一致，越界仍拒绝', async () => {
    // Arrange
    const { orchestrator } = await fixture()
    const expanded = { maxModelCalls: 256, maxToolCalls: 2048, maxDurationMs: 14_400_000 }
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('large', { type: 'tool', toolName: 'checks.run', args: {} }),
    ], 'graph_expanded_budget', expanded), context())
    const schema = orchestrator.tools.schemas(context()).find(item => item.function.name === 'design.task_start')
    const budgetProperties = (schema?.function.parameters as { properties: { budget: { properties: Record<string, { maximum: number }> } } }).properties.budget.properties
    const rejected = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('too_large', { type: 'tool', toolName: 'checks.run', args: {} }),
    ], 'graph_budget_rejected', { maxToolCalls: 2049 }), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.message)
    expect(result.result.budget).toEqual(expanded)
    expect(budgetProperties).toMatchObject({ maxModelCalls: { maximum: 256 }, maxToolCalls: { maximum: 2048 }, maxDurationMs: { maximum: 14_400_000 } })
    expect(rejected).toMatchObject({ ok: false, code: 'E_TASK_BUDGET_INVALID' })
  })

  it('AAA: 研究节点可选执行，来源进入下游提示，图片字节不进入证据或历史', async () => {
    // Arrange
    const { appDataDir, orchestrator, runTurn } = await fixture()
    const nodes = [
      node('research', { type: 'tool', toolName: 'web.search', args: { query: 'public aircraft', kind: 'all', attachImages: true } }),
      node('generate', { type: 'model', prompt: '根据上游真实资料建模' }, ['research']),
    ]
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start(nodes, 'graph_research'), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.message)
    expect(result.result.status).toBe('completed')
    const research = (result.result as unknown as DesignTaskSnapshot).graph.nodes.find(node => node.id === 'research')!
    const artifact = await createArtifactStore({ appDataDir }).get(research.outputRefs[0]!)
    expect(artifact?.ref.evidence).toBe('literature')
    expect(artifact?.ref.kind).toBe('trade-study')
    expect(JSON.stringify(artifact)).not.toContain('PUBLIC_IMAGE_BYTES_NOT_LOGGED')
    expect(runTurn.mock.calls[0]?.[0].text).toContain('https://example.com/public-reference')
    expect(runTurn.mock.calls[0]?.[0].enabledTools).toContain('web.search')
    expect(JSON.stringify(result.result)).not.toContain('PUBLIC_IMAGE_BYTES_NOT_LOGGED')
  })
})


describe('长程模型包裹候选恢复 · AAA', () => {
  it('AAA: 识别真实计划包裹的生成树，仍由提交入口验收而不是静默完成', async () => {
    // Arrange
    const { orchestrator, commitPreview } = await fixture()
    // Act
    const result = await orchestrator.tools.execute('model', 'design.task_start', start([
      node('wrapped', { type: 'model', prompt: '包装生成树' }),
    ], 'graph_wrapped_candidate'), context())
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.message)
    expect(result.result.status).toBe('completed')
    const args = commitPreview.mock.calls[0]?.[0] as { candidateText: string }
    expect(JSON.parse(args.candidateText)).toMatchObject({ schema: 'fastlda.design-tree-gen/v1' })
    expect(args.candidateText).not.toContain('fastlda.ai-plan/v1')
  })
})
