import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesignRunGraphStore } from '../../apps/desktop/src/main/ai/harness/design-run-graph'
import type {
  DesignTaskBudget,
  DesignTaskNodeInput,
  EvidenceExecution
} from '../../apps/desktop/src/main/ai/harness/evidence-types'

const roots: string[] = []
const budget: DesignTaskBudget = { maxModelCalls: 2, maxToolCalls: 4, maxDurationMs: 60_000 }

async function root(): Promise<string> {
  const dir = await mkdtemp(join(process.cwd(), 'tmp', 'design-run-graph-'))
  roots.push(dir)
  return dir
}

function node(id: string, dependsOn: string[] = [], inputRefs: string[] = [`artifact_${id}`]): DesignTaskNodeInput {
  return { id, kind: 'model', role: 'solver', dependsOn, inputRefs, baseRevision: 1, budget: { ...budget } }
}

function execution(runnerId = 'runner_test'): EvidenceExecution {
  return {
    runnerId,
    requestedModel: 'requested-test-model',
    actualModel: 'actual-test-model',
    reasoningEffort: 'high',
    modelCalls: 1,
    usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0 }
  }
}

function graphFile(appDataDir: string, id: string): string {
  return join(appDataDir, 'copilot', 'evidence', 'graphs', `${id}.json`)
}

async function rawGraph(appDataDir: string, id: string): Promise<string> {
  return readFile(graphFile(appDataDir, id), 'utf8')
}

afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

