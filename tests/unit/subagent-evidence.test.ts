import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiService, AiTurnResult, RunTurnInput } from '@fastlda/ai'
import { createArtifactStore } from '../../apps/desktop/src/main/ai/harness/artifact-store'
import { createSubagentEvidence } from '../../apps/desktop/src/main/ai/harness/subagent-evidence'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> {
  const value = await mkdtemp(join(process.cwd(), 'tmp', 'subagent-evidence-'))
  roots.push(value)
  return value
}

function turnInput(overrides: Partial<RunTurnInput> = {}): RunTurnInput {
  return {
    text: '完整系统提示、共享留言板和附件内容，不应写入证据',
    sessionId: 'agent-session:agent_1',
    agentId: 'agent_1',
    parentSessionId: 'session_parent',
    evidenceRole: 'modeling',
    evidenceTask: '建立一个四旋翼概念方案',
    mode: 'approval',
    ...overrides,
  }
}

function turnResult(overrides: Partial<AiTurnResult> = {}): AiTurnResult {
  return {
    ok: true,
    status: 'ok',
    aiRunId: 'run_agent_1',
    providerId: 'local-test',
    model: 'step-requested',
    actualModel: 'step-actual-response',
    reasoningEffort: 'high',
    modelCalls: 3,
    usage: { promptTokens: 101, completionTokens: 202, cachedTokens: 77 },
    assistantText: '已给出概念方案，尚未执行真实求解。',
    intent: '创建概念设计',
    baseRevision: 7,
    commands: [],
    repairAttemptsUsed: 0,
    ...overrides,
  }
}

function command(payload: Record<string, unknown>): NonNullable<AiTurnResult['commands']>[number] {
  return { schema: 'fastlda.command/v1', type: 'component.set_param', payload, source: 'ai', baseRevision: 7 }
}

async function evidenceAt(appDataDir: string) {
  return createSubagentEvidence({ appDataDir, toolVersion: 'test-v1', now: () => 1_700_000_000_000 })
}

