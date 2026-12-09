import type { ToolDefinition } from '@fastlda/ai'

export interface ParametricNativeDefinition extends ToolDefinition {
  parameters: Record<string, unknown>
}

const object = (properties: Record<string, unknown> = {}, required: string[] = []): Record<string, unknown> => ({
  type: 'object', additionalProperties: false, properties, required,
})
const stringArray = { type: 'array', items: { type: 'string', minLength: 1 } }

export const PARAMETRIC_NATIVE_DEFINITIONS: ParametricNativeDefinition[] = [
  {
    name: 'design.commit_preview',
    permission: 'W1',
    description: '仅限长程执行器内部：应用已校验预览并返回真实 revision；不向普通模型调用开放',
    fields: [],
    parameters: object({
      previewId: { type: 'string', minLength: 1 },
      candidateText: { type: 'string', maxLength: 1_500_000 },
      commands: { type: 'array', maxItems: 64 },
      baseRevision: { type: 'integer', minimum: 0 },
      intent: { type: 'string', maxLength: 2000 },
    }),
  },
  {
    name: 'design.fuse_fillet',
    permission: 'W1',
    description: '对两个解析部件执行并集与接合边圆角，返回真实几何预览；不自动提交',
    fields: [],
    parameters: object({
      sourceA: { type: 'string', minLength: 1, description: '第一个源部件 ID' },
      sourceB: { type: 'string', minLength: 1, description: '第二个源部件 ID，必须不同于 sourceA' },
      radius: {
        anyOf: [
          { type: 'number', exclusiveMinimum: 0, maximum: 10000 },
          object({ start: { type: 'number', exclusiveMinimum: 0, maximum: 10000 }, end: { type: 'number', exclusiveMinimum: 0, maximum: 10000 }, required: ['start', 'end'] }),
        ],
        default: 5,
      },
      edgePolicy: { type: 'string', enum: ['junction', 'all_supported'], default: 'junction' },
      sourcePolicy: { type: 'string', enum: ['consume', 'preserve'], default: 'consume' },
      name: { type: 'string', maxLength: 200 },
    }, ['sourceA', 'sourceB']),
  },
  {
    name: 'design.rebuild_fairing',
    permission: 'W1',
    description: '按配方重建一个已存在的两两光顺融合部件；保留派生 ID、父级与引用。先验证候选再提交，失败保留旧网格；自动模式不逐项询问',
    fields: [],
    parameters: object({ componentId: { type: 'string', minLength: 1, description: '光顺融合派生部件 ID' } }, ['componentId']),
  },
  {
    name: 'design.preview_parametric_edit',
    permission: 'W1',
    description: '在 shadowDocument 上执行一次参数编辑，并返回结构、几何、需求和非目标保持证据；不提交正式设计',
    fields: [],
    parameters: object({
      schema: { type: 'string', const: 'fastlda.parametric-edit/v1' },
      baseRevision: { type: 'integer', minimum: 0, description: 'design.get_modeling_context 返回的当前 revision' },
      operation: { type: 'string', const: 'set_parameters' },
      items: {
        type: 'array', minItems: 1, maxItems: 32,
        items: object({
          componentId: { type: 'string', minLength: 1 },
          param: { type: 'string', minLength: 1 },
          value: { description: '符合目标模板参数类型的有限值' },
        }, ['componentId', 'param', 'value']),
      },
      acceptance: {
        type: 'array', minItems: 1, maxItems: 16,
        items: {
          type: 'object', additionalProperties: true, required: ['check'],
          properties: {
            check: { type: 'string', minLength: 1 },
            componentId: { type: 'string', minLength: 1 },
            ref: { type: 'string', minLength: 1 },
            param: { type: 'string', minLength: 1 },
            equals: {},
            min: { type: 'number' },
            max: { type: 'number' },
            minGapMm: { type: 'number', minimum: 0 },
            tolerance: { type: 'number', minimum: 0 },
          },
        },
      },
      preserve: object({
        componentIds: stringArray,
        relationIds: stringArray,
        airfoilIds: stringArray,
      }),
      budget: object({
        maxRepairAttempts: { type: 'integer', minimum: 0, maximum: 3 },
        maxGeometryMs: { type: 'number', minimum: 100, maximum: 30000 },
      }),
    }, ['schema', 'baseRevision', 'operation', 'items', 'acceptance']),
  },
  {
    name: 'design.inspect_candidate',
    permission: 'R0',
    description: '重读一个参数候选的证据与生命周期状态；stale 或被取代候选只能诊断，不能定稿',
    fields: [],
    parameters: object({ candidateId: { type: 'string', minLength: 1 } }, ['candidateId']),
  },
  {
    name: 'design.finalize_candidate',
    permission: 'W1',
    description: '把已通过全部硬检查的候选交给用户预览；自动模式可应用已校验候选，审批模式由用户接受',
    fields: [],
    parameters: object({ candidateId: { type: 'string', minLength: 1 } }, ['candidateId']),
  },
]