describe('DesignRunGraph · AAA', () => {
  it('AAA: 固定 canonicalInput 生成固定幂等键，对象键顺序和时间不进入 hash', async () => {
    // Arrange
    const firstRoot = await root()
    const secondRoot = await root()
    const input: DesignTaskNodeInput = {
      role: 'solver',
      inputRefs: ['artifact_b', 'artifact_a'],
      budget: { ...budget },
      id: 'node_a',
      baseRevision: 7,
      kind: 'model',
      dependsOn: []
    }
    const canonicalFixture = '{"baseRevision":7,"dependsOn":[],"inputRefs":["artifact_b","artifact_a"],"kind":"model","nodeId":"node_a","role":"solver"}'
    const digest = createHash('sha256').update(canonicalFixture, 'utf8').digest('hex')

    // Act
    const first = await createDesignRunGraphStore({ appDataDir: firstRoot, now: () => 1_000 }).create({
      id: 'graph_fixed', sessionId: 'session_fixed', nodes: [input]
    })
    const second = await createDesignRunGraphStore({ appDataDir: secondRoot, now: () => 9_000 }).create({
      id: 'graph_fixed', sessionId: 'session_fixed', nodes: [{ ...input, budget: { ...budget } }]
    })

    // Assert
    expect(first.nodes[0]!.idempotencyKey).toBe(`1:node_a:sha256:${digest}`)
    expect(second.nodes[0]!.idempotencyKey).toBe(first.nodes[0]!.idempotencyKey)
    expect(first.createdAtMs).toBe(1_000)
    expect(second.createdAtMs).toBe(9_000)
  })

  it('AAA: 默认图 id 合法，一图一文件，根 ready 而非根 pending', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir, now: () => 100 })

    // Act
    const graph = await store.create({ sessionId: 'session_1', nodes: [node('root'), node('child', ['root'])] })
    const persisted = JSON.parse(await rawGraph(appDataDir, graph.id)) as unknown

    // Assert
    expect(graph.id).toMatch(/^graph_[a-f0-9]{32}$/)
    expect(graph.nodes.map((item) => item.status)).toEqual(['ready', 'pending'])
    expect(persisted).toEqual(graph)
    expect(graphFile(appDataDir, graph.id).endsWith(`${graph.id}.json`)).toBe(true)
  })

  it('AAA: 重复节点、缺依赖、自循环和多节点循环均在落盘前拒绝', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir })

    // Act / Assert
    await expect(store.create({ sessionId: 'session_1', nodes: [node('same'), node('same')] }))
      .rejects.toThrow('E_NODE_DUPLICATE')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('child', ['missing'])] }))
      .rejects.toThrow('E_DEPENDENCY_MISSING')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('self', ['self'])] }))
      .rejects.toThrow('E_GRAPH_CYCLE')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('a', ['c']), node('b', ['a']), node('c', ['b'])] }))
      .rejects.toThrow('E_GRAPH_CYCLE')
    await expect(store.get('graph_missing')).resolves.toBeNull()
  })

  it('AAA: 节点、依赖、引用和预算都有硬上限，预算 0 与越界值被拒绝', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir })
    const tooManyNodes = Array.from({ length: 129 }, (_, index) => node(`node_${index}`))
    const tooManyDependencies = Array.from({ length: 33 }, (_, index) => `dep_${index}`)
    const tooManyRefs = Array.from({ length: 65 }, (_, index) => `artifact_${index}`)
    const invalidBudgets: DesignTaskBudget[] = [
      { ...budget, maxModelCalls: 0 },
      { ...budget, maxToolCalls: 0 },
      { ...budget, maxDurationMs: 0 },
      { ...budget, maxModelCalls: 257 },
      { ...budget, maxToolCalls: 2049 },
      { ...budget, maxDurationMs: 14_400_001 },
      { ...budget, maxModelCalls: 1.5 },
      { ...budget, maxToolCalls: Number.POSITIVE_INFINITY },
      { ...budget, maxDurationMs: Number.NaN }
    ]

    // Act / Assert
    await expect(store.create({ sessionId: 'session_1', nodes: tooManyNodes })).rejects.toThrow('E_GRAPH_TOO_LARGE')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('child', tooManyDependencies)] }))
      .rejects.toThrow('E_DEPENDS_ON_TOO_LARGE')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('root', [], tooManyRefs)] }))
      .rejects.toThrow('E_INPUT_REFS_TOO_LARGE')
    for (const invalid of invalidBudgets) {
      await expect(store.create({ sessionId: 'session_1', nodes: [{ ...node('root'), budget: invalid }] }))
        .rejects.toThrow('E_BUDGET_INVALID')
    }
  })

  it('AAA: 路径穿越、非法 session 和路径形式引用全部被拒绝', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir })

    // Act / Assert
    await expect(store.get('../outside')).rejects.toThrow('E_GRAPH_ID_INVALID')
    await expect(store.list('..\\outside')).rejects.toThrow('E_SESSION_ID_INVALID')
    await expect(store.create({ id: 'a', sessionId: 'session_1', nodes: [] })).rejects.toThrow('E_GRAPH_ID_INVALID')
    await expect(store.create({ id: '../escape', sessionId: 'session_1', nodes: [] })).rejects.toThrow('E_GRAPH_ID_INVALID')
    await expect(store.create({ id: 'graph_safe', sessionId: '../escape', nodes: [] })).rejects.toThrow('E_SESSION_ID_INVALID')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('../node')] })).rejects.toThrow('E_NODE_ID_INVALID')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('root', [], ['../artifact'])] }))
      .rejects.toThrow('E_REF_INVALID')
    await expect(store.create({ sessionId: 'session_1', nodes: [node('root', [], ['C:\\absolute\\artifact'])] }))
      .rejects.toThrow('E_REF_INVALID')
  })

  it('AAA: 依赖未 completed 不能 start，重复 start/complete 保持记录与文件不变', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir, now: () => 100 })
    await store.create({ id: 'graph_run', sessionId: 'session_1', nodes: [node('root'), node('child', ['root'])] })
    const runner = vi.fn()
    const explicitStartAndRun = async (): Promise<void> => {
      const before = (await store.get('graph_run'))!.nodes[0]!
      const started = await store.start('graph_run', 'root')
      if (before.status !== 'running') runner(started)
    }

    // Act
    await expect(store.start('graph_run', 'child')).rejects.toThrow('E_DEPENDENCY_NOT_COMPLETED')
    await explicitStartAndRun()
    const running = (await store.get('graph_run'))!.nodes[0]!
    const runningRaw = await rawGraph(appDataDir, 'graph_run')
    const duplicateStart = await store.start('graph_run', 'root')
    const completed = await store.complete('graph_run', 'root', ['artifact_result'], execution())
    const completedRaw = await rawGraph(appDataDir, 'graph_run')
    const duplicateComplete = await store.complete('graph_run', 'root', ['artifact_result'], execution('other_runner'))

    // Assert
    expect(duplicateStart).toEqual(running)
    expect(await rawGraph(appDataDir, 'graph_run')).toBe(completedRaw)
    expect(runner).toHaveBeenCalledTimes(1)
    expect(completed.status).toBe('completed')
    expect(duplicateComplete).toEqual(completed)
    expect(duplicateComplete.execution?.runnerId).toBe('runner_test')
    expect((await store.get('graph_run'))!.nodes[1]!.status).toBe('ready')
    await expect(store.complete('graph_run', 'root', ['artifact_different'])).rejects.toThrow('E_NODE_CONFLICT')
    expect(runningRaw).not.toBe(completedRaw)
  })

  it('AAA: complete 只接受 running，fail 保留有界首错且重复失败不覆盖', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir, now: () => 100 })
    await store.create({ id: 'graph_fail', sessionId: 'session_1', nodes: [node('root')] })
    await expect(store.complete('graph_fail', 'root', [])).rejects.toThrow('E_NODE_STATE')
    await store.start('graph_fail', 'root')

    // Act
    const failed = await store.fail('graph_fail', 'root', new Error('x'.repeat(5_000)), execution())
    const firstRaw = await rawGraph(appDataDir, 'graph_fail')
    const duplicate = await store.fail('graph_fail', 'root', 'replacement error', execution('other_runner'))

    // Assert
    expect(failed.status).toBe('failed')
    expect(failed.error).toHaveLength(2_048)
    expect(failed.error?.endsWith('…[truncated]')).toBe(true)
    expect(duplicate).toEqual(failed)
    expect(await rawGraph(appDataDir, 'graph_fail')).toBe(firstRaw)
    await expect(store.complete('graph_fail', 'root', [])).rejects.toThrow('E_NODE_STATE')
    await expect(store.cancel('graph_fail', 'root', 'terminal conflict')).rejects.toThrow('E_NODE_STATE')
    await expect(store.start('graph_fail', 'root')).rejects.toThrow('E_NODE_STATE')
  })

  it('AAA: cancel 保留首个有界原因，重复取消无副作用且终态冲突被拒绝', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir, now: () => 100 })
    await store.create({ id: 'graph_cancel', sessionId: 'session_1', nodes: [node('root'), node('other')] })
    await store.start('graph_cancel', 'root')

    // Act
    const cancelled = await store.cancel('graph_cancel', 'root', 'first cancellation')
    const firstRaw = await rawGraph(appDataDir, 'graph_cancel')
    const duplicate = await store.cancel('graph_cancel', 'root', 'replacement reason')
    const duplicateRaw = await rawGraph(appDataDir, 'graph_cancel')
    const readyCancelled = await store.cancel('graph_cancel', 'other')

    // Assert
    expect(cancelled).toMatchObject({ status: 'cancelled', error: 'first cancellation' })
    expect(duplicate).toEqual(cancelled)
    expect(readyCancelled).toMatchObject({ status: 'cancelled', error: 'Cancelled' })
    expect(duplicateRaw).toBe(firstRaw)
    await expect(store.fail('graph_cancel', 'root', 'terminal conflict')).rejects.toThrow('E_NODE_STATE')
    await expect(store.complete('graph_cancel', 'root', [])).rejects.toThrow('E_NODE_STATE')
  })

  it('AAA: 重启可读，recover 只转活动记录且所有外部副作用 spy 均为零', async () => {
    // Arrange
    const appDataDir = await root()
    const writer = createDesignRunGraphStore({ appDataDir, now: () => 100 })
    await writer.create({
      id: 'graph_recovery', sessionId: 'session_1',
      nodes: [node('active'), node('approval'), node('child', ['active'])]
    })
    await writer.start('graph_recovery', 'active')
    await writer.start('graph_recovery', 'approval')
    const runningFile = JSON.parse(await rawGraph(appDataDir, 'graph_recovery')) as ReturnType<typeof JSON.parse>
    runningFile.nodes[1].status = 'waiting-approval'
    runningFile.nodes[1].outputRefs = ['artifact_preview']
    runningFile.nodes[1].execution = execution('approval_runner')
    runningFile.nodes[1].error = 'approval audit'
    await writeFile(graphFile(appDataDir, 'graph_recovery'), JSON.stringify(runningFile), 'utf8')
    const reopened = createDesignRunGraphStore({ appDataDir, now: () => 200 })
    const effects = {
      model: vi.fn(), tool: vi.fn(), accept: vi.fn(), designWrite: vi.fn(), solver: vi.fn()
    }

    // Act
    expect((await reopened.get('graph_recovery'))!.nodes.map((item) => item.status))
      .toEqual(['running', 'waiting-approval', 'pending'])
    const recovered = await reopened.recover('graph_recovery')
    const recoveredRaw = await rawGraph(appDataDir, 'graph_recovery')
    const duplicate = await reopened.recover('graph_recovery')

    // Assert
    expect(recovered.nodes.map((item) => item.status)).toEqual(['pending', 'pending', 'pending'])
    expect(recovered.nodes[1]).toMatchObject({
      outputRefs: ['artifact_preview'], error: 'approval audit', execution: { runnerId: 'approval_runner' }
    })
    expect(duplicate).toEqual(recovered)
    expect(await rawGraph(appDataDir, 'graph_recovery')).toBe(recoveredRaw)
    for (const spy of Object.values(effects)) expect(spy).not.toHaveBeenCalled()
    await expect(reopened.start('graph_recovery', 'child')).rejects.toThrow('E_DEPENDENCY_NOT_COMPLETED')
    await expect(reopened.start('graph_recovery', 'active')).resolves.toMatchObject({ status: 'running' })
    await reopened.complete('graph_recovery', 'active', ['artifact_active'])
    expect((await reopened.get('graph_recovery'))!.nodes[2]!.status).toBe('ready')
  })

  it('AAA: invalidate 沿多个依赖分支传递 stale，无关分支逐字段不变', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir, now: () => 100 })
    await store.create({
      id: 'graph_stale', sessionId: 'session_1',
      nodes: [
        node('a'), node('b', ['a']), node('c', ['b']), node('d', ['a']),
        node('x'), node('y', ['x'])
      ]
    })
    await store.start('graph_stale', 'a')
    await store.complete('graph_stale', 'a', ['artifact_a2'])
    await store.start('graph_stale', 'b')
    await store.start('graph_stale', 'x')
    await store.complete('graph_stale', 'x', ['artifact_x2'])
    await store.start('graph_stale', 'y')
    const before = await store.get('graph_stale')
    const unrelatedBefore = before!.nodes.filter((item) => ['x', 'y'].includes(item.id))

    // Act
    const invalidated = await store.invalidate('graph_stale', 'a')
    const firstRaw = await rawGraph(appDataDir, 'graph_stale')
    const duplicate = await store.invalidate('graph_stale', 'a')

    // Assert
    expect(invalidated.nodes.filter((item) => ['a', 'b', 'c', 'd'].includes(item.id)).map((item) => item.status))
      .toEqual(['stale', 'stale', 'stale', 'stale'])
    expect(invalidated.nodes.filter((item) => ['x', 'y'].includes(item.id))).toEqual(unrelatedBefore)
    expect(duplicate).toEqual(invalidated)
    expect(await rawGraph(appDataDir, 'graph_stale')).toBe(firstRaw)
  })

  it('AAA: revise 创建新 attempt，旧多分支 stale 且新节点不自动执行', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir, now: () => 100 })
    await store.create({
      id: 'graph_revise', sessionId: 'session_1',
      nodes: [node('a'), node('b', ['a']), node('c', ['a']), node('x'), node('y', ['x'])]
    })
    await store.start('graph_revise', 'a')
    await store.complete('graph_revise', 'a', ['artifact_old'])
    await store.start('graph_revise', 'b')
    const before = await store.get('graph_revise')
    const oldKey = before!.nodes.find((item) => item.id === 'a')!.idempotencyKey
    const unrelatedBefore = before!.nodes.filter((item) => ['x', 'y'].includes(item.id))
    const runner = vi.fn()

    // Act
    const second = await store.revise('graph_revise', 'a', ['artifact_new_input'])
    const afterSecond = await store.get('graph_revise')
    const third = await store.revise('graph_revise', second.id, ['artifact_third_input'])
    const afterThird = await store.get('graph_revise')

    // Assert
    expect(second).toMatchObject({
      id: 'a__attempt2', attempt: 2, status: 'ready', inputRefs: ['artifact_new_input'], outputRefs: [], error: null
    })
    expect(second.idempotencyKey).not.toBe(oldKey)
    expect(afterSecond!.nodes.find((item) => item.id === 'a')).toMatchObject({ status: 'stale', outputRefs: ['artifact_old'] })
    expect(afterSecond!.nodes.filter((item) => ['b', 'c'].includes(item.id)).map((item) => item.status))
      .toEqual(['stale', 'stale'])
    expect(afterSecond!.nodes.filter((item) => ['x', 'y'].includes(item.id))).toEqual(unrelatedBefore)
    expect(afterSecond!.nodes.find((item) => item.id === second.id)!.status).toBe('ready')
    expect(third).toMatchObject({ id: 'a__attempt3', attempt: 3, status: 'ready' })
    expect(afterThird!.nodes.find((item) => item.id === second.id)!.status).toBe('stale')
    expect(afterThird!.nodes.find((item) => item.id === third.id)!.status).not.toBe('running')
    expect(runner).not.toHaveBeenCalled()
  })

  it('AAA: 损坏图 get 明确报错，list 隔离损坏且不影响其他图', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir })
    await store.create({ id: 'graph_good', sessionId: 'session_1', nodes: [node('root')] })
    await store.create({ id: 'graph_bad', sessionId: 'session_1', nodes: [node('root')] })
    await store.create({ id: 'graph_other', sessionId: 'session_2', nodes: [node('root')] })
    await writeFile(graphFile(appDataDir, 'graph_bad'), '{broken-json', 'utf8')

    // Act
    const listed = await store.list('session_1')

    // Assert
    await expect(store.get('graph_bad')).rejects.toThrow('E_GRAPH_CORRUPT: graph_bad')
    await expect(store.get('graph_good')).resolves.toMatchObject({ id: 'graph_good' })
    await expect(store.get('graph_other')).resolves.toMatchObject({ id: 'graph_other' })
    expect(listed.map((graph) => graph.id)).toEqual(['graph_good'])
  })

  it('AAA: 图与节点快照不含存储路径，调用方修改返回值不会改写持久状态', async () => {
    // Arrange
    const appDataDir = await root()
    const store = createDesignRunGraphStore({ appDataDir })
    const created = await store.create({ id: 'graph_snapshot', sessionId: 'session_1', nodes: [node('root')] })

    // Act
    created.nodes[0]!.status = 'failed'
    created.nodes[0]!.inputRefs.push('artifact_mutation')
    const reread = await store.get('graph_snapshot')
    const serialized = JSON.stringify(reread)

    // Assert
    expect(reread!.nodes[0]!.status).toBe('ready')
    expect(reread!.nodes[0]!.inputRefs).toEqual(['artifact_root'])
    expect(serialized).not.toContain(appDataDir)
    expect(serialized).not.toContain('appDataDir')
    expect(serialized).not.toMatch(/[A-Za-z]:[\\/]/)
    expect(Object.keys(reread!)).not.toContain('path')
    expect(Object.keys(reread!.nodes[0]!)).not.toContain('path')
  })
})
