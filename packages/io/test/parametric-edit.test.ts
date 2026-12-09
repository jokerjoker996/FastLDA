import { describe, expect, it } from 'vitest'
import { applyCommands } from '@fastlda/core'
import { canonicalJson } from '../src/util/canonical-json'
import { compileDesignTreeGen } from '../src/design/tree-gen-compiler'
import { compileParametricEdit, inspectParametricCandidate, PARAMETRIC_EDIT_SCHEMA } from '../src/design/parametric-edit'
import type { FastLDADocument } from '../src/design/types'

function fixture() {
  const generated = {
    schema: 'fastlda.design-tree-gen/v1',
    roots: [{
      ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' },
      params: { length: 600, width: 200, height: 100 },
      children: [{
        ref: 'rotor', type: 'rot', geometry: { templateId: 'fastlda.rot.prop' },
        params: { diameter: 300, bladeCount: 3, spinDir: 'ccw', display: 'blades' },
        frame: { position: [400, 0, 100], rotationDeg: [0, 0, 0] }, children: [],
      }],
    }],
  }
  const compiled = compileDesignTreeGen(generated, { seed: 'parametric-edit', appVersion: 'test' })
  if (!compiled.ok || !compiled.document) throw new Error('fixture 编译失败')
  return { document: compiled.document, rotorId: compiled.idMap.rotor!, bodyId: compiled.idMap.body! }
}

function edit(rotorId: string, diameter: number, expected = diameter) {
  return {
    schema: PARAMETRIC_EDIT_SCHEMA,
    baseRevision: 0,
    operation: 'set_parameters',
    items: [{ componentId: rotorId, param: 'diameter', value: diameter }],
    acceptance: [{ check: 'param_equals', componentId: rotorId, param: 'diameter', equals: expected }],
    budget: { maxRepairAttempts: 2, maxGeometryMs: 5_000 },
  }
}

function preview(base: FastLDADocument, raw: unknown) {
  const compiled = compileParametricEdit(raw)
  if (!compiled.ok) throw new Error(`输入应合法：${JSON.stringify(compiled.issues)}`)
  const result = applyCommands(base, compiled.commands, { baseRevision: base.revision })
  if (!result.ok || !result.document) throw new Error(`预览应成功：${JSON.stringify(result.error)}`)
  return { compiled, result }
}

describe('现有设计参数编辑工作流 · AAA', () => {
  it('AAA: 单命令真实改参，几何与全部保持项通过后才 ready_for_user', () => {
    // Arrange
    const { document, rotorId } = fixture()
    const before = canonicalJson(document)
    // Act
    const { compiled, result } = preview(document, edit(rotorId, 320))
    const report = inspectParametricCandidate({
      candidateId: 'cand_ok', baseDocument: document, candidateDocument: result.document!,
      edit: compiled.edit, affectedIds: result.affectedIds, diff: result.patches,
    })
    // Assert
    expect(report.status).toBe('ready_for_user')
    expect(report.validation.preserve).toBe('pass')
    expect(report.measurements[rotorId]?.tipPathRadiusMm).toBe(160)
    expect(report.commit.allowed).toBe(true)
    expect(canonicalJson(document)).toBe(before)
    expect(compiled.commands).toHaveLength(1)
    expect(compiled.commands[0]?.type).toBe('component.set_params')
  })

  it('AAA: 非目标部件或目标未声明参数漂移都被硬拒绝', () => {
    // Arrange
    const { document, rotorId, bodyId } = fixture()
    const { compiled, result } = preview(document, edit(rotorId, 320))
    // Act：模拟任何来源造成的非目标漂移，检查器必须能发现，而不是只信 affectedIds。
    result.document!.components[bodyId]!.params.length = 610
    result.document!.components[rotorId]!.params.bladeCount = 4
    const report = inspectParametricCandidate({
      candidateId: 'cand_preserve', baseDocument: document, candidateDocument: result.document!,
      edit: compiled.edit, affectedIds: result.affectedIds, diff: result.patches,
    })
    // Assert
    expect(report.status).toBe('needs_repair')
    expect(report.validation.preserve).toBe('failed')
    expect(report.issues.filter(issue => issue.code === 'E_PRESERVE_VIOLATION')).toHaveLength(2)
    expect(report.commit.allowed).toBe(false)
  })

  it('AAA: 验收值不满足时有几何证据但不可定稿', () => {
    // Arrange
    const { document, rotorId } = fixture()
    const { compiled, result } = preview(document, edit(rotorId, 320, 999))
    // Act
    const report = inspectParametricCandidate({
      candidateId: 'cand_requirement', baseDocument: document, candidateDocument: result.document!,
      edit: compiled.edit, diff: result.patches,
    })
    // Assert
    expect(report.status).toBe('needs_repair')
    expect(report.validation.geometry).toBe('pass')
    expect(report.validation.requirements).toBe('failed')
    expect(report.checks[0]?.actual).toBe(320)
    expect(report.commit.reason).toBe('HARD_CONSTRAINT_FAILED')
  })

  it('AAA: 真正 no-op 不进入用户提交，重复编辑和缺验收在预览前拒绝', () => {
    // Arrange
    const { document, rotorId } = fixture()
    document.components[rotorId]!.paramSources.diameter = { kind: 'manual' }
    const { compiled, result } = preview(document, edit(rotorId, 300))
    // Act
    const report = inspectParametricCandidate({
      candidateId: 'cand_noop', baseDocument: document, candidateDocument: result.document!,
      edit: compiled.edit, diff: result.patches,
    })
    const duplicate = compileParametricEdit({
      ...edit(rotorId, 320),
      items: [
        { componentId: rotorId, param: 'diameter', value: 320 },
        { componentId: rotorId, param: 'diameter', value: 340 },
      ],
    })
    const missingAcceptance = compileParametricEdit({ ...edit(rotorId, 320), acceptance: [] })
    // Assert
    expect(report.status).toBe('no_op')
    expect(report.commit.allowed).toBe(false)
    expect(duplicate.ok).toBe(false)
    expect(missingAcceptance.ok).toBe(false)
  })
})
