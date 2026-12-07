import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UsageDialog } from '../src/components/UsageDialog'
import type { AiCostEstimate, AiEvidenceExecution } from '../src/ports'
import { buildCostTimeline, formatCny, summarizeModelUsage, type ModelUsageEntry } from '../src/session/usageSummary'

function execution(id: string): AiEvidenceExecution {
  const cost: AiCostEstimate = { status: 'estimated', currency: 'CNY', model: 'step-5', modelBasis: 'actual', pricingSource: 'stepfun-test', pricingUrl: 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md', totalCny: 0.01037, uncachedInputCny: 0.0063, cachedInputCny: 0.00007, outputCny: 0.004, reason: null }
  return { runnerId: id, requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'xhigh', modelCalls: 1, usage: { promptTokens: 1000, completionTokens: 200, cachedTokens: 100 }, cost }
}

const entries: ModelUsageEntry[] = [
  { id: 'conversation:1', source: 'conversation', timestampMs: 1_700_000_000_000, execution: execution('run_1') },
  { id: 'subagent:1', source: 'subagent', timestampMs: 1_700_000_100_000, execution: execution('run_2') },
]

describe('独立模型用量视图 · AAA', () => {
  it('AAA: 总额、Token 构成、累计曲线和调用明细来自同一数据', () => {
    // Arrange
    const summary = summarizeModelUsage(entries)
    // Act
    const html = renderToStaticMarkup(createElement(UsageDialog, { summary, onClose: () => undefined, onHelp: () => undefined }))
    // Assert
    expect(summary.totalCny).toBe(0.02074)
    expect(summary.uncachedPromptTokens).toBe(1800)
    expect(html).toContain('aria-label="模型用量与费用"')
    expect(html).toContain('¥0.02074')
    expect(html).toContain('Token 构成')
    expect(html).toContain('累计费用')
    expect(html).toContain('调用明细')
    expect(html).toContain('子任务')
    expect(html).toContain('输入 · 未命中缓存')
    expect(html).toContain('1,800')
    expect(html).toContain('累计费用曲线')
    expect(formatCny(summary.totalCny ?? 0)).toBe('0.02074')
  })

  it('AAA: 累计曲线按真实时间排序，不重复记录同一 ID', () => {
    // Arrange / Act
    const points = buildCostTimeline([entries[1]!, entries[0]!, entries[0]!])
    // Assert
    expect(points.map(point => point.id)).toEqual(['conversation:1', 'subagent:1'])
    expect(points.map(point => point.cumulativeCny)).toEqual([0.01037, 0.02074])
  })
})
