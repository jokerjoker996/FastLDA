import { COMMAND_TYPES as CORE_COMMAND_TYPES } from '@fastlda/core'
import { describe, expect, it } from 'vitest'
import {
  COMMAND_KEYS_V1,
  COMMAND_SPECS,
  PLAN_SCHEMA,
  createAiPolicy,
  createDefaultCommandCatalog,
  createToolRegistry,
  validatePlan,
} from '../src/index'
import type { AiPlan, DesignCommand, DesignLookupPort } from '../src/index'
import { createFakeDesign, createFakeGateway, createFakeLookup, makeComponent } from './helpers'

const CURRENT = 7

function command(type: string, payload: Record<string, unknown>): DesignCommand {
  return {
    schema: 'fastlda.command/v1',
    type,
    payload,
    source: 'ai',
    baseRevision: CURRENT,
  }
}

function validate(commands: DesignCommand[], lookup: DesignLookupPort = createFakeLookup()) {
  const plan: AiPlan = {
    schema: PLAN_SCHEMA,
    revision: CURRENT,
    intent: '验证核心与 AI 命令契约',
    commands,
  }
  return validatePlan(plan, {
    revision: CURRENT,
    reportedRevision: CURRENT,
    lookup,
    catalog: createDefaultCommandCatalog(),
    policy: createAiPolicy(),
  })
}

describe('核心—AI 命令目录 parity', () => {
  it('核心注册键、AI 白名单与 AI 摘要表的键集合完全一致', () => {
    const coreKeys = [...CORE_COMMAND_TYPES].sort()
    const catalog = createDefaultCommandCatalog()

    expect([...COMMAND_KEYS_V1].sort()).toEqual(coreKeys)
    expect([...catalog.keys()].sort()).toEqual(coreKeys)
    expect(COMMAND_SPECS.map(spec => spec.type).sort()).toEqual(coreKeys)
    expect(catalog.all().map(spec => spec.type).sort()).toEqual(coreKeys)
  })

  it('受控派生更新不开放模型直接构造网格，即使打开资产写入也拒绝', () => {
    // Arrange
    const spec = createDefaultCommandCatalog().get('component.update_derived')
    const plan: AiPlan = {
      schema: PLAN_SCHEMA, revision: CURRENT, intent: '尝试绕过真实几何重建',
      commands: [command('component.update_derived', {
        componentId: 'misc_derived', params: {},
        geometry: { templateId: 'fastlda.operation.fuse_fillet', generatorVersion: '1' },
        mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      })],
    }
    // Act
    const result = validatePlan(plan, {
      revision: CURRENT, reportedRevision: CURRENT, lookup: createFakeLookup(),
      catalog: createDefaultCommandCatalog(), policy: createAiPolicy({ allowAssetWrite: true }),
    })
    // Assert
    expect(spec).toMatchObject({ permission: 'W2', aiDefaultAllowed: false })
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.code).toBe('AI_E_PERMISSION_DENIED')
    expect(result.issues[0]?.message).toContain('design.rebuild_fairing')
  })

  it('四条补齐命令的必填、引用、正数与权限元数据对齐核心 payload', () => {
    const catalog = createDefaultCommandCatalog()
    const expected = [
      {
        type: 'component.mirror',
        requires: ['componentId'],
        positiveFields: [],
      },
      {
        type: 'component.array',
        requires: ['componentId', 'count'],
        positiveFields: ['count', 'radiusMm'],
      },
      {
        type: 'component.coaxial',
        requires: ['componentId'],
        // 核心允许非零负间距，不能把 spacingMm 声明为正值字段。
        positiveFields: [],
      },
      {
        type: 'wing.set_sections',
        requires: ['componentId', 'sections'],
        // chord 位于 sections[] 嵌套项中，不是 payload 直属正数字段。
        positiveFields: [],
      },
    ] as const

    for (const expectedSpec of expected) {
      expect(catalog.get(expectedSpec.type), expectedSpec.type).toMatchObject({
        ...expectedSpec,
        componentRefs: [{ field: 'componentId', many: false }],
        relationRefs: [],
        linkRefs: [],
        paramKeys: [],
        aiDefaultAllowed: true,
        permission: 'W1',
      })
    }
  })

  it('四条命令默认允许进入预览，且共轴负间距不被 AI 预检误拒', () => {
    const design = createFakeDesign()
    const lookup = createFakeLookup({
      ...design,
      components: [...design.components, makeComponent({ id: 'wing_000001', type: 'wing' })],
    })
    const result = validate([
      command('component.mirror', { componentId: 'rot_000001' }),
      command('component.array', { componentId: 'rot_000001', count: 4, radiusMm: 300 }),
      command('component.coaxial', { componentId: 'rot_000001', spacingMm: -120 }),
      command('wing.set_sections', {
        componentId: 'wing_000001',
        sections: [
          { stationSpan: 0, chord: 200 },
          { stationSpan: 250, chord: 160 },
        ],
      }),
    ], lookup)

    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.commands).toHaveLength(4)
    expect(result.commands[2]?.payload['spacingMm']).toBe(-120)
  })

  it('阵列 count 与 radiusMm 的非正值在 AI 预检中被拒绝', () => {
    const result = validate([
      command('component.array', { componentId: 'rot_000001', count: 0, radiusMm: 0 }),
    ])
    const messages = result.issues.map(issue => issue.message).join('\n')

    expect(result.ok).toBe(false)
    expect(messages).toContain('count 必须是大于 0')
    expect(messages).toContain('radiusMm 必须是大于 0')
  })
})

describe('design.preview_commands 工具 Schema', () => {
  it('commands 是显式数组，数组项要求 type+payload 且禁止额外属性', () => {
    const tools = createToolRegistry({
      lookup: createFakeLookup(),
      gateway: createFakeGateway(),
      catalog: createDefaultCommandCatalog(),
      policy: createAiPolicy(),
    })
    const preview = tools.schemas().find(schema => schema.function.name === 'design.preview_commands')
    if (preview === undefined) throw new Error('缺少 design.preview_commands Schema')

    const parameters = preview.function.parameters as {
      properties: Record<string, {
        type: string
        items?: {
          type: string
          additionalProperties: boolean
          properties: Record<string, unknown>
          required: string[]
        }
      }>
    }
    const commands = parameters.properties['commands']

    expect(commands?.type).toBe('array')
    expect(commands?.items).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        type: { type: 'string' },
        payload: { type: 'object', additionalProperties: true },
        rationale: { type: 'string' },
      },
      required: ['type', 'payload'],
    })
  })
})
