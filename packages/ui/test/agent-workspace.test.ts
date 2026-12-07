import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentWorkspace, filterAgentSessions } from '../src/components/AgentWorkspace'
import { AppShell } from '../src/components/AppShell'
import { EditorContext } from '../src/hooks/useEditor'
import type { AiPort, AiSessionSummary, DocumentLike, EditorPorts } from '../src/ports'
import { createEditorStore, type EditorStore } from '../src/session/store'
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

const requiredAi = (): AiPort => ({
  isConfigured: () => true,
  requestDesign: async () => ({ ok: true, answer: 'unused' }),
})

describe('Agent 全页工作台 · AAA', () => {
  it('AAA: 工作台切换保留当前会话、预览和原五区面板状态', async () => {
    // Arrange
    const ai = requiredAi()
    ai.requestDesign = async () => ({
      ok: true,
      preview: { previewId: 'preview_keep', baseRevision: 3, summary: '保留此预览', affectedIds: [], commands: [] },
    })
    const store = makeStore(ai)
    store.setPanels({ aiOpen: true, leftTab: 'tag' })
    store.setAiPrompt('生成候选')
    await store.requestAi()
    store.setAiPrompt('尚未发送的输入')
    const before = store.getSnapshot().ai
    expect(before.preview?.previewId).toBe('preview_keep')
    const designHtml = renderWithStore(store, createElement(AppShell, { onFitView: () => undefined, onNewFromTemplate: () => undefined }))
    expect(designHtml).not.toContain('aria-label="Agent 会话工作台"')

    // Act
    store.openAgentWorkspace()
    const workspaceHtml = renderWithStore(store, createElement(AppShell, { onFitView: () => undefined, onNewFromTemplate: () => undefined }))
    store.closeAgentWorkspace()

    // Assert
    expect(workspaceHtml).toContain('aria-label="Agent 会话工作台"')
    expect(workspaceHtml).toContain('返回设计')
    expect(store.getSnapshot().ai).toBe(before)
    expect(store.getSnapshot().ai.preview?.previewId).toBe('preview_keep')
    expect(store.getSnapshot().ai.prompt).toBe('尚未发送的输入')
    expect(store.getSnapshot().panels.aiOpen).toBe(true)
    expect(store.getSnapshot().panels.leftTab).toBe('tag')
    expect(store.getSnapshot().panels.agentWorkspaceOpen).toBe(false)
    store.dispose()
  })

  it('AAA: 搜索匹配合话元数据，置顶优先且同组按更新时间排序', () => {
    // Arrange
    const sessions: AiSessionSummary[] = [
      { id: 'plain-new', title: '普通新会话', updatedAtMs: 400, messageCount: 2 },
      { id: 'pinned-old', title: '旋翼评估', updatedAtMs: 100, messageCount: 3, pinned: true, task: '低噪声' },
      { id: 'plain-old', title: '旧会话', updatedAtMs: 300, messageCount: 1, project: '验证机' },
      { id: 'pinned-new', title: '机架修改', updatedAtMs: 200, messageCount: 4, pinned: true },
    ]
    const originalOrder = sessions.map(session => session.id)

    // Act
    const all = filterAgentSessions(sessions, '')
    const taskMatch = filterAgentSessions(sessions, '低噪声')
    const projectMatch = filterAgentSessions(sessions, '验证机')

    // Assert
    expect(all.map(session => session.id)).toEqual(['pinned-new', 'pinned-old', 'plain-new', 'plain-old'])
    expect(taskMatch.map(session => session.id)).toEqual(['pinned-old'])
    expect(projectMatch.map(session => session.id)).toEqual(['plain-old'])
    expect(sessions.map(session => session.id)).toEqual(originalOrder)
  })

  it('AAA: 管理端口缺失时安全降级且不渲染虚假能力按钮', async () => {
    // Arrange
    const store = makeStore(requiredAi())
    store.openAgentWorkspace()
    const before = store.getSnapshot().ai

    // Act
    const html = renderWithStore(store, createElement(AgentWorkspace))
    const renamed = await store.renameAiSession('missing', '名称')
    const pinned = await store.setAiSessionPinned('missing', true)
    const deleted = await store.deleteAiSession('missing')

    // Assert
    expect(html).toContain('搜索会话')
    expect(html).toContain('会话列表不可用')
    expect(html).toContain('暂无计划、活动或产物')
    expect(html).not.toContain('管理会话')
    expect(html).not.toContain('置顶')
    expect(html).not.toContain('重命名')
    expect(html).not.toContain('删除')
    expect(renamed).toBe(false)
    expect(pinned).toBe(false)
    expect(deleted).toBe(false)
    expect(store.getSnapshot().ai).toBe(before)
    store.dispose()
  })

  it('AAA: 置顶、重命名和删除转发真实端口，管理其他会话不影响当前会话', async () => {
    // Arrange
    let sessions: AiSessionSummary[] = [
      { id: 'session_a', title: '会话 A', updatedAtMs: 100, messageCount: 1 },
      { id: 'session_b', title: '会话 B', updatedAtMs: 200, messageCount: 2 },
    ]
    const ai: AiPort = {
      ...requiredAi(),
      listSessions: async () => sessions.map(session => ({ ...session })),
      setSessionPinned: async (id, pinned) => {
        sessions = sessions.map(session => session.id === id ? { ...session, pinned, updatedAtMs: session.updatedAtMs } : session)
        return true
      },
      renameSession: async (id, title) => {
        sessions = sessions.map(session => session.id === id ? { ...session, title } : session)
        return true
      },
      deleteSession: async id => {
        sessions = sessions.filter(session => session.id !== id)
        return true
      },
    }
    const store = makeStore(ai)
    const currentId = store.getSnapshot().ai.sessionId
    await store.refreshAiSessions()

    // Act
    expect(await store.setAiSessionPinned('session_a', true)).toBe(true)
    expect(await store.renameAiSession('session_b', '重命名后的任务')).toBe(true)
    expect(await store.deleteAiSession('session_a')).toBe(true)

    // Assert
    expect(store.getSnapshot().ai.sessionId).toBe(currentId)
    expect(store.getSnapshot().ai.sessions).toEqual([
      { id: 'session_b', title: '重命名后的任务', updatedAtMs: 200, messageCount: 2 },
    ])
    store.dispose()
  })
})
