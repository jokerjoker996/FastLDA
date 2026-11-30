/**
 * AI 计划：解析与六步校验（04 §4.4 阶段 B/C；01 §5.6.1 硬约束）
 *
 * 这里覆盖的每一条都对应一个验收用例：
 * A12 引用不存在件号 → E_UNKNOWN_COMPONENT；A13 直径 -100 → E_INVALID_PARAM；
 * A26 把工具名当命令 → E_UNKNOWN_COMMAND；A30 共用同一 baseRevision / source=ai。
 */

import { describe, expect, it } from 'vitest'
import {
  PLAN_SCHEMA,
  createAiPolicy,
  extractJsonObject,
  normalizePlan,
  parsePlanFromText,
  parsePlanFromToolCall,
  requireValidPlan,
  validatePlan,
} from '../src/index'
import type { AiPlan, DesignCommand, DesignLookupPort, ParamValue } from '../src/index'
import { catalog, createFakeDesign, createFakeLookup, makeComponent } from './helpers'

const CURRENT = 7

function planWith(commands: unknown[], overrides: Partial<AiPlan> = {}): AiPlan {
  return {
    schema: PLAN_SCHEMA,
    revision: CURRENT,
    intent: '测试意图',
    commands: commands as DesignCommand[],
    ...overrides,
  }
}

function ctx(lookup: DesignLookupPort = createFakeLookup()) {
  return {
    revision: CURRENT,
    reportedRevision: CURRENT,
    lookup,
    catalog,
    policy: createAiPolicy(),
  }
}

describe('JSON 计划解析', () => {
  it('从围栏代码块与说明文字中抽出平衡的 JSON 对象', () => {
    const text = '好的，计划如下：\n```json\n{"schema":"fastlda.ai-plan/v1","revision":7,"intent":"改直径",'
      + '"commands":[{"type":"component.set_param","payload":{"componentId":"rot_000001","param":"diameter","value":900}}]}\n```\n完成。'
    const parsed = parsePlanFromText(text, CURRENT)
    expect(parsed.plan.commands).toHaveLength(1)
    expect(parsed.plan.commands[0]?.type).toBe('component.set_param')
    expect(parsed.plan.revision).toBe(CURRENT)
    expect(parsed.reportedRevision).toBe(7)
  })

  it('extractJsonObject 忽略字符串里的花括号', () => {
    const json = extractJsonObject('前缀 {"a":"}{","b":{"c":1}} 后缀')
    expect(json).toBe('{"a":"}{","b":{"c":1}}')
    expect(extractJsonObject('没有 JSON')).toBeNull()
  })

  it('规范化会删除 id/transactionId/createdAtMs，并强制 source/baseRevision', () => {
    const parsed = normalizePlan(
      {
        schema: PLAN_SCHEMA,
        revision: CURRENT,
        intent: '改直径',
        commands: [
          {
            type: 'component.set_param',
            payload: { componentId: 'rot_000001', param: 'diameter', value: 900 },
            id: 'cmd_hacked',
            transactionId: 'tx_hacked',
            createdAtMs: 1,
            source: 'user',
          },
        ],
      },
      CURRENT,
    )

    const command = parsed.plan.commands[0]
    expect(command?.id).toBeUndefined()
    expect(command?.transactionId).toBeUndefined()
    expect(command?.createdAtMs).toBeUndefined()
    expect(command?.source).toBe('ai')
    expect(command?.baseRevision).toBe(CURRENT)
    expect(parsed.strippedFields.length).toBe(3)
  })

  it('缺 revision/intent/commands 一律拒绝', () => {
    expect(() => normalizePlan({ schema: PLAN_SCHEMA, intent: 'x', commands: [] }, CURRENT)).toThrow(/revision/)
    expect(() => normalizePlan({ schema: PLAN_SCHEMA, revision: 1, commands: [] }, CURRENT)).toThrow(/intent/)
    expect(() => normalizePlan({ schema: PLAN_SCHEMA, revision: 1, intent: 'x' }, CURRENT)).toThrow(/commands/)
  })

  it('工具通道：design.preview_commands 的参数直接承载计划', () => {
    const parsed = parsePlanFromToolCall(
      'design.preview_commands',
      JSON.stringify({
        intent: '把两个旋翼改成共轴',
        commands: [{ type: 'relation.upsert', payload: { kind: 'coaxial', memberIds: ['rot_000001', 'rot_000002'], rule: { spacingMm: 260 } } }],
      }),
      CURRENT,
    )
    expect(parsed?.plan.commands).toHaveLength(1)
    expect(parsed?.plan.intent).toContain('共轴')

    // 只读工具不产生计划
    expect(parsePlanFromToolCall('design.get_state', '{}', CURRENT)).toBeNull()
  })
})

