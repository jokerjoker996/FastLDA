import { describe, expect, it } from 'vitest'
import { createAiIpcHandlers } from '../../apps/desktop/src/main/ai/ipc-handlers'
import { AI_IPC } from '../../apps/desktop/src/main/ai/ipc-channels'
import type { AiService, RunTurnInput } from '@fastlda/ai'

describe('AI IPC 联网默认值', () => {
  it('缺省和显式 true 均允许，只有显式 false 关闭程序化联网', async () => {
    const inputs: RunTurnInput[] = []
    const service = {
      runTurn: async (input: RunTurnInput) => {
        inputs.push(input)
        return { ok: true, status: 'capability_text_only', aiRunId: 'run_ipc', repairAttemptsUsed: 0 }
      },
    } as unknown as AiService
    const handlers = createAiIpcHandlers({ service })
    const runTurn = handlers[AI_IPC.runTurn]!
    await runTurn({ text: 'Joby S4 最新参数' })
    await runTurn({ text: 'Joby S4 最新参数', webSearch: true })
    await runTurn({ text: '联网搜索 Joby S4', webSearch: false })
    expect(inputs.map(input => input.webSearch)).toEqual([true, true, false])
  })
})