describe('F01 子任务证据适配 · AAA', () => {
  it('AAA: 成功回合保存 mission/design 链、真实执行身份与有界正文', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const input = turnInput()
    const result = turnResult({
      candidateText: '完整生成树原文不得落证据',
      commands: Array.from({ length: 12 }, (_, index) => command({ index })),
    })
    let calls = 0
    // Act
    const returned = await evidence.runTurn(input, async received => {
      calls += 1
      expect(received).toBe(input)
      return result
    })
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(returned).toBe(result)
    expect(calls).toBe(1)
    expect(snapshot.graphs).toHaveLength(1)
    expect(snapshot.graphs[0]).toMatchObject({ id: 'graph_agent_1', sessionId: 'session_parent' })
    const node = snapshot.graphs[0]!.nodes[0]!
    expect(node).toMatchObject({
      id: 'agent_1', kind: 'model', role: 'modeling', status: 'completed', baseRevision: 0,
      budget: { maxModelCalls: 256, maxToolCalls: 2048, maxDurationMs: 14_400_000 },
      execution: {
        runnerId: 'run_agent_1', requestedModel: 'step-requested', actualModel: 'step-actual-response',
        reasoningEffort: 'high', modelCalls: 3,
        usage: { promptTokens: 101, completionTokens: 202, cachedTokens: 77 },
      },
    })
    expect(node.inputRefs).toHaveLength(1)
    expect(node.outputRefs).toHaveLength(1)
    expect(snapshot.artifacts).toHaveLength(2)
    const mission = snapshot.artifacts.find(ref => ref.kind === 'mission')!
    const design = snapshot.artifacts.find(ref => ref.kind === 'design')!
    expect(mission).toMatchObject({ parents: [], evidence: 'assumption', producer: { agentId: 'agent_1', toolVersion: 'test-v1' } })
    expect(design).toMatchObject({ parents: [mission.id], evidence: 'assumption', sourceRevision: 7 })
    expect(design.execution).toEqual(node.execution)
    const store = await createArtifactStore({ appDataDir: base, now: () => 1_700_000_000_000 })
    const missionRecord = await store.get(mission.id)
    const designRecord = await store.get(design.id)
    expect(missionRecord?.content).toEqual({ evidenceRole: 'modeling', evidenceTask: '建立一个四旋翼概念方案', redacted: false })
    expect(designRecord?.content).toMatchObject({ assistantText: result.assistantText, intent: result.intent, status: 'ok', redacted: false })
    expect((designRecord?.content as { commands: unknown[] }).commands).toHaveLength(12)
    expect(JSON.stringify(designRecord?.content)).not.toContain('完整生成树原文')
  })

  it.each([
    { role: 'solver', nodeRole: 'solver', kind: 'aero-result' },
    { role: 'analysis', nodeRole: 'verifier', kind: 'constraint-report' },
  ] as const)('AAA: $role 输出映射为 $kind 且仍是 assumption', async ({ role, nodeRole, kind }) => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const input = turnInput({ evidenceRole: role })
    // Act
    await evidence.runTurn(input, async () => turnResult())
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(snapshot.graphs[0]?.nodes[0]).toMatchObject({ role: nodeRole, status: 'completed' })
    const output = snapshot.artifacts.find(ref => ref.kind === kind)
    expect(output).toMatchObject({ kind, evidence: 'assumption' })
    expect(snapshot.artifacts.some(ref => ref.evidence === 'computed')).toBe(false)
  })

  it('AAA: ok=false 保留真实失败与执行身份，不创建成功产物', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const result = turnResult({
      ok: false, status: 'error', actualModel: null,
      degraded: { code: 'AI_E_SERVER', message: '真实下游失败' },
      issues: [{ severity: 'error', code: 'E_SCHEMA', message: '补充诊断' }],
    })
    // Act
    const returned = await evidence.runTurn(turnInput(), async () => result)
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(returned).toBe(result)
    const node = snapshot.graphs[0]!.nodes[0]!
    expect(node.status).toBe('failed')
    expect(node.error).toContain('AI_E_SERVER')
    expect(node.error).toContain('真实下游失败')
    expect(node.error).toContain('补充诊断')
    expect(node.outputRefs).toEqual([])
    expect(node.execution).toMatchObject({ requestedModel: 'step-requested', actualModel: null, modelCalls: 3 })
    expect(snapshot.artifacts.map(ref => ref.kind)).toEqual(['mission'])
  })

  it('AAA: 下游异常走 fail 且只调用一次', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const failure = Object.assign(new Error('求解器传输中断'), { code: 'AI_E_NETWORK' })
    let calls = 0
    // Act
    await expect(evidence.runTurn(turnInput(), async () => { calls += 1; throw failure })).rejects.toBe(failure)
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(calls).toBe(1)
    expect(snapshot.graphs[0]?.nodes[0]).toMatchObject({ status: 'failed', outputRefs: [] })
    expect(snapshot.graphs[0]?.nodes[0]?.error).toContain('AI_E_NETWORK')
    expect(snapshot.graphs[0]?.nodes[0]?.error).toContain('求解器传输中断')
    expect(snapshot.artifacts.map(ref => ref.kind)).toEqual(['mission'])
  })

  it.each(['throw', 'result'] as const)('AAA: AI_E_CANCELLED（$mode）走 cancel，不创建成功产物', async mode => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const cancelled = turnResult({ ok: false, status: 'error', degraded: { code: 'AI_E_CANCELLED', message: '用户取消' } })
    // Act
    if (mode === 'throw') {
      await expect(evidence.runTurn(turnInput(), async () => { throw new Error('AI_E_CANCELLED: 用户取消') })).rejects.toThrow('AI_E_CANCELLED')
    } else {
      expect(await evidence.runTurn(turnInput(), async () => cancelled)).toBe(cancelled)
    }
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(snapshot.graphs[0]?.nodes[0]).toMatchObject({ status: 'cancelled', outputRefs: [] })
    expect(snapshot.graphs[0]?.nodes[0]?.error).toContain('AI_E_CANCELLED')
    expect(snapshot.artifacts.map(ref => ref.kind)).toEqual(['mission'])
  })

  it('AAA: 缺少 agentId 或 parentSessionId 的普通回合原样直通且不写图', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const inputs = [
      turnInput({ agentId: undefined }),
      turnInput({ agentId: 'agent_consult', parentSessionId: undefined }),
    ]
    const received: RunTurnInput[] = []
    // Act
    for (const input of inputs) {
      const result = turnResult({ aiRunId: `run_${received.length}` })
      expect(await evidence.runTurn(input, async value => { received.push(value); return result })).toBe(result)
    }
    // Assert
    expect(received).toEqual(inputs)
    expect(received[0]).toBe(inputs[0])
    expect(received[1]).toBe(inputs[1])
    expect(await evidence.snapshot('session_parent')).toEqual({ graphs: [], artifacts: [] })
  })

  it('AAA: 同一 agentId 并发与完成后重复调用均不第二次执行 next', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const result = turnResult()
    let calls = 0
    let release!: (value: AiTurnResult) => void
    let started!: () => void
    const pending = new Promise<AiTurnResult>(resolve => { release = resolve })
    const nextStarted = new Promise<void>(resolve => { started = resolve })
    const next: AiService['runTurn'] = async () => { calls += 1; started(); return pending }
    // Act
    const first = evidence.runTurn(turnInput(), next)
    const concurrent = evidence.runTurn(turnInput(), next)
    await nextStarted
    release(result)
    const completed = evidence.runTurn(turnInput(), next)
    // Assert
    expect(concurrent).toBe(first)
    expect(completed).toBe(first)
    expect(await first).toBe(result)
    expect(await concurrent).toBe(result)
    expect(await completed).toBe(result)
    expect(calls).toBe(1)
    const snapshot = await evidence.snapshot('session_parent')
    expect(snapshot.graphs).toHaveLength(1)
    expect(snapshot.artifacts).toHaveLength(2)
  })

  it('AAA: 重启后 snapshot 完整可读且旧 agentId 不重放', async () => {
    // Arrange
    const base = await root()
    const input = turnInput()
    const before = await (await evidenceAt(base)).runTurn(input, async () => turnResult())
    const expected = await (await evidenceAt(base)).snapshot('session_parent')
    const reopened = await evidenceAt(base)
    let calls = 0
    // Act
    const actual = await reopened.snapshot('session_parent')
    await expect(reopened.runTurn(input, async () => { calls += 1; return before })).rejects.toThrow('E_SUBAGENT_EVIDENCE_DUPLICATE')
    // Assert
    expect(actual).toEqual(expected)
    expect(calls).toBe(0)
    expect(await reopened.snapshot('session_parent')).toEqual(actual)
  })

  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)('AAA: Step 推理档位 %s 原值进入节点与产物', async reasoningEffort => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    // Act
    await evidence.runTurn(turnInput(), async () => turnResult({ reasoningEffort }))
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(snapshot.graphs[0]?.nodes[0]?.execution?.reasoningEffort).toBe(reasoningEffort)
    expect(snapshot.artifacts.find(ref => ref.kind === 'design')?.execution?.reasoningEffort).toBe(reasoningEffort)
  })

  it('AAA: 缺失模型与 token 字段保持 null，不用请求值补冒', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    // Act
    await evidence.runTurn(turnInput(), async () => turnResult({ model: undefined, actualModel: undefined, reasoningEffort: undefined, modelCalls: undefined, usage: undefined }))
    const snapshot = await evidence.snapshot('session_parent')
    const execution = snapshot.graphs[0]?.nodes[0]?.execution
    // Assert
    expect(execution).toMatchObject({ requestedModel: null, actualModel: null, reasoningEffort: null, usage: null, modelCalls: 0 })
  })

  it('AAA: mission、输出正文、命令与快照不泄漏密钥、本地路径或完整提示', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const input = turnInput({
      text: 'SYSTEM_PROMPT_WITH_BOARD_AND_ATTACHMENT',
      evidenceTask: '读取 D:\\private\\research\\secret.fastlda，token=supersecretvalue，Bearer abcdef123456，再看 /home/alice/private/design.fastlda',
    })
    const result = turnResult({
      candidateText: 'FULL_RAW_DESIGN_MUST_NOT_PERSIST',
      assistantText: '密钥 sk-abcdef123456，路径 C:/private/output.fastlda',
      intent: '读取 /tmp/private/input.fastlda',
      commands: [command({ path: '/home/alice/private/design.fastlda', apiKey: 'raw-command-key', note: 'Bearer commandtoken123' })],
    })
    // Act
    await evidence.runTurn(input, async () => result)
    const snapshot = await evidence.snapshot('session_parent')
    const store = await createArtifactStore({ appDataDir: base, now: () => 1_700_000_000_000 })
    const records = await Promise.all(snapshot.artifacts.map(ref => store.get(ref.id)))
    const persisted = JSON.stringify(records)
    // Assert
    for (const forbidden of ['supersecretvalue', 'abcdef123456', 'sk-abcdef123456', 'raw-command-key', 'commandtoken123', 'D:\\private', 'C:/private', '/home/alice', '/tmp/private', 'SYSTEM_PROMPT_WITH_BOARD_AND_ATTACHMENT', 'FULL_RAW_DESIGN_MUST_NOT_PERSIST']) {
      expect(persisted).not.toContain(forbidden)
    }
    const mission = records.find(record => record?.ref.kind === 'mission')
    const design = records.find(record => record?.ref.kind === 'design')
    expect(mission?.content).toMatchObject({ redacted: true })
    expect(design?.content).toMatchObject({ redacted: true })
    expect(JSON.stringify(snapshot)).not.toContain('/home/alice')
  })

  it('AAA: 任务、正文与命令数量有界', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const input = turnInput({ evidenceTask: 't'.repeat(5000) })
    const result = turnResult({
      assistantText: 'a'.repeat(9000), intent: 'i'.repeat(2500),
      commands: Array.from({ length: 20 }, () => command({})),
    })
    // Act
    await evidence.runTurn(input, async () => result)
    const snapshot = await evidence.snapshot('session_parent')
    const store = await createArtifactStore({ appDataDir: base, now: () => 1_700_000_000_000 })
    const contents = await Promise.all(snapshot.artifacts.map(async ref => (await store.get(ref.id))?.content as Record<string, unknown>))
    const mission = contents.find(content => content.evidenceRole === 'modeling')!
    const design = contents.find(content => Array.isArray(content.commands))!
    // Assert
    expect(mission.evidenceTask).toHaveLength(4000)
    expect(mission.redacted).toBe(true)
    expect(design.assistantText).toHaveLength(8000)
    expect(design.intent).toHaveLength(2000)
    expect(design.commands).toHaveLength(12)
    expect(design.redacted).toBe(true)
  })

  it('AAA: 多图快照按 graph、node 与 artifact ID 稳定排序', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    // Act
    for (const agentId of ['agent_z', 'agent_a']) {
      await evidence.runTurn(turnInput({ agentId, sessionId: `agent-session:${agentId}` }), async () => turnResult({ aiRunId: `run_${agentId}` }))
    }
    const snapshot = await evidence.snapshot('session_parent')
    // Assert
    expect(snapshot.graphs.map(graph => graph.id)).toEqual(['graph_agent_a', 'graph_agent_z'])
    expect(snapshot.artifacts.map(ref => ref.id)).toEqual(snapshot.artifacts.map(ref => ref.id).sort((a, b) => a.localeCompare(b)))
    expect(await evidence.snapshot('session_parent')).toEqual(snapshot)
  })
})


describe('子任务费用证据', () => {
  it('AAA: 完整公开价估算进入图与产物，并在重启快照中保留', async () => {
    // Arrange
    const base = await root()
    const evidence = await evidenceAt(base)
    const cost = {
      status: 'estimated' as const, currency: 'CNY' as const, model: 'step-5', modelBasis: 'actual' as const,
      pricingSource: 'stepfun-public-payg-2026-12-07', pricingUrl: 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md',
      totalCny: 0.0042619, uncachedInputCny: 0.000168, cachedInputCny: 0.0000539, outputCny: 0.00404, reason: null,
    }
    // Act
    await evidence.runTurn(turnInput(), async () => turnResult({ actualModel: 'step-5', cost }))
    const reopened = await evidenceAt(base)
    const snapshot = await reopened.snapshot('session_parent')
    // Assert
    expect(snapshot.graphs[0]?.nodes[0]?.execution?.cost).toEqual(cost)
    expect(snapshot.artifacts.find(ref => ref.kind === 'design')?.execution?.cost).toEqual(cost)
  })
})
