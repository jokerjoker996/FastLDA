import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentWorkspace } from '../src/components/AgentWorkspace'
import { ModelingTimeline } from '../src/components/AgentActivity'
import { AiSettings } from '../src/components/AiSettings'
import { EditorContext } from '../src/hooks/useEditor'
import type { AiActivity, AiCostEstimate, AiPort, AiRunEvent, AiUsageHistory, AiUsageHistoryEntry, DocumentLike, EditorPorts } from '../src/ports'
import { createEditorStore, type EditorStore } from '../src/session/store'
import { summarizeModelUsage } from '../src/session/usageSummary'
import { makeBus } from './fixtures/fakeBus'

function makeStore(ai?: AiPort): EditorStore {
  const fake = makeBus()
  const ports: EditorPorts = {
    bus: fake.bus,
    document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) },
    ...(ai ? { ai } : {}),
  }
  return createEditorStore({ ports })
}
function renderWithStore(store: EditorStore, element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, element))
}
function cost(totalCny: number): AiCostEstimate {
  return { status: 'estimated', currency: 'CNY', model: 'step-5', modelBasis: 'actual', pricingSource: 'test', pricingUrl: 'https://example.test/pricing', totalCny, uncachedInputCny: totalCny / 2, cachedInputCny: 0, outputCny: totalCny / 2, reason: null }
}
function historyEntry(id: string, sessionId: string, timestampMs: number): AiUsageHistoryEntry {
  return { id, sessionId, source: 'conversation', timestampMs, execution: { runnerId: `run_${id}`, requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'high', modelCalls: 1, usage: { promptTokens: 1000, completionTokens: 200, cachedTokens: 100 }, cost: cost(0.02) } }
}
const requiredAi = (): AiPort => ({ isConfigured: () => true, requestDesign: async () => ({ ok: true, answer: 'unused' }) })

describe('界面反馈与历史用量 SSR · AAA', () => {
  it('AAA: 工作台使用卡片入口，联网按钮与指定小字删除，默认联网仍为 true', () => {
    // Arrange
    let listener: ((event: AiRunEvent) => void) | undefined
    const ai: AiPort = { ...requiredAi(), subscribe: callback => { listener = callback; return () => undefined } }
    const store = makeStore(ai)
    listener?.({ type: 'model.completed', aiRunId: 'run_card', callId: 'model:run_card:1', status: 'ok', timestampMs: 1_700_000_000_000, requestedModel: 'step-5', actualModel: 'step-5', usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 0 }, cost: cost(0.43403) })

    // Act
    store.openAgentWorkspace()
    const html = renderWithStore(store, createElement(AgentWorkspace))
    const timelineActivity: AiActivity = { id: 'tool:native_1', type: 'native.completed', toolName: 'design.preview_commands', status: 'ok', summary: '已校验候选', timestampMs: 1 }
    const timeline = renderToStaticMarkup(createElement(ModelingTimeline, { activities: [timelineActivity] }))

    // Assert
    expect(html).toContain('aria-label="当前会话用量卡片"')
    expect(html).toContain('1 次调用')
    expect(html).toContain('¥0.43403')
    expect(html).toContain('查看明细')
    expect(html).toContain('帮助')
    expect(html).not.toContain('联网 ✓')
    expect(html).not.toContain('>联网</button>')
    expect(store.getSnapshot().ai.webSearchEnabled).toBe(true)
    expect(timeline).toContain('建模操作轨迹')
    expect(timeline).not.toContain('真实工具步骤；审批模式由用户接受，自动模式应用已校验候选')
    store.dispose()
  })

  it('AAA: 能力中心历史页展示筛选、覆盖范围、按会话分项和真实费用曲线', async () => {
    // Arrange
    const known = historyEntry('model:run_known:1', 'session_known', 1_700_000_000_000)
    const missing = historyEntry('model:run_missing:1', 'session_missing', 1_700_000_100_000)
    missing.execution.usage = { promptTokens: null, completionTokens: null, cachedTokens: null }
    delete missing.execution.cost
    const history: AiUsageHistory = {
      entries: [known, missing],
      coverage: { source: 'persistent-ledger-and-saved-sessions', firstRecordedAtMs: known.timestampMs, lastRecordedAtMs: missing.timestampMs, recordCount: 2, ledgerRecordCount: 2, sessionCount: 2, savedSessionsScanned: 2, legacyActivityLimitSessions: 1, corruptedRecords: 1, corruptedSessions: 0 },
    }
    const ai: AiPort = {
      ...requiredAi(),
      getUsageHistory: async () => history,
      listSessions: async () => [{ id: 'session_known', title: '历史任务 A', updatedAtMs: 1, messageCount: 2 }, { id: 'session_missing', title: '历史任务 B', updatedAtMs: 2, messageCount: 1 }],
    }
    const store = makeStore(ai)
    await Promise.all([store.refreshAiUsageHistory(), store.refreshAiSessions()])

    // Act
    const html = renderWithStore(store, createElement(AiSettings, { onClose: () => undefined, initialTab: 'usage' }))

    // Assert
    expect(html).toContain('历史总用量')
    expect(html).toContain('历史用量开始日期')
    expect(html).toContain('历史用量结束日期')
    expect(html).toContain('历史用量会话筛选')
    expect(html).toContain('账本 2 条，合并后 2 条唯一记录')
    expect(html).toContain('有 1 个会话达到 60 条活动上限')
    expect(html).toContain('已排除 1 条损坏用量记录')
    expect(html).toContain('历史用量按会话分项')
    expect(html).toContain('历史任务 A')
    expect(html).toContain('历史任务 B')
    expect(html).toContain('已报告 ¥0.02')
    expect(html).toContain('累计费用曲线')
    expect(html).toContain('未报告')
    expect(html).not.toContain('¥0.04')
    store.dispose()
  })

  it('AAA: 任一 Token 缺失时完整汇总为未报告，已知值不会冒充全量', () => {
    // Arrange
    const known = historyEntry('model:run_known:2', 'session_known', 1)
    const missing = historyEntry('model:run_missing:2', 'session_missing', 2)
    missing.execution.usage = { promptTokens: null, completionTokens: 20, cachedTokens: null }
    delete missing.execution.cost

    // Act
    const summary = summarizeModelUsage([known, missing])

    // Assert
    expect(summary.promptTokens).toBeNull()
    expect(summary.cachedTokens).toBeNull()
    expect(summary.uncachedPromptTokens).toBeNull()
    expect(summary.completionTokens).toBe(220)
    expect(summary.usageIncomplete).toBe(true)
    expect(summary.totalCny).toBeNull()
    expect(summary.knownCny).toBe(0.02)
    expect(summary.promptTokens).not.toBe(1000)
  })
})