describe('计划校验（六步）', () => {
  it('合法计划通过，并保留 source=ai / 同一 baseRevision', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.set_param', payload: { componentId: 'rot_000001', param: 'diameter', value: 900 }, source: 'ai', baseRevision: CURRENT }]),
      ctx(),
    )
    expect(result.ok).toBe(true)
    expect(result.commands).toHaveLength(1)
    expect(result.commands[0]?.source).toBe('ai')
    expect(result.commands[0]?.baseRevision).toBe(CURRENT)
  })

  it('A26：design.* 工具名当作命令 → E_UNKNOWN_COMMAND', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'design.preview_commands', payload: {}, source: 'ai', baseRevision: CURRENT }]),
      ctx(),
    )
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.code).toBe('E_UNKNOWN_COMMAND')
    expect(result.issues[0]?.message).toContain('工具')
  })

  it('未注册命令 → E_UNKNOWN_COMMAND', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.explode', payload: {}, source: 'ai', baseRevision: CURRENT }]),
      ctx(),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('E_UNKNOWN_COMMAND')
  })

  it('A12：引用不存在的部件 → E_UNKNOWN_COMPONENT 且带 refs.componentId', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.set_param', payload: { componentId: 'rot_99', param: 'diameter', value: 900 }, source: 'ai', baseRevision: CURRENT }]),
      ctx(),
    )
    expect(result.ok).toBe(false)
    const issue = result.issues.find((item) => item.code === 'E_UNKNOWN_COMPONENT')
    expect(issue?.refs?.componentId).toBe('rot_99')
    expect(result.commands).toEqual([])
  })

  it('A13：直径 -100 → E_INVALID_PARAM', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.set_param', payload: { componentId: 'rot_000001', param: 'diameter', value: -100 }, source: 'ai', baseRevision: CURRENT }]),
      ctx(),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('E_INVALID_PARAM')
  })

  it('版本不一致 → 拒绝并要求重读上下文（不自行改写 baseRevision）', () => {
    const result = validatePlan(planWith([]), { ...ctx(), reportedRevision: 3 })
    expect(result.ok).toBe(false)
    expect(result.mustRereadContext).toBe(true)
    expect(result.issues[0]?.message).toContain('不得自行改写 baseRevision')
  })

  it('relation.upsert mirror 成员数不为 2 → E_RELATION_MEMBER_MISSING', () => {
    const result = validatePlan(
      planWith([
        {
          schema: 'fastlda.command/v1',
          type: 'relation.upsert',
          payload: { kind: 'mirror', memberIds: ['rot_000001', 'rot_000002'], rule: { plane: 'yz' } },
          source: 'ai',
          baseRevision: CURRENT,
        },
        {
          schema: 'fastlda.command/v1',
          type: 'relation.upsert',
          payload: { kind: 'mirror', memberIds: ['rot_000001', 'rot_000002', 'arm_000001'], rule: { plane: 'yz' } },
          source: 'ai',
          baseRevision: CURRENT,
        },
      ]),
      ctx(),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('E_RELATION_MEMBER_MISSING')
  })

  it('component.delete 必须显式 cascade', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.delete', payload: { componentIds: ['rot_000001'] }, source: 'ai', baseRevision: CURRENT }]),
      ctx(),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('E_SCHEMA')
  })

  it('W3 命令（asset.*）默认禁止', () => {
    const result = validatePlan(
      planWith([
        {
          schema: 'fastlda.command/v1',
          type: 'asset.replace_component_asset',
          payload: { componentId: 'rot_000001', assetId: 'ast_1' },
          source: 'ai',
          baseRevision: CURRENT,
        },
      ]),
      ctx(),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('AI_E_PERMISSION_DENIED')
  })

  it('超过单计划命令上限 → AI_E_PLAN_INVALID', () => {
    const command = {
      schema: 'fastlda.command/v1' as const,
      type: 'component.rename',
      payload: { componentId: 'rot_000001', name: 'x' },
      source: 'ai' as const,
      baseRevision: CURRENT,
    }
    const result = validatePlan(planWith([command, command]), { ...ctx(), policy: createAiPolicy({ maxCommandsPerPlan: 1 }) })
    expect(result.issues.map((issue) => issue.code)).toContain('AI_E_PLAN_INVALID')
  })

  it('受 link 控制的参数需要 force:true', () => {
    const design = createFakeDesign({
      components: [
        makeComponent({
          id: 'rot_000001',
          type: 'rot',
          params: { diameter: 800 },
          paramSources: { diameter: 'link' },
        }),
      ],
    })
    const lookup = createFakeLookup(design)
    const withoutForce = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.set_param', payload: { componentId: 'rot_000001', param: 'diameter', value: 900 }, source: 'ai', baseRevision: CURRENT }]),
      ctx(lookup),
    )
    expect(withoutForce.issues.map((issue) => issue.code)).toContain('E_INVALID_PARAM')
    expect(withoutForce.issues[0]?.message).toContain('force')

    const withForce = validatePlan(
      planWith([
        {
          schema: 'fastlda.command/v1',
          type: 'component.set_param',
          payload: { componentId: 'rot_000001', param: 'diameter', value: 900, force: true },
          source: 'ai',
          baseRevision: CURRENT,
        },
      ]),
      ctx(lookup),
    )
    expect(withForce.ok).toBe(true)
  })

  it('参数范围由注入的 ParamRangePort 决定（AI 不硬编码数值）', () => {
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'component.set_param', payload: { componentId: 'rot_000001', param: 'diameter', value: 2000 }, source: 'ai', baseRevision: CURRENT }]),
      {
        ...ctx(),
        ranges: {
          getRange: (type, param) => (type === 'rot' && param === 'diameter' ? { min: 100, max: 1000 } : null),
        },
      },
    )
    expect(result.issues.map((issue) => issue.code)).toContain('E_INVALID_PARAM')
    expect(result.issues[0]?.message).toContain('1000')
  })

  it('翼面：sections → template 需要 confirmDiscardEdits', () => {
    const design = createFakeDesign({
      components: [
        makeComponent({
          id: 'wing_000001',
          type: 'wing',
          role: 'main_wing',
          // sections 是对象数组，ParamValue 只覆盖标量/数值数组 → 测试里显式放宽（真实文档由 contracts 校验）
          params: {
            wingMode: 'sections',
            airfoilId: 'af_1',
            sections: [{ sid: 'sec_1', stationSpan: 0, chord: 200 }] as unknown as ParamValue,
          },
        }),
      ],
    })
    const lookup = createFakeLookup(design)
    const result = validatePlan(
      planWith([{ schema: 'fastlda.command/v1', type: 'wing.set_mode', payload: { componentId: 'wing_000001', mode: 'template' }, source: 'ai', baseRevision: CURRENT }]),
      ctx(lookup),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('E_WING_MODE_CONFIRM')
  })

  it('同一事务内引用自建部件被拒绝（clientId 未定案）', () => {
    const result = validatePlan(
      planWith([
        {
          schema: 'fastlda.command/v1',
          type: 'component.create',
          payload: { type: 'rot', parentId: 'arm_000001', clientId: 'new_rot' },
          source: 'ai',
          baseRevision: CURRENT,
        },
        {
          schema: 'fastlda.command/v1',
          type: 'component.set_param',
          payload: { componentId: 'new_rot', param: 'diameter', value: 800 },
          source: 'ai',
          baseRevision: CURRENT,
        },
      ]),
      ctx(),
    )
    expect(result.issues.map((issue) => issue.code)).toContain('AI_E_VALIDATION_FAILED')
  })

  it('AAA: 自定义截面对象数组可进入预览，但嵌套非法数值仍被拒绝', () => {
    // Arrange
    const sections = [0, 0.5, 1].map(station => ({ station, width: 120, height: 80, family: 'custom', customLoop: [[-60, -40], [60, -40], [60, 40], [-60, 40]] }))
    const command = { type: 'component.set_params', payload: { items: [{ componentId: 'rot_000001', param: 'sections', value: sections }] } }
    // Act
    const valid = validatePlan(planWith([command]), ctx())
    const invalidCommand = { ...command, payload: { items: [{ componentId: 'rot_000001', param: 'sections', value: [{ customLoop: [[0, Number.NaN]] }] }] } }
    const invalid = validatePlan(planWith([invalidCommand]), ctx())
    // Assert
    expect(valid.ok).toBe(true)
    expect(valid.commands).toHaveLength(1)
    expect(invalid.ok).toBe(false)
    expect(invalid.issues.map(issue => issue.code)).toContain('E_INVALID_PARAM')
  })

  it('requireValidPlan 在失败时抛错（含第一条错误码）', () => {
    expect(() =>
      requireValidPlan(
        planWith([{ schema: 'fastlda.command/v1', type: 'design.get_state', payload: {}, source: 'ai', baseRevision: CURRENT }]),
        ctx(),
      ),
    ).toThrow(/E_UNKNOWN_COMMAND/)
  })
})
