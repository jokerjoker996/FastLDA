import { describe, expect, it } from 'vitest'
import { createCommandBus } from '@fastlda/core'
import { compileDesignTreeGen, canonicalJson } from '@fastlda/io'
import { ParametricCandidateLedger } from '../src/session/parametric-candidates'
import { finalizeParametricCandidate, inspectParametricCandidateWorkflow, previewParametricCandidate } from '../src/session/parametric-workflow'

function harness() {
  const generated = compileDesignTreeGen({
    schema: 'fastlda.design-tree-gen/v1',
    roots: [{
      ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600, width: 200, height: 100 },
      children: [{ ref: 'rotor', type: 'rot', geometry: { templateId: 'fastlda.rot.prop' }, params: { diameter: 300, bladeCount: 3 }, children: [] }],
    }],
  }, { seed: 'workflow', appVersion: 'test' })
  const bus = createCommandBus(generated.document!)
  const ledger = new ParametricCandidateLedger()
  return { bus, ledger, rotorId: generated.idMap.rotor! }
}

function edit(rotorId: string, maxRepairAttempts = 2) {
  return {
    schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters',
    items: [{ componentId: rotorId, param: 'diameter', value: 320 }],
    acceptance: [{ check: 'param_equals', componentId: rotorId, param: 'diameter', equals: 320 }],
    budget: { maxRepairAttempts, maxGeometryMs: 5000 },
  }
}

describe('CommandBus 参数候选工作流 · AAA', () => {
  it('AAA: 预览、重读、定稿走同一 shadowDocument，正式文档直到用户接受才改变', () => {
    // Arrange
    const { bus, ledger, rotorId } = harness()
    const before = canonicalJson(bus.document())
    // Act
    const previewed = previewParametricCandidate(bus, ledger, edit(rotorId))
    if (!previewed.ok) throw new Error(previewed.message)
    const candidateId = String(previewed.result.candidateId)
    const inspected = inspectParametricCandidateWorkflow(bus, ledger, { candidateId })
    const finalized = finalizeParametricCandidate(bus, ledger, { candidateId })
    // Assert
    expect(previewed.result.status).toBe('ready_for_user')
    expect(inspected.ok && (inspected.result.report as { status: string }).status).toBe('ready_for_user')
    expect(finalized.preview.shadowDocument.components[rotorId]?.params.diameter).toBe(320)
    expect(canonicalJson(bus.document())).toBe(before)
    expect(bus.applyPreview(finalized.preview.id, 0).ok).toBe(true)
    expect(bus.document().components[rotorId]?.params.diameter).toBe(320)
  })

  it('AAA: 工作流自身修复预算与 stale 都能阻断后续预览/定稿', () => {
    // Arrange
    const first = harness()
    // Act：maxRepairAttempts=0 只允许初始候选。
    expect(previewParametricCandidate(first.bus, first.ledger, edit(first.rotorId, 0)).ok).toBe(true)
    const overBudget = previewParametricCandidate(first.bus, first.ledger, edit(first.rotorId, 0))

    const second = harness()
    const ready = previewParametricCandidate(second.bus, second.ledger, edit(second.rotorId))
    if (!ready.ok) throw new Error(ready.message)
    const candidateId = String(ready.result.candidateId)
    const committed = second.bus.commit([{
      schema: 'fastlda.command/v1', type: 'component.rename', source: 'user', baseRevision: 0,
      payload: { componentId: second.rotorId, name: '其他用户编辑' },
    }], { source: 'user', baseRevision: 0 })
    // Assert
    expect(overBudget.ok).toBe(false)
    if (!overBudget.ok) expect(overBudget.code).toBe('E_REPAIR_BUDGET_EXCEEDED')
    expect(committed.ok).toBe(true)
    expect(() => finalizeParametricCandidate(second.bus, second.ledger, { candidateId })).toThrowError(/revision/)
    expect(inspectParametricCandidateWorkflow(second.bus, second.ledger, { candidateId }).ok).toBe(true)
  })
})
