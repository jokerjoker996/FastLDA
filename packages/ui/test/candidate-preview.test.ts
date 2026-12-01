import { describe, expect, it } from 'vitest'
import { createCommandBus, createEmptyDocument, type FastLDACommandBus } from '@fastlda/core'
import { serializeDesignData } from '@fastlda/io'
import { createEditorStore, type EditorStore } from '../src/session/store'
import type { DocumentLike, EditorPorts } from '../src/ports'
import { buildScene } from '../src/scene/sceneModel'

const generatedText = `模型输出：\n\`\`\`json\n${JSON.stringify({
  schema: 'fastlda.design-tree-gen/v1', name: '候选机身',
  roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600, width: 200, height: 100 }, children: [] }],
  acceptance: [{ check: 'component_count', type: 'body', equals: 1 }],
})}\n\`\`\``

function makeStore(): { store: EditorStore; bus: FastLDACommandBus } {
  const document = createEmptyDocument({ documentId: 'doc_candidate_test', name: '空设计', createdAtMs: 0 })
  const bus = createCommandBus(document)
  const snapshotDocument = (): DocumentLike => bus.snapshot().document as unknown as DocumentLike
  const ports: EditorPorts = {
    // 与桌面桥相同：核心的 unknown 参数域在 UI 边界窄化；运行时仍是真正的命令总线。
    bus: bus as unknown as EditorPorts['bus'],
    document: { getDocument: snapshotDocument, subscribe: listener => bus.subscribe(() => listener(snapshotDocument())) },
    now: () => 0,
  }
  return { store: createEditorStore({ ports }), bus }
}

describe('生成式设计候选界面状态 · AAA', () => {
  it('AAA: 解析或编译失败有结构化路径，不创建预览也不改正式文档', () => {
    // Arrange
    const { store, bus } = makeStore()
    const before = bus.snapshot().document
    // Act
    store.previewGeneratedDesign('{"schema":"fastlda.design-tree-gen/v1","roots":[')
    // Assert
    expect(store.getSnapshot().document).toBe(before)
    expect(store.getSnapshot().ai.preview).toBeNull()
    expect(store.getSnapshot().ai.candidateReport?.issues[0]).toMatchObject({ severity: 'error', path: '$' })
    expect(store.getSnapshot().ai.candidateReport?.issues[0]?.code).toMatch(/^E_JSON_/)
    expect(bus.previewIds()).toHaveLength(0)
    // Act: 语法有效但参数未注册
    const invalid = JSON.parse(generatedText.match(/```json\n([\s\S]*?)\n```/)![1]!) as { roots: { params: Record<string, unknown> }[] }
    invalid.roots[0]!.params.unknownLength = 1
    store.previewGeneratedDesign(JSON.stringify(invalid))
    // Assert
    expect(store.getSnapshot().document).toBe(before)
    expect(store.getSnapshot().ai.candidateReport?.issues.some(issue => issue.code === 'PARAM_UNKNOWN' && issue.path === 'roots[0].params.unknownLength')).toBe(true)
    expect(bus.previewIds()).toHaveLength(0)
    store.dispose()
  })

  it('AAA: 视口显示真实隔离几何，自动提交被拒绝，人工接受一次事务后可撤销', () => {
    // Arrange
    const { store, bus } = makeStore()
    const originalId = bus.snapshot().document.documentId
    // Act
    store.setAiPrompt(generatedText)
    store.previewGeneratedDesign()
    const previewState = store.getSnapshot()
    // Assert: 正式文档不变，活动视口文档有真实面片
    expect(previewState.document.revision).toBe(0)
    expect(Object.keys(previewState.document.components)).toHaveLength(0)
    expect(previewState.ai.preview).toMatchObject({ candidate: true, candidateReport: { validation: { structureStatus: 'pass', geometryStatus: 'pass', requirementsStatus: 'pass' } } })
    const scene = buildScene(store.activeDoc())
    expect(scene.parts).toHaveLength(1)
    expect(scene.parts[0]?.faces.length).toBeGreaterThan(0)
    // Act: 即使自动模式，模型侧自动接受也被阻止
    store.setAiOptions({ mode: 'auto' })
    store.applyAiPreview(true)
    // Assert
    expect(bus.snapshot().document.revision).toBe(0)
    expect(store.getSnapshot().ai.preview).not.toBeNull()
    expect(store.getSnapshot().ai.message).toContain('明确确认')
    // Act: 用户明确接受
    store.applyAiPreview()
    // Assert
    expect(bus.snapshot().document.revision).toBe(1)
    expect(Object.values(bus.snapshot().document.components)[0]?.name).toBe('body')
    expect(bus.canUndo()).toBe(true)
    // Act: 撤销与重做
    store.undo()
    expect(Object.keys(bus.snapshot().document.components)).toHaveLength(0)
    expect(bus.snapshot().document.documentId).toBe(originalId)
    store.redo()
    expect(Object.keys(bus.snapshot().document.components)).toHaveLength(1)
    expect(store.getSnapshot().ai.preview).toBeNull()
    store.dispose()
  })

  it('AAA: 计划模式只允许预览，拒绝后几何与预览登记都消失', () => {
    // Arrange
    const { store, bus } = makeStore()
    store.setAiOptions({ mode: 'plan' })
    // Act
    store.previewGeneratedDesign(generatedText)
    store.applyAiPreview()
    // Assert
    expect(bus.snapshot().document.revision).toBe(0)
    expect(store.getSnapshot().ai.message).toContain('计划模式')
    // Act
    store.rejectAiPreview()
    // Assert
    expect(Object.keys(store.activeDoc().components)).toHaveLength(0)
    expect(bus.previewIds()).toHaveLength(0)
    expect(store.getSnapshot().ai.candidateReport).toBeNull()
    store.dispose()
  })

  it('AAA: 严格树走相同候选管线，已有项目拒绝隐式覆盖', () => {
    // Arrange: 先生成并物化一份合法设计，再导出严格树
    const first = makeStore()
    first.store.previewGeneratedDesign(generatedText)
    first.store.applyAiPreview()
    const strictText = serializeDesignData(first.bus.snapshot().document, 'tree-json').text
    const second = makeStore()
    // Act
    second.store.previewGeneratedDesign(strictText)
    // Assert
    expect(second.store.getSnapshot().ai.preview?.candidateReport?.sourceFormat).toBe('design-tree')
    expect(second.store.getSnapshot().ai.preview?.candidateReport?.validation?.geometryStatus).toBe('pass')
    second.store.applyAiPreview()
    const revision = second.bus.snapshot().document.revision
    // Act: 不允许对现有项目再导入整树
    second.store.previewGeneratedDesign(generatedText)
    // Assert
    expect(second.bus.snapshot().document.revision).toBe(revision)
    expect(second.store.getSnapshot().ai.message).toContain('不会被覆盖')
    first.store.dispose()
    second.store.dispose()
  })
})
