import { describe, expect, it } from 'vitest'
import { createHarness } from './helpers.js'

describe('单轴缩放边界', () => {
  it('导入网格允许只缩放一个轴', () => {
    const harness = createHarness()
    const created = harness.commit([{ type: 'component.create', payload: { type: 'misc', parentId: null, clientId: 'mesh', assetId: undefined } }])
    expect(created.ok).toBe(true)
    const id = created.created?.['mesh'] as string
    const result = harness.commit([{ type: 'component.set_frame', payload: { componentId: id, frame: { scale: [1, 1.5, 1] } } }])
    expect(result.ok).toBe(true)
    expect(harness.document().components[id]?.frame.scale).toEqual([1, 1.5, 1])
  })

  it('参数化部件仍不能绕过语义参数进行网格缩放', () => {
    const harness = createHarness()
    const created = harness.commit([{ type: 'component.create', payload: { type: 'body', parentId: null, clientId: 'body', geometry: { templateId: 'fastlda.body', generatorVersion: '1' } } }])
    const id = created.created?.['body'] as string
    const result = harness.commit([{ type: 'component.set_frame', payload: { componentId: id, frame: { scale: [1, 1.5, 1] } } }])
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('E_SCALE_NOT_ALLOWED')
  })
})
