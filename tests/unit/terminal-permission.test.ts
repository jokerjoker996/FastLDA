import { describe, expect, it } from 'vitest'
import { createTerminalTools } from '../../apps/desktop/src/main/ai/harness/terminal'
import type { HarnessToolContext } from '@fastlda/ai'

const context = (mode: HarnessToolContext['mode']): HarnessToolContext => ({ aiRunId: 'terminal_permission', sessionId: 's', mode })

describe('持久终端自动权限 · AAA', () => {
  it('AAA: 自动模式打开和写入不请求审批，审批模式仍请求', async () => {
    // Arrange
    const writes: string[] = []
    const manager = {
      open: async () => ({ id: 'terminal_test' }),
      write: (id: string) => { writes.push(id) },
      read: async () => ({}), list: () => [], close: async () => undefined,
    }
    let approvals = 0
    const tools = createTerminalTools(manager as never, { request: async () => { approvals += 1; return false } }, async cwd => cwd)
    // Act
    const opened = await tools.execute('model', 'terminal.open', { title: '自动建模' }, context('auto'))
    const written = await tools.execute('model', 'terminal.write', { id: 'terminal_test', data: 'node --version\n' }, context('auto'))
    const denied = await tools.execute('model', 'terminal.write', { id: 'terminal_test', data: 'echo no\n' }, context('approval'))
    // Assert
    expect(opened.ok).toBe(true)
    expect(written.ok).toBe(true)
    expect(writes).toEqual(['terminal_test'])
    expect(denied.ok).toBe(false)
    expect(approvals).toBe(1)
  })
})
