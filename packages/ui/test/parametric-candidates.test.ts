import { describe, expect, it } from 'vitest'
import { compileDesignTreeGen } from '@fastlda/io'
import type { PreviewSession } from '@fastlda/contracts'
import type { ParametricCandidateReport, ParametricEditInput } from '@fastlda/io'
import { CandidateWorkflowError, ParametricCandidateLedger } from '../src/session/parametric-candidates'

function edit(): ParametricEditInput {
  return {
    schema: 'fastlda.parametric-edit/v1', baseRevision: 0, operation: 'set_parameters',
    items: [{ componentId: 'rotor', param: 'diameter', value: 320 }],
    acceptance: [{ check: 'param_equals', componentId: 'rotor', param: 'diameter', equals: 320 }],
  }
}

function preview(id: string): PreviewSession {
  const compiled = compileDesignTreeGen({ schema: 'fastlda.design-tree-gen/v1', roots: [] }, { seed: id, appVersion: 'test' })
  return {
    id, baseRevision: 0, source: 'ai', label: id, commands: [], affectedIds: [], warnings: [], diff: [],
    shadowDocument: compiled.document!, createdAtMs: 0,
  }
}

function report(candidateId: string, status: ParametricCandidateReport['status'] = 'ready_for_user'): ParametricCandidateReport {
  return {
    schema: 'fastlda.parametric-candidate/v1', candidateId, operation: 'set_parameters', baseRevision: 0,
    candidateRevision: 1, status, hasDesignChange: status !== 'no_op', contentHash: 'sha256:test', affectedIds: ['rotor'],
    validation: { structure: 'pass', geometry: 'pass', requirements: 'pass', preserve: 'pass' },
    issues: [], checks: [], measurements: {}, diff: [], budget: { maxRepairAttempts: 2, maxGeometryMs: 1000 },
    commit: { allowed: status === 'ready_for_user', reason: status === 'ready_for_user' ? null : 'HARD_CONSTRAINT_FAILED' },
  }
}

describe('参数候选生命周期 · AAA', () => {
  it('AAA: 修复使旧候选 superseded，只有最新 ready 候选可定稿一次', () => {
    // Arrange
    const ledger = new ParametricCandidateLedger()
    // Act
    ledger.add({ edit: edit(), preview: preview('pv_1'), report: report('cand_1', 'needs_repair') })
    expect(() => ledger.finalize('cand_1', 0)).toThrowError(CandidateWorkflowError)
    const superseded = ledger.add({ edit: edit(), preview: preview('pv_2'), report: report('cand_2') })
    const finalized = ledger.finalize('cand_2', 0)
    // Assert
    expect(superseded.supersededPreviewIds).toEqual(['pv_1'])
    expect(ledger.inspect('cand_1', 0).status).toBe('superseded')
    expect(finalized.preview.id).toBe('pv_2')
    expect(() => ledger.finalize('cand_2', 0)).toThrowError(/不能重复/)
  })

  it('AAA: revision 前进与 no-op 都禁止定稿，未知候选不伪造成功', () => {
    // Arrange
    const ledger = new ParametricCandidateLedger()
    ledger.add({ edit: edit(), preview: preview('pv_stale'), report: report('cand_stale') })
    ledger.add({ edit: edit(), preview: preview('pv_noop'), report: report('cand_noop', 'no_op') })
    // Act + Assert
    expect(ledger.inspect('cand_stale', 1).status).toBe('stale')
    expect(() => ledger.finalize('cand_stale', 1)).toThrowError(/E_PREVIEW_STALE|revision/)
    expect(() => ledger.finalize('cand_noop', 0)).toThrowError(/没有实际设计变化/)
    expect(() => ledger.inspect('missing', 0)).toThrowError(/不存在/)
  })
})
