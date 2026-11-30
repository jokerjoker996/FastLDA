import { describe, expect, it } from 'vitest'
import { makeBus } from './fixtures/fakeBus'
import { createEditorStore } from '../src/session/store'
import type { AiPort, AiRunEvent, CopilotAttachment, DocumentLike, EditorPorts } from '../src/ports'
import { setParamCommand } from '../src/commands/builders'

function makeStore(ai: AiPort) {
  const fake = makeBus()
  const ports: EditorPorts = {
    bus: fake.bus,
    document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) },
    ai,
  }
  return { store: createEditorStore({ ports }), bus: fake.bus }
}

describe('Copilot UI 状态 · AAA', () => {
  it('AAA: 自开发请求使用结构化历史、模式、思考档位和附件诊断', async () => {
    // Arrange
    let request: Parameters<NonNullable<AiPort['requestDesign']>>[0] | null = null
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async input => { request = input; return { ok: true, answer: '完成' } },
    }
    const { store } = makeStore(ai)
    store.setAiOptions({ mode: 'develop', reasoningEffort: 'high', includeHistory: true })
    store.setAiPrompt('读取代码并修复测试')
    // Act
    await store.requestAi()
    // Assert
    expect(request).not.toBeNull()
    expect(request!.mode).toBe('develop')
    expect(request!.reasoningEffort).toBe('high')
    expect(request!.prompt).toBe('读取代码并修复测试')
    expect(request!.history).toBeUndefined() // 空历史不发送无意义字段
    expect(store.getSnapshot().ai.messages.at(-1)?.text).toBe('完成')
    store.dispose()
  })

  it('AAA: 审批事件进入当前会话，批准只清理对应待审批卡', async () => {
    // Arrange
    const listeners: ((event: AiRunEvent) => void)[] = []
    let approved = false
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async () => ({ ok: true, answer: 'unused' }),
      subscribe: callback => { listeners.push(callback); return () => { const index = listeners.indexOf(callback); if (index >= 0) listeners.splice(index, 1) } },
      resolveApproval: async (_id, value) => { approved = value; return true },
    }
    const { store } = makeStore(ai)
    const sessionId = store.getSnapshot().ai.sessionId
    // Act
    listeners.forEach(listener => listener({ type: 'run.started', aiRunId: 'run_1', sessionId, timestampMs: 1 }))
    listeners.forEach(listener => listener({ type: 'approval.requested', aiRunId: 'run_1', sessionId, timestampMs: 2, approvalId: 'approval_1', toolName: 'shell.run', summary: '运行测试', args: { command: 'npm test' } }))
    expect(store.getSnapshot().ai.pendingApproval?.approvalId).toBe('approval_1')
    await store.resolveAiApproval(true)
    // Assert
    expect(approved).toBe(true)
    expect(store.getSnapshot().ai.pendingApproval).toBeNull()
    store.dispose()
  })

  it('AAA: 计划模式拒绝附件提交，切换审批后同一预览可安全应用', async () => {
    // Arrange
    const command = setParamCommand('rot_1', 'diameter', 950)
    const attachment: CopilotAttachment = {
      id: 'att', name: 'config.json', kind: 'project', bytes: 10, sha256: 'hash', status: 'ready',
      title: '配置', summary: '配置', metrics: [], warnings: [], commands: [command], context: '',
    }
    const ai: AiPort = { isConfigured: () => true, requestDesign: async () => ({ ok: true, answer: 'unused' }), importAttachments: async () => ({ ok: true, attachments: [attachment] }) }
    const { store, bus } = makeStore(ai)
    await store.importAiAttachments()
    // Act
    store.setAiOptions({ mode: 'plan' })
    store.previewAiAttachment('att')
    store.applyAiPreview()
    // Assert
    expect(bus.getDocument().revision).toBe(3)
    expect(store.getSnapshot().ai.message).toContain('计划模式')
    // Act: 明确切换到审批模式后用户再次确认
    store.setAiOptions({ mode: 'approval' })
    store.applyAiPreview()
    // Assert
    expect(bus.getDocument().revision).toBe(4)
    expect(bus.getDocument().components.rot_1?.params.diameter).toBe(950)
    store.dispose()
  })
})


describe('计划交接与会话恢复 · AAA', () => {
  it('AAA: 批准计划后使用计划内容启动新的审批执行回合', async () => {
    // Arrange
    const plan = { id: 'plan_1', sessionId: 's', title: '接入求解器', steps: ['读取配置', '运行验证'], assumptions: [], baseRevision: 3, status: 'pending' as const }
    const prompts: string[] = []
    let requestCount = 0
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async input => {
        prompts.push(input.prompt); requestCount += 1
        return requestCount === 1 ? { ok: true, answer: '计划已生成', plan } : { ok: true, answer: '开始执行' }
      },
      updatePlan: async (_id, status) => ({ ...plan, status }),
    }
    const { store } = makeStore(ai)
    store.setAiOptions({ mode: 'plan' })
    store.setAiPrompt('设计求解器接入方案')
    await store.requestAi()
    // Act
    await store.approveAiPlan()
    // Assert
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('plan_1')
    expect(prompts[1]).toContain('接入求解器')
    expect(store.getSnapshot().ai.mode).toBe('approval')
    expect(store.getSnapshot().ai.messages.at(-1)?.text).toBe('开始执行')
    store.dispose()
  })

  it('AAA: 恢复历史会话时只恢复内容，不恢复运行中或审批状态', async () => {
    // Arrange
    const ai: AiPort = {
      isConfigured: () => true,
      requestDesign: async () => ({ ok: true, answer: 'unused' }),
      loadSession: async () => ({
        id: 'session_history', mode: 'develop', reasoningEffort: 'high',
        messages: [{ id: 'm1', role: 'user', text: '历史任务' }], activities: [], attachments: [],
      }),
      listSessions: async () => [{ id: 'session_history', title: '历史任务', updatedAtMs: 1, messageCount: 1 }],
    }
    const { store } = makeStore(ai)
    // Act
    await store.restoreLatestAiSession()
    // Assert
    expect(store.getSnapshot().ai.sessionId).toBe('session_history')
    expect(store.getSnapshot().ai.messages[0]?.text).toBe('历史任务')
    expect(store.getSnapshot().ai.busy).toBe(false)
    expect(store.getSnapshot().ai.pendingApproval).toBeNull()
    expect(store.getSnapshot().ai.sessions).toHaveLength(1)
    store.dispose()
  })
})
