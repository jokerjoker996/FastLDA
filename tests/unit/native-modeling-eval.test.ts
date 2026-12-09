import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cloneDocument, createEmptyDocument } from '@fastlda/core'
import { compileDesignTreeGen } from '@fastlda/io'
import {
  evaluateNativeCandidateDocument,
  evaluateNativeModelingTask,
  summarizeNativeModelingResults,
  NATIVE_EVAL_MANIFEST_SCHEMA,
  type NativeModelingManifest,
  type NativeModelingTask,
} from '../../tools/fastlda-native-eval'

function emptyDocument() {
  return createEmptyDocument({
    documentId: 'doc_00000000000000000000000009',
    name: 'runner 自测',
    createdAtMs: 0,
    appVersion: 'native-eval-test',
  })
}

function task(partial: Partial<NativeModelingTask>): NativeModelingTask {
  return {
    id: 'T01',
    group: 'A',
    title: 'runner 自测任务',
    kind: 'edit',
    initial: 'memory',
    steps: [],
    ...partial,
  }
}

const emptyTemplateStep = {
  op: 'commands' as const,
  commands: [{ type: 'doc.init_from_template', payload: { templateId: 'empty' } }],
}

describe('无窗口原生建模 runner 防误判', () => {
  it('create/edit 中发生 no-op 不算成功，显式 noop 才验证不变契约', () => {
    const unexpectedNoop = evaluateNativeModelingTask(task({ steps: [emptyTemplateStep] }), emptyDocument())
    expect(unexpectedNoop.status).toBe('failed')
    expect(unexpectedNoop.failures.some(failure => failure.code === 'E_UNEXPECTED_NOOP')).toBe(true)

    const expectedNoop = evaluateNativeModelingTask(task({ kind: 'noop', steps: [emptyTemplateStep] }), emptyDocument())
    expect(expectedNoop.status).toBe('passed')
    expect(expectedNoop.revision).toBe(0)
    expect(expectedNoop.final.historyLength).toBe(0)
  })

  it('expectedError 命中真实错误且文档不变时不计失败', () => {
    const expected = evaluateNativeModelingTask(task({
      kind: 'expectedError',
      expectedError: { code: 'E_UNKNOWN_COMPONENT' },
      steps: [{
        op: 'commands',
        commands: [{
          type: 'component.set_param',
          payload: { componentId: 'rot_00000000000000000000000099', param: 'diameter', value: 300 },
        }],
      }],
    }), emptyDocument())
    expect(expected.status).toBe('passed')
    expect(expected.errorCode).toBe('E_UNKNOWN_COMPONENT')
    expect(expected.failures).toEqual([])

    const missing = evaluateNativeModelingTask(task({
      kind: 'expectedError',
      expectedError: { code: 'E_INVALID_PARAM' },
      steps: [emptyTemplateStep],
    }), emptyDocument())
    expect(missing.status).toBe('failed')
    expect(missing.failures.some(failure => failure.code === 'E_EXPECTED_ERROR_MISSING')).toBe(true)
  })

  it('未知原生检查明确失败，绝不默认通过', () => {
    const result = evaluateNativeModelingTask(task({
      kind: 'noop',
      steps: [emptyTemplateStep],
      nativeChecks: [{ check: 'future_unimplemented_check' }],
    }), emptyDocument())
    expect(result.status).toBe('failed')
    expect(result.nativeChecks).toHaveLength(1)
    expect(result.nativeChecks[0]?.status).toBe('failed')
    expect(result.nativeChecks[0]?.message).toContain('不默认通过')
  })

  it('汇总分母保留失败与跳过，skipped 不并入通过', () => {
    const passed = evaluateNativeModelingTask(task({
      id: 'P1', group: 'D', kind: 'expectedError', expectedError: { code: 'E_UNKNOWN_COMPONENT' },
      steps: [{
        op: 'commands',
        commands: [{ type: 'component.delete', payload: { componentIds: ['rot_00000000000000000000000099'] } }],
      }],
    }), emptyDocument())
    const failed = evaluateNativeModelingTask(task({ id: 'F1', group: 'B', steps: [emptyTemplateStep] }), emptyDocument())
    const skipped = evaluateNativeModelingTask(task({
      id: 'S1', group: 'F', kind: 'skip', skipReason: '自测显式跳过，不代表通过',
    }), emptyDocument())
    const summary = summarizeNativeModelingResults([passed, failed, skipped])
    expect(summary).toMatchObject({ total: 3, denominator: 3, executed: 2, passed: 1, failed: 1, skipped: 1 })
    expect(summary.passed + summary.failed + summary.skipped).toBe(summary.denominator)
    expect(summary.passRateAll).toBe(1 / 3)
    expect(summary.passRateExecuted).toBe(1 / 2)
  })

  it('undo 通过真实历史路径恢复内容且 revision 不倒退', () => {
    const result = evaluateNativeModelingTask(task({
      kind: 'undo',
      steps: [
        {
          op: 'commands',
          commands: [{
            type: 'component.create',
            payload: {
              type: 'rot', parentId: null, clientId: 'rotor', name: '撤销自测旋翼', frame: {},
              params: { diameter: 320, bladeCount: 2 },
              geometry: { templateId: 'std.rotor.paddle', generatorVersion: '1' },
            },
          }],
        },
        { op: 'undo' },
      ],
      acceptance: [{ check: 'component_count', equals: 0 }],
      nativeChecks: [{ check: 'revision_delta', equals: 2 }],
    }), emptyDocument())
    expect(result.status).toBe('passed')
    expect(result.revision).toBe(2)
    expect(result.steps[1]?.restoredContent).toBe(true)
  })

  it('外部模型候选复用同一验收器，空候选不会误判通过', () => {
    const candidate = compileDesignTreeGen({
      schema: 'fastlda.design-tree-gen/v1',
      roots: [{ ref: 'body', type: 'body', geometry: { templateId: 'fastlda.body' }, params: { length: 600 } }],
    }, { seed: 'candidate-eval', appVersion: 'test' }).document!
    candidate.revision = 1
    const accepted = evaluateNativeCandidateDocument(task({ acceptance: [{ check: 'component_count', equals: 1 }] }), emptyDocument(), candidate, {}, 1)
    const rejected = evaluateNativeCandidateDocument(task({ acceptance: [{ check: 'component_count', equals: 1 }] }), emptyDocument(), emptyDocument(), {}, 0)
    expect(accepted.ok).toBe(true)
    expect(accepted.validation.geometryStatus).toBe('pass')
    expect(rejected.ok).toBe(false)
    expect(rejected.failures.some(failure => failure.code === 'E_UNEXPECTED_NOOP')).toBe(true)
  })

  it('连续两次编辑只在最终提交后验收 revision_delta=2', () => {
    const compiled = compileDesignTreeGen({
      schema: 'fastlda.design-tree-gen/v1',
      roots: [{ ref: 'rotor', type: 'rot', geometry: { templateId: 'fastlda.rot.prop' }, params: { diameter: 320, bladeCount: 2 } }],
    }, { seed: 'two-edits', appVersion: 'test' })
    const initial = compiled.document!
    initial.revision = 1
    const final = cloneDocument(initial)
    const rotorId = compiled.idMap.rotor!
    final.components[rotorId]!.params.diameter = 300
    final.components[rotorId]!.params.bladeCount = 3
    final.revision = 3
    const result = evaluateNativeCandidateDocument(task({
      acceptance: [
        { check: 'param_equals', ref: rotorId, param: 'diameter', equals: 300 },
        { check: 'param_equals', ref: rotorId, param: 'bladeCount', equals: 3 },
      ],
      nativeChecks: [{ check: 'revision_delta', equals: 2 }],
    }), initial, final, {}, 2)
    expect(result.ok).toBe(true)
    expect(result.nativeChecks.every(check => check.status === 'passed')).toBe(true)
  })
})

