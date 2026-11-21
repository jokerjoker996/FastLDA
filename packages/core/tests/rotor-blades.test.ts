import { describe, expect, it } from 'vitest'
import { createHarness } from './helpers.js'

describe('旋翼二至六叶命令边界', () => {
  it('三叶和六叶可设置，少于两叶、超过六叶和小数均被拒绝', () => {
    const harness = createHarness()
    const created = harness.commit([{ type: 'component.create', payload: { type: 'rot', parentId: null, clientId: 'rot', params: { diameter: 320, bladeCount: 2 } } }])
    const id = created.created?.['rot'] as string
    for (const count of [3, 6]) {
      const result = harness.commit([{ type: 'component.set_param', payload: { componentId: id, param: 'bladeCount', value: count } }])
      expect(result.ok).toBe(true)
      expect(harness.document().components[id]?.params['bladeCount']).toBe(count)
    }
    for (const count of [1, 7, 2.5]) {
      const result = harness.commit([{ type: 'component.set_param', payload: { componentId: id, param: 'bladeCount', value: count } }])
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('E_INVALID_PARAM')
      expect(harness.document().components[id]?.params['bladeCount']).toBe(6)
    }
  })
})
