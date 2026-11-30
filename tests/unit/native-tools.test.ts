import { describe, expect, it } from 'vitest'
import { createNativeTools } from '../../apps/desktop/src/main/ai/harness/native-tools'
import type { HarnessRunEvent } from '@fastlda/ai'

const context = (mode: 'plan' | 'approval' | 'auto' = 'approval') => ({ aiRunId: 'run_native', sessionId: 's', mode })

describe('FastLDA 原生工具桥 · AAA', () => {
  it('AAA: 计划模式只允许读取，运行求解器被硬性拒绝', async () => {
    // Arrange
    const tools = createNativeTools({ emit: () => undefined, approvals: { request: async () => true } })
    // Act
    const names = tools.schemas(context('plan')).map(item => item.function.name)
    const result = await tools.execute('model', 'aero.run', {}, context('plan'))
    // Assert
    expect(names).toContain('aero.get_setup')
    expect(names).not.toContain('aero.run')
    expect(result.ok).toBe(false)
  })

  it('AAA: 审批通过后发出结构化 native.call，并用 callId 接收结果', async () => {
    // Arrange
    const events: HarnessRunEvent[] = []
    let approvals = 0
    const tools = createNativeTools({ emit: event => events.push(event), approvals: { request: async () => { approvals += 1; return true } } })
    // Act
    const pending = tools.execute('model', 'aero.run', {}, context('approval'))
    await new Promise(resolve => setImmediate(resolve))
    const call = events.find(event => event.type === 'native.call')
    expect(call?.toolName).toBe('aero.run')
    const resolved = tools.resolve(call!.callId!, { ok: true, result: { converged: true, lift: 12.3 } })
    const result = await pending
    // Assert
    expect(approvals).toBe(1)
    expect(resolved).toBe(true)
    expect(result.ok && result.result.lift).toBe(12.3)
    expect(tools.resolve(call!.callId!, {})).toBe(false)
  })

  it('AAA: 自动模式的视图配置可执行，但 aero.run 仍需计算审批', async () => {
    // Arrange
    let requests = 0
    const tools = createNativeTools({ emit: () => undefined, approvals: { request: async () => { requests += 1; return false } } })
    // Act
    const result = await tools.execute('model', 'aero.run', {}, context('auto'))
    // Assert
    expect(requests).toBe(1)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('AI_E_PERMISSION_DENIED')
  })
})