describe('版本化原生建模 fixture', () => {
  it('首批恰好 24 项、A–F 各 4 项，C 组核心操作不经过 AI', () => {
    const manifest = JSON.parse(readFileSync(new URL('../fixtures/native-modeling/manifest.json', import.meta.url), 'utf8')) as NativeModelingManifest
    expect(manifest.schema).toBe(NATIVE_EVAL_MANIFEST_SCHEMA)
    expect(manifest.version).toBe(1)
    expect(manifest.tasks).toHaveLength(24)
    expect(new Set(manifest.tasks.map(item => item.id)).size).toBe(24)
    for (const group of ['A', 'B', 'C', 'D', 'E', 'F']) {
      expect(manifest.tasks.filter(item => item.group === group)).toHaveLength(4)
    }
    expect(manifest.tasks.find(item => item.id === 'C01')?.steps?.[0]?.commands?.[0]?.type).toBe('component.mirror')
    expect(manifest.tasks.find(item => item.id === 'C02')?.steps?.[0]?.commands?.[0]?.type).toBe('component.array')
    expect(manifest.tasks.find(item => item.id === 'C03')?.steps?.[0]?.commands?.[0]?.type).toBe('component.coaxial')
    const recovery = manifest.tasks.find(item => item.id === 'F04')
    expect(recovery?.kind).toBe('skip')
    expect(recovery?.skipReason).toContain('不能声称进程恢复通过')
  })
})
