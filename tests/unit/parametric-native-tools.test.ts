import { describe, expect, it } from 'vitest'
import { createNativeTools } from '../../apps/desktop/src/main/ai/harness/native-tools'
import type { HarnessRunEvent } from '@fastlda/ai'

const context = (mode: 'plan' | 'approval' | 'auto' | 'develop') => ({ aiRunId: 'run_parametric', sessionId: 's', mode })

describe('参数候选原生工具权限与 Schema · AAA', () => {
  it('AAA: 计划模式只开放候选读取，预览和定稿不进入 Schema', () => {
    // Arrange
    const tools = createNativeTools({ emit: () => undefined, approvals: { request: async () => true } })
    // Act
    const names = tools.schemas(context('plan')).map(schema => schema.function.name)
    const preview = tools.schemas(context('approval')).find(schema => schema.function.name === 'design.preview_parametric_edit')
    // Assert
    expect(names).toContain('design.inspect_candidate')
    expect(names).not.toContain('design.preview_parametric_edit')
    expect(names).not.toContain('design.finalize_candidate')
    expect(preview?.function.parameters).toMatchObject({ additionalProperties: false, required: ['schema', 'baseRevision', 'operation', 'items', 'acceptance'] })
  })

  it('AAA: 自动模式候选定稿不需逐项批准，审批模式仍需用户批准', async () => {
    // Arrange
    const events: HarnessRunEvent[] = []
    let approvals = 0
    const tools = createNativeTools({ emit: event => events.push(event), approvals: { request: async () => { approvals += 1; return true } } })
    // Act
    const automaticPending = tools.execute('model', 'design.finalize_candidate', { candidateId: 'cand_1' }, context('auto'))
    const developingPending = tools.execute('model', 'design.finalize_candidate', { candidateId: 'cand_1' }, context('develop'))
    await new Promise(resolve => setImmediate(resolve))
    for (const call of events.filter(event => event.type === 'native.call')) {
      if (call.callId) tools.resolve(call.callId, { intent: 'ok', preview: { previewId: 'pv_1', baseRevision: 0 } })
    }
    const [automatic, developing] = await Promise.all([automaticPending, developingPending])
    const pending = tools.execute('model', 'design.finalize_candidate', { candidateId: 'cand_1' }, context('approval'))
    await new Promise(resolve => setImmediate(resolve))
    const call = events.at(-1)
    if (call?.callId) tools.resolve(call.callId, { intent: 'ok', preview: { previewId: 'pv_1', baseRevision: 0 } })
    const approved = await pending
    // Assert
    expect(automatic.ok).toBe(true)
    expect(developing.ok).toBe(true)
    expect(approved.ok).toBe(true)
    expect(approvals).toBe(1)
    expect(tools.schemas(context('auto')).some(schema => schema.function.name === 'design.finalize_candidate')).toBe(true)
    expect(call?.toolName).toBe('design.finalize_candidate')
  })

  it('AAA: 自动模式直接调用两两融合，审批模式保留确认，计划模式不开放', async () => {
    // Arrange
    const events: HarnessRunEvent[] = []
    let approvals = 0
    const tools = createNativeTools({ emit: event => events.push(event), approvals: { request: async () => { approvals += 1; return true } } })
    const args = { sourceA: 'body_a', sourceB: 'arm_b', radius: { start: 3, end: 5 }, sourcePolicy: 'consume' }
    // Act
    const automaticPending = tools.execute('model', 'design.fuse_fillet', args, context('auto'))
    await new Promise(resolve => setImmediate(resolve))
    const automaticCall = events.at(-1)
    if (automaticCall?.callId) tools.resolve(automaticCall.callId, { ok: true, result: { previewId: 'pv_fairing' } })
    expect((await automaticPending).ok).toBe(true)
    const approvalPending = tools.execute('model', 'design.fuse_fillet', args, context('approval'))
    await new Promise(resolve => setImmediate(resolve))
    const approvalCall = events.at(-1)
    if (approvalCall?.callId) tools.resolve(approvalCall.callId, { ok: true, result: { previewId: 'pv_fairing_approval' } })
    // Assert
    expect((await approvalPending).ok).toBe(true)
    expect(approvals).toBe(1)
    expect(automaticCall?.toolName).toBe('design.fuse_fillet')
    expect(tools.schemas(context('auto')).some(schema => schema.function.name === 'design.fuse_fillet')).toBe(true)
    expect(tools.schemas(context('plan')).some(schema => schema.function.name === 'design.fuse_fillet')).toBe(false)
  })

  it('AAA: AI 重建与融合使用同一自动权限边界，计划模式不开放', async () => {
    // Arrange
    const events: HarnessRunEvent[] = []
    let approvals = 0
    const tools = createNativeTools({ emit: event => events.push(event), approvals: { request: async () => { approvals += 1; return true } } })
    // Act
    const pending = tools.execute('model', 'design.rebuild_fairing', { componentId: 'misc_derived' }, context('auto'))
    await new Promise(resolve => setImmediate(resolve))
    const call = events.at(-1)
    if (call?.callId) tools.resolve(call.callId, { componentId: 'misc_derived', applied: true, revision: 3 })
    // Assert
    expect((await pending).ok).toBe(true)
    expect(call?.toolName).toBe('design.rebuild_fairing')
    expect(approvals).toBe(0)
    expect(tools.schemas(context('plan')).some(schema => schema.function.name === 'design.rebuild_fairing')).toBe(false)
  })

  it('AAA: 内部提交工具不进入模型 Schema，无任务上下文不得提交', async () => {
    // Arrange
    const events: HarnessRunEvent[] = []
    let approvals = 0
    const tools = createNativeTools({ emit: event => events.push(event), approvals: { request: async () => { approvals += 1; return true } } })
    // Act / Assert
    expect(tools.schemas(context('auto')).some(schema => schema.function.name === 'design.commit_preview')).toBe(false)
    const unauthorized = await tools.execute('model', 'design.commit_preview', { previewId: 'pv_1' }, context('auto'))
    expect(unauthorized).toMatchObject({ ok: false, code: 'AI_E_PERMISSION_DENIED' })
    expect(events).toHaveLength(0)
    const pending = tools.execute('model', 'design.commit_preview', { previewId: 'pv_1' }, { ...context('auto'), taskGraphId: 'graph_task' })
    await new Promise(resolve => setImmediate(resolve))
    const call = events.at(-1)
    expect(call).toMatchObject({ toolName: 'design.commit_preview', taskGraphId: 'graph_task' })
    if (call?.callId) tools.resolve(call.callId, { ok: true, result: { applied: true, revision: 1 } })
    expect((await pending).ok).toBe(true)
    expect(approvals).toBe(0)
  })
})
