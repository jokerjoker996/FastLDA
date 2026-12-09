import { describe, expect, it } from 'vitest'
import { createQuadHarness } from './helpers.js'

describe('只读预览访问 · AAA', () => {
  it('AAA: readPreview 返回同一 shadowDocument，拒绝或消费后不可再读', () => {
    // Arrange
    const harness = createQuadHarness()
    const rotorId = Object.values(harness.document().components).find(component => component.type === 'rot')!.id
    const formalBefore = harness.document()
    // Act
    const preview = harness.bus.preview([
      {
        schema: 'fastlda.command/v1', type: 'component.set_param', source: 'ai',
        baseRevision: harness.document().revision,
        payload: { componentId: rotorId, param: 'diameter', value: 321 },
      },
    ], { source: 'ai', baseRevision: harness.document().revision, label: '候选测量' })
    if ('ok' in preview) throw new Error('预览应成功')
    const read = harness.bus.readPreview(preview.id)
    // Assert
    expect(read?.id).toBe(preview.id)
    expect(read?.shadowDocument.components[rotorId]?.params.diameter).toBe(321)
    expect(harness.document()).toBe(formalBefore)
    expect(harness.document().components[rotorId]?.params.diameter).not.toBe(321)
    expect(harness.bus.rejectPreview(preview.id).ok).toBe(true)
    expect(harness.bus.readPreview(preview.id)).toBeNull()
  })
})
