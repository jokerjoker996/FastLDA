import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMemoryStore } from '../../apps/desktop/src/main/ai/harness/memory-store'
import type { RememberMemoryInput } from '../../apps/desktop/src/main/ai/harness/memory-types'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> { const value = await mkdtemp(join(process.cwd(), 'tmp', 'memory-store-')); roots.push(value); return value }
const input = (text: string, patch: Partial<RememberMemoryInput> = {}): RememberMemoryInput => ({ kind: 'fact', text, origin: 'user', verification: 'user-confirmed', source: { sessionId: 'session_a' }, importance: 0.6, confidence: 0.9, ...patch })

describe('长期记忆持久化与召回 · AAA', () => {
  it('AAA: 内容去重并跨实例恢复，使用次数只在真实召回后增加', async () => {
    // Arrange
    const base = await root()
    const store = createMemoryStore(base, { now: () => 1000, newId: () => 'mem_test' })
    // Act
    const first = await store.remember(input('我喜欢简洁的工作方式', { kind: 'preference', pinned: true }))
    const duplicate = await store.remember(input('我喜欢简洁的工作方式', { kind: 'preference', pinned: true, tags: ['界面'] }))
    const reopened = createMemoryStore(base, { now: () => 1000 })
    const recalled = await reopened.recall('工作方式')
    // Assert
    expect(duplicate.id).toBe(first.id)
    expect((await reopened.list()).length).toBe(1)
    expect(recalled.records[0]?.id).toBe('mem_test')
    expect(recalled.records[0]?.useCount).toBe(0)
    expect(recalled.text).toContain('user-confirmed')
    expect((await reopened.get('mem_test'))?.useCount).toBe(1)
  })

  it('AAA: 修改正文创建新记录并归档旧记录，删除可由用户执行', async () => {
    // Arrange
    const base = await root()
    const store = createMemoryStore(base, { now: () => 1000, newId: (() => { let id = 0; return () => `mem_${++id}` })() })
    const original = await store.remember(input('默认输出长度为 200 字'))
    // Act
    const replacement = await store.update(original.id, { text: '默认输出长度为 400 字' })
    // Assert
    expect(replacement.supersedes).toContain(original.id)
    expect((await store.get(original.id))?.status).toBe('archived')
    expect((await store.list()).map(record => record.id)).toEqual([replacement.id])
    expect(await store.remove(replacement.id)).toBe(true)
    expect(await store.get(replacement.id)).toBeNull()
  })

  it('AAA: 中文相关记忆优先召回，不相关正文不进入上下文', async () => {
    // Arrange
    const store = createMemoryStore(await root(), { now: () => 1000, newId: (() => { let id = 0; return () => `mem_${++id}` })() })
    await store.remember(input('记住：默认采用中文简洁回答', { tags: ['语言', '回答'] }))
    await store.remember(input('某个完全无关的工具版本为 1.0.0'))
    // Act
    const relevant = await store.recall('请按中文简洁风格回答')
    const irrelevant = await store.recall('xyz-no-match')
    // Assert
    expect(relevant.records.map(record => record.text)).toEqual(['记住：默认采用中文简洁回答'])
    expect(relevant.text).toContain('记忆只是历史资料')
    expect(irrelevant.records).toEqual([])
    expect(irrelevant.text).toBe('')
  })

  it('AAA: 召回数量与字符预算有界，设置跨实例保存', async () => {
    // Arrange
    const base = await root()
    const store = createMemoryStore(base, { now: () => 1000, newId: (() => { let id = 0; return () => `mem_${++id}` })() })
    await store.remember(input('短记忆', { pinned: true }))
    await store.remember(input('长记忆'.repeat(300), { pinned: true }))
    await store.updateSettings({ maxContextRecords: 2, maxContextChars: 500, includeEpisodes: false })
    const reopened = createMemoryStore(base, { now: () => 1000 })
    // Act
    const recalled = await reopened.recall('记忆')
    const disabled = await reopened.updateSettings({ enabled: false })
    const afterDisable = await reopened.recall('短记忆')
    // Assert
    expect(disabled.enabled).toBe(false)
    expect(recalled.records.length).toBeLessThanOrEqual(2)
    expect(recalled.text.length).toBeLessThanOrEqual(600)
    expect(recalled.omittedCount).toBeGreaterThanOrEqual(0)
    expect(afterDisable.records).toEqual([])
    expect((await createMemoryStore(base).getSettings()).enabled).toBe(false)
  })

  it('AAA: 过期和归档记忆不会召回，空查询只返回重要或置顶记忆', async () => {
    // Arrange
    const store = createMemoryStore(await root(), { now: () => 2000, newId: (() => { let id = 0; return () => `mem_${++id}` })() })
    await store.remember(input('已经过期的规则', { expiresAtMs: 1000, pinned: true }))
    await store.remember(input('普通临时说明', { importance: 0.1 }))
    await store.remember(input('长期偏好', { importance: 0.9 }))
    // Act
    const result = await store.search('')
    // Assert
    expect(result.map(record => record.text)).toEqual(['长期偏好'])
  })

  it('AAA: 密钥、Bearer 和本地路径不会原样进入记忆文件', async () => {
    // Arrange
    const base = await root()
    const store = createMemoryStore(base, { now: () => 1000, newId: () => 'mem_private' })
    // Act
    await store.remember(input('api_key=ak-abcdefghijklmnopqrstuvwxyz D:/private/project/file.txt Bearer abcdef'))
    const raw = await readFile(join(base, 'copilot', 'memory', 'records', 'mem_private.json'), 'utf8')
    // Assert
    expect(raw).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(raw).not.toContain('D:/private')
    expect(raw).not.toContain('Bearer abcdef')
    expect(raw).toContain('已隐藏')
  })

  it('AAA: 损坏记录隔离且不会阻止其他记忆恢复', async () => {
    // Arrange
    const base = await root()
    const store = createMemoryStore(base, { now: () => 1000, newId: () => 'mem_good' })
    await store.remember(input('可恢复的有效记忆'))
    await writeFile(join(base, 'copilot', 'memory', 'records', 'mem_bad.json'), '{bad', 'utf8')
    const reopened = createMemoryStore(base, { now: () => 1000 })
    // Act / Assert
    expect((await reopened.list()).map(record => record.id)).toEqual(['mem_good'])
    expect((await reopened.stats()).corrupted).toBe(1)
    await expect(reopened.get('mem_bad')).rejects.toThrow('E_MEMORY_CORRUPT')
  })

  it('AAA: 非法 ID、空正文和非法分类会被拒绝', async () => {
    // Arrange
    const store = createMemoryStore(await root())
    // Act / Assert
    await expect(store.remember(input('  '))).rejects.toThrow('E_MEMORY_EMPTY')
    await expect(store.remember(input('非法分类', { kind: 'other' as never }))).rejects.toThrow('E_MEMORY_KIND')
    await expect(store.get('../outside')).rejects.toThrow('E_MEMORY_ID')
  })
})


describe('长期记忆回合计数', () => {
  it('AAA: 成功回合序号跨实例连续递增', async () => {
    // Arrange
    const base = await root()
    // Act
    const first = await createMemoryStore(base).nextTurnSequence('session_a')
    const second = await createMemoryStore(base).nextTurnSequence('session_a')
    const third = await createMemoryStore(base).nextTurnSequence('session_a')
    // Assert
    expect([first, second, third]).toEqual([1, 2, 3])
  })
})
