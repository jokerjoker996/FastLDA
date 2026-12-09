import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createSessionStore, type CopilotUsageCost, type CopilotUsageEntry } from '../../apps/desktop/src/main/ai/harness/sessions'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> {
  const value = await mkdtemp(join(process.cwd(), 'tmp', 'usage-history-'))
  roots.push(value)
  return value
}

function cost(totalCny: number): CopilotUsageCost {
  return { status: 'estimated', currency: 'CNY', model: 'step-5', modelBasis: 'actual', pricingSource: 'test-public-price', pricingUrl: 'https://example.test/pricing', totalCny, uncachedInputCny: totalCny / 2, cachedInputCny: 0, outputCny: totalCny / 2, reason: null }
}
function usageEntry(id: string, timestampMs: number, sessionId = 'session_old'): CopilotUsageEntry {
  return {
    id, sessionId, source: 'conversation', timestampMs,
    execution: { runnerId: `run_${timestampMs}`, requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'high', modelCalls: 1, usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 10 }, cost: cost(0.01) },
  }
}
function activity(index: number) {
  return {
    id: `activity:${index}`, type: 'model.completed', status: 'ok', summary: '模型调用', detail: '不进入账本的活动详情', timestampMs: 1000 + index, aiRunId: 'run_legacy',
    requestedModel: 'step-5', actualModel: 'step-5', reasoningEffort: 'high', usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 10 }, cost: cost(0.01),
  }
}

describe('历史模型用量账本 · AAA', () => {
  it('AAA: 全历史不受单会话 60 条限制，实时账本、旧活动与复制会话按唯一调用去重', async () => {
    // Arrange：持久会话只剩最新 60 条；账本另有一条相同调用和一条新调用。
    const base = await root()
    const store = await createSessionStore(base)
    await store.save({ id: 'session_old', title: '旧任务', mode: 'approval', messages: [{ id: 'm1', role: 'user', text: 'test' }], activities: Array.from({ length: 61 }, (_, index) => activity(index + 1)), attachments: [] })
    await store.recordUsage(usageEntry('legacy:run_legacy:activity:60', 1060))
    await store.recordUsage(usageEntry('model:run_live:1', 5000))
    await store.recordUsage(usageEntry('model:run_live:1', 5000))

    // Act
    await store.duplicate('session_old', 'session_copy')
    const all = await store.usage()
    const ranged = await store.usage({ fromMs: 1050, toMs: 1055 })
    const oneSession = await store.usage({ sessionId: 'session_old' })
    await store.remove('session_old')
    const copyFallback = await store.usage()

    // Assert
    expect(all.entries).toHaveLength(61)
    expect(all.entries.filter(entry => entry.id === 'model:run_live:1')).toHaveLength(1)
    expect(all.coverage.recordCount).toBe(61)
    expect(all.coverage.ledgerRecordCount).toBe(2)
    expect(all.coverage.legacyActivityLimitSessions).toBe(2)
    expect(all.coverage.savedSessionsScanned).toBe(2)
    expect(ranged.entries.map(entry => entry.id)).toEqual(['legacy:run_legacy:activity:50', 'legacy:run_legacy:activity:51', 'legacy:run_legacy:activity:52', 'legacy:run_legacy:activity:53', 'legacy:run_legacy:activity:54', 'legacy:run_legacy:activity:55'])
    expect(oneSession.entries).toHaveLength(61)
    expect(copyFallback.entries).toHaveLength(61)
    // 60 条旧记录中，1 条已由实时账本持有，副本补齐其余 59 条。
    expect(copyFallback.entries.filter(entry => entry.sessionId === 'session_copy')).toHaveLength(59)
  })

  it('AAA: 损坏记录和损坏会话不计，缺失 Token 与费用保持未报告而不是零', async () => {
    // Arrange
    const base = await root()
    const store = await createSessionStore(base)
    const valid = usageEntry('model:run_ok:1', 100)
    const missing = usageEntry('model:run_missing:1', 200)
    missing.execution.usage = { promptTokens: null, completionTokens: 20, cachedTokens: null }
    delete missing.execution.cost
    await store.recordUsage(valid)
    await store.recordUsage(missing)
    const ledgerPath = join(base, 'copilot', 'usage-ledger.json')
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8')) as { records: unknown[] }
    ledger.records.push({ ...valid, id: 'model:run_bad:1', execution: { ...valid.execution, usage: { promptTokens: 'bad', completionTokens: 0, cachedTokens: 0 } } })
    await writeFile(ledgerPath, JSON.stringify(ledger), 'utf8')
    await writeFile(join(base, 'copilot', 'sessions', 'broken.json'), '{bad json', 'utf8')

    // Act
    const history = await store.usage()

    // Assert
    expect(history.entries.map(entry => entry.id)).toEqual(['model:run_ok:1', 'model:run_missing:1'])
    expect(history.coverage.corruptedRecords).toBe(1)
    expect(history.coverage.corruptedSessions).toBe(1)
    const missingResult = history.entries[1]!
    expect(missingResult.execution.usage).toEqual({ promptTokens: null, completionTokens: 20, cachedTokens: null })
    expect(missingResult.execution.cost).toBeUndefined()
    expect(missingResult.execution.usage?.promptTokens).not.toBe(0)
  })

  it('AAA: 账本与查询响应不保存或暴露完整提示、密钥、活动详情或敏感设计参数', async () => {
    // Arrange
    const base = await root()
    const store = await createSessionStore(base)
    const entry = usageEntry('model:run_private:1', 300)
    const withForbiddenFields = {
      ...entry,
      prompt: 'COMPLETE_PROMPT_SECRET', apiKey: 'sk-secret-value', detail: 'SENSITIVE_DESIGN_PARAMETER',
      execution: { ...entry.execution, args: { secretWingSpan: 987654 }, messages: [{ role: 'user', content: 'COMPLETE_PROMPT_SECRET' }] },
    }
    await store.recordUsage(withForbiddenFields)
    await store.save({
      id: 'session_private', title: '本地任务', mode: 'approval', messages: [{ id: 'm1', role: 'user', text: 'COMPLETE_PROMPT_SECRET' }],
      activities: [{ ...activity(1), callId: 'model:run_private:1', detail: 'COMPLETE_PROMPT_SECRET', args: { secretWingSpan: 987654 } }], attachments: [],
    })

    // Act
    const history = await store.usage()
    const serializedResponse = JSON.stringify(history)
    const serializedLedger = await readFile(join(base, 'copilot', 'usage-ledger.json'), 'utf8')

    // Assert
    for (const forbidden of ['COMPLETE_PROMPT_SECRET', 'sk-secret-value', 'SENSITIVE_DESIGN_PARAMETER', 'secretWingSpan']) {
      expect(serializedResponse).not.toContain(forbidden)
      expect(serializedLedger).not.toContain(forbidden)
    }
    expect(history.entries[0]).not.toHaveProperty('prompt')
    expect(history.entries[0]).not.toHaveProperty('detail')
    expect(history.entries[0]?.execution).not.toHaveProperty('args')
    expect(history.entries[0]?.execution).not.toHaveProperty('messages')
  })
})
