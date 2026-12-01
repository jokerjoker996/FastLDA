import { describe, expect, it } from 'vitest'
import { createHarness } from './helpers.js'
import { isKnownCommand, normalizeForDiff, stableStringify } from '../src/index.js'

function sourceCandidate() {
  const source = createHarness()
  const created = source.commit([{ type: 'component.create', payload: { type: 'body', parentId: null, clientId: 'body', name: '候选机身', params: { length: 600, width: 200, height: 100 }, geometry: { templateId: 'fastlda.body', generatorVersion: '1.0.0' } } }])
  if (!created.ok) throw new Error(created.error?.message)
  return source.document()
}

function commandFor(candidate: ReturnType<typeof sourceCandidate>) {
  return {
    type: 'doc.import_candidate',
    source: 'import' as const,
    baseRevision: 0,
    payload: { candidate, sourceFormat: 'design-tree-gen', contentHash: 'sha256:test', schemaHash: 'sha256:schema' },
  }
}

describe('LLM 候选预览与提交 · AAA', () => {
  it('AAA: 预览隔离、一次事务接受、一次撤销恢复、重做可恢复', () => {
    // Arrange
    const target = createHarness()
    const candidate = sourceCandidate()
    const before = stableStringify(target.document())
    const originalId = target.document().documentId
    // Act
    const preview = target.preview([commandFor(candidate)])
    expect('id' in preview).toBe(true)
    if (!('id' in preview)) return
    expect(stableStringify(target.document())).toBe(before)
    expect(Object.keys(preview.shadowDocument.components)).toHaveLength(1)
    const applied = target.bus.applyPreview(preview.id, preview.baseRevision)
    expect(applied.ok).toBe(true)
    expect(Object.values(target.document().components)[0]?.name).toBe('候选机身')
    const after = normalizeForDiff(target.document(), { ignoreRevision: true })
    target.bus.undo()
    expect(Object.keys(target.document().components)).toHaveLength(0)
    expect(target.document().documentId).toBe(originalId)
    target.bus.redo()
    expect(normalizeForDiff(target.document(), { ignoreRevision: true })).toBe(after)
    // Assert
    expect(isKnownCommand('doc.import_candidate')).toBe(true)
  })

  it('AAA: 拒绝预览不影响当前文档或源候选', () => {
    // Arrange
    const target = createHarness()
    const candidate = sourceCandidate()
    const before = stableStringify(target.document())
    const candidateBefore = stableStringify(candidate)
    const preview = target.preview([commandFor(candidate)])
    if (!('id' in preview)) throw new Error('预览未创建')
    // Act
    const rejected = target.bus.rejectPreview(preview.id)
    // Assert
    expect(rejected.ok).toBe(true)
    expect(stableStringify(target.document())).toBe(before)
    expect(stableStringify(candidate)).toBe(candidateBefore)
  })

  it('AAA: 已有项目拒绝整树覆盖，模型直接网格也拒绝', () => {
    // Arrange
    const target = createHarness()
    target.commit([{ type: 'component.create', payload: { type: 'arm', parentId: null, clientId: 'arm', params: { tip: [300, 0, 0] } } }])
    const before = stableStringify(target.document())
    // Act
    const occupied = target.preview([commandFor(sourceCandidate())])
    const withMesh = sourceCandidate()
    Object.values(withMesh.components)[0]!.mesh = { positions: [0, 0, 0], indices: [] } as never
    const meshTarget = createHarness()
    const meshPreview = meshTarget.preview([commandFor(withMesh)])
    // Assert
    expect('ok' in occupied && occupied.ok).toBe(false)
    expect(stableStringify(target.document())).toBe(before)
    expect('ok' in meshPreview && meshPreview.ok).toBe(false)
    expect(Object.keys(meshTarget.document().components)).toHaveLength(0)
  })
})
