import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemorySettings } from '../src/components/MemorySettings'
import { EditorContext } from '../src/hooks/useEditor'
import type { AiMemoryRecord, AiMemorySettings, AiPort, DocumentLike, EditorPorts } from '../src/ports'
import { createEditorStore } from '../src/session/store'
import { makeBus } from './fixtures/fakeBus'

const record = (patch: Partial<AiMemoryRecord> = {}): AiMemoryRecord => ({ schema: 'fastlda.agent-memory/v1', id: 'mem_1', kind: 'preference', text: '默认简洁回答', tags: ['风格'], origin: 'user', verification: 'user-confirmed', status: 'active', importance: 0.8, confidence: 0.9, pinned: true, source: { sessionId: 'session_a' }, contentHash: 'sha256:test', supersedes: [], redacted: false, createdAtMs: 1, updatedAtMs: 1, lastUsedAtMs: 1, useCount: 2, expiresAtMs: null, ...patch })

function setup() {
  const records = [record()]
  const settings: AiMemorySettings = { enabled: true, includeEpisodes: true, maxContextRecords: 4, maxContextChars: 2500 }
  const ai: AiPort = {
    isConfigured: () => true,
    requestDesign: async () => ({ ok: true, answer: 'unused' }),
    listMemory: async () => records.map(item => ({ ...item })),
    searchMemory: async query => records.filter(item => item.text.includes(query)),
    rememberMemory: async input => { const created = record({ ...input, id: 'mem_new', contentHash: 'sha256:new' }); records.push(created); return created },
    updateMemory: async (id, patch) => {
      const index = records.findIndex(item => item.id === id)
      if (index < 0) return null
      records[index] = { ...records[index]!, ...patch }
      return records[index]!
    },
    setMemoryPinned: async (id, pinned) => { const item = records.find(item => item.id === id); if (item) item.pinned = pinned; return item ?? null },
    setMemoryArchived: async (id, archived) => { const item = records.find(item => item.id === id); if (item) item.status = archived ? 'archived' : 'active'; return item ?? null },
    deleteMemory: async id => { const index = records.findIndex(item => item.id === id); if (index < 0) return false; records.splice(index, 1); return true },
    getMemorySettings: async () => settings,
    updateMemorySettings: async patch => Object.assign(settings, patch),
    memoryStats: async () => ({ active: records.filter(item => item.status === 'active').length, archived: records.filter(item => item.status === 'archived').length, corrupted: 0 }),
  }
  const fake = makeBus()
  const ports: EditorPorts = { bus: fake.bus, document: { getDocument: (): DocumentLike => fake.bus.getDocument(), subscribe: listener => fake.bus.subscribe(listener) }, ai }
  return { store: createEditorStore({ ports }), records, settings }
}

describe('长期记忆管理界面与状态 · AAA', () => {
  it('AAA: 真实记录、可信度和使用次数进入简洁列表', async () => {
    // Arrange
    const { store } = setup()
    await store.refreshMemories()
    await store.refreshMemorySettings()
    // Act
    const html = renderToStaticMarkup(createElement(EditorContext.Provider, { value: store }, createElement(MemorySettings)))
    // Assert
    expect(html).toContain('默认简洁回答')
    expect(html).toContain('用户确认')
    expect(html).toContain('使用 2 次')
    expect(html).toContain('启用长期记忆')
    expect(html).toContain('搜索记忆')
    store.dispose()
  })

  it('AAA: 新增、编辑、归档、删除和设置均走真实端口', async () => {
    // Arrange
    const { store, records, settings } = setup()
    // Act
    const added = await store.rememberUserMemory({ kind: 'instruction', text: '回答前先检查上下文', tags: ['规则'] })
    const edited = await store.editUserMemory('mem_new', '回答前先检查输入')
    await store.setMemoryArchived('mem_new', true)
    const removed = await store.deleteUserMemory('mem_new')
    await store.updateMemorySettings({ includeEpisodes: false })
    // Assert
    expect(added).toBe(true)
    expect(edited).toBe(true)
    expect(records.find(item => item.id === 'mem_new')).toBeUndefined()
    expect(removed).toBe(true)
    expect(settings.includeEpisodes).toBe(false)
    expect(store.getSnapshot().ai.memorySettings.includeEpisodes).toBe(false)
    store.dispose()
  })
})
