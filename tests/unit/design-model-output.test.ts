import { describe, expect, it } from 'vitest'
import { modelFailureDiagnostic, structuredCandidateText } from '../../apps/desktop/src/main/ai/harness/design-model-output'

describe('长程模型结构化产物恢复 · AAA', () => {
  const tree = { schema: 'fastlda.design-tree-gen/v1', roots: [{ key: 'body', type: 'body', name: '机身', parentId: null, frame: { position: [0, 0, 0] }, params: { shape: 'ellipsoid', length: 600, width: 120, height: 100 }, geometry: { templateId: 'fastlda.body', generatorVersion: '1' } }], globals: {}, relations: [], links: [] }

  it('AAA: 直接生成树可带尾随来源，字符串内括号不会截断', () => {
    const output = structuredCandidateText(`\`\`\`json\n${JSON.stringify({ ...tree, note: '括号 { [ ] } 不影响' })}\n\`\`\`\n\n来源：https://example.com/source`)
    expect(JSON.parse(output!)).toMatchObject({ schema: 'fastlda.design-tree-gen/v1', note: '括号 { [ ] } 不影响' })
  })

  it('AAA: 只解开单个 doc.import_candidate 包裹的同类生成树', () => {
    const wrapped = JSON.stringify({ schema: 'fastlda.ai-plan/v1', revision: 0, intent: '模型原始意图', commands: [{ type: 'doc.import_candidate', payload: tree }] })
    expect(JSON.parse(structuredCandidateText(wrapped)!)).toEqual(tree)
    expect(structuredCandidateText(JSON.stringify({ schema: 'fastlda.ai-plan/v1', commands: [{ type: 'component.create', payload: {} }] }))).toBeNull()
    expect(structuredCandidateText(JSON.stringify({ schema: 'fastlda.ai-plan/v1', commands: [{ type: 'doc.import_candidate', payload: tree }, { type: 'doc.import_candidate', payload: tree }] }))).toBeNull()
  })

  it('AAA: 外层多余括号不破坏完整内层树，但不修补内层 JSON', () => {
    const malformedOuter = `{"schema":"fastlda.ai-plan/v1","commands":[{"type":"doc.import_candidate","payload":${JSON.stringify(tree)}},"rationale":"外层多了一个括号"}]`
    expect(JSON.parse(structuredCandidateText(malformedOuter)!)).toEqual(tree)
    expect(structuredCandidateText(`{"schema":"fastlda.ai-plan/v1","commands":[{"type":"doc.import_candidate","payload":${JSON.stringify(tree).slice(0, -2)}}]`)).toBeNull()
  })

  it('AAA: 普通说明、伪生成树和截断文本不进入候选', () => {
    expect(structuredCandidateText('已经生成飞机，请自行验收')).toBeNull()
    expect(structuredCandidateText('{"schema":"other.schema","roots":[]}')).toBeNull()
    expect(structuredCandidateText('{"schema":"fastlda.design-tree-gen/v1","roots":[')).toBeNull()
  })

  it('AAA: 失败诊断携带真实校验路径，不注入完整提示', () => {
    const message = modelFailureDiagnostic({
      ok: false, status: 'invalid_plan', aiRunId: 'run_test', repairAttemptsUsed: 1,
      degraded: { code: 'AI_E_PLAN_INVALID', message: '候选未通过' },
      issues: [{ code: 'E_SCHEMA', severity: 'error', message: 'commands[0].payload：缺少 candidate', refs: { param: 'candidate' } }],
    })
    expect(message).toContain('commands[0].payload')
    expect(message).toContain('缺少 candidate')
    expect(message).not.toContain('完整提示')
  })
})
