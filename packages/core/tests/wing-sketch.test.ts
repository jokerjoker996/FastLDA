import { describe, expect, it } from 'vitest'
import { createHarness } from './helpers.js'

describe('翼面平面草图写回', () => {
  it('模板一次转为截面并应用全部尺寸，撤销后恢复模板', () => {
    const harness = createHarness()
    const initialized = harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }])
    expect(initialized.ok).toBe(true)
    const wing = Object.values(harness.document().components).find(component => component.type === 'wing')
    if (!wing) throw new Error('缺少翼面')
    const airfoilId = wing.params['airfoilId']
    const result = harness.commit([{ type: 'wing.set_sections', payload: {
      componentId: wing.id,
      sections: [
        { sid: 'root', stationSpan: 0, chord: 300, leOffset: [0, 0, 0], airfoilId },
        { sid: 'tip', stationSpan: 1200, chord: 180, leOffset: [-60, 0, 30], airfoilId },
      ],
    } }])
    expect(result.ok).toBe(true)
    const updated = harness.document().components[wing.id]
    expect(updated?.params['wingMode']).toBe('sections')
    expect(updated?.params['span']).toBeUndefined()
    expect(updated?.params['sections']).toHaveLength(2)
    expect((updated?.params['sections'] as unknown as { chord: number }[])[1]?.chord).toBe(180)
    harness.bus.undo()
    expect(harness.document().components[wing.id]?.params['wingMode']).toBe('template')
  })

  it('新翼型入库并用于翼面是同一事务', () => {
    const harness = createHarness()
    harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }])
    const wing = Object.values(harness.document().components).find(component => component.type === 'wing')
    const existing = Object.values(harness.document().airfoils)[0]
    if (!wing || !existing) throw new Error('缺少翼面或翼型')
    const airfoil = {
      ...existing, id: 'af_imported', name: '导入测试翼型',
      upperPts: [[0, 0], [0.5, 0.05], [1, 0]],
      lowerPts: [[0, 0], [0.5, -0.05], [1, 0]],
    }
    const result = harness.commit([{ type: 'airfoil.register', payload: { airfoil, componentId: wing.id } }])
    expect(result.ok, `${result.error?.code ?? ''} ${result.error?.message ?? ''}`).toBe(true)
    expect(harness.document().airfoils['af_imported']).toBeDefined()
    expect(harness.document().components[wing.id]?.params['airfoilId']).toBe('af_imported')
    harness.bus.undo()
    expect(harness.document().airfoils['af_imported']).toBeUndefined()
    expect(harness.document().components[wing.id]?.params['airfoilId']).toBe(existing.id)
  })

  it('重复站位被明确拒绝，不改变原设计', () => {
    const harness = createHarness()
    harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }])
    const wing = Object.values(harness.document().components).find(component => component.type === 'wing')
    if (!wing) throw new Error('缺少翼面')
    const result = harness.commit([{ type: 'wing.set_sections', payload: {
      componentId: wing.id,
      sections: [
        { stationSpan: 0, chord: 300 }, { stationSpan: 0, chord: 200 },
      ],
    } }])
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('E_SECTION_ORDER')
    expect(harness.document().components[wing.id]?.params['wingMode']).toBe('template')
  })
})
