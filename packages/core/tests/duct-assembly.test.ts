import { describe, expect, it } from 'vitest'
import { createHarness } from './helpers.js'

describe('涵道组件', () => {
  it('同一事务创建空心涵道和独立旋翼，并可一次撤销', () => {
    const harness = createHarness()
    const result = harness.commit([
      { type: 'component.create', payload: { type: 'duct', parentId: null, clientId: 'duct-parent', params: { innerDiameter: 320, wallThickness: 8, height: 120 } } },
      { type: 'component.create', payload: { type: 'rot', parentClientId: 'duct-parent', parentId: null, params: { diameter: 300, display: 'blades' } } },
    ])
    expect(result.ok).toBe(true)
    const document = harness.document()
    const duct = Object.values(document.components).find(component => component.type === 'duct')
    const rotor = Object.values(document.components).find(component => component.type === 'rot')
    expect(duct).toBeDefined()
    expect(rotor?.parentId).toBe(duct?.id)
    expect(document.rootOrder).toContain(duct?.id)
    expect(document.rootOrder).not.toContain(rotor?.id)
    expect(harness.bus.undo()).not.toBeNull()
    expect(Object.keys(harness.document().components)).toHaveLength(0)
  })
})
