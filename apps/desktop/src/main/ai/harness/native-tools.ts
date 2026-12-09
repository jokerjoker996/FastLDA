/** FastLDA 原生工具桥：主进程授权，渲染侧端口执行，禁止暴露任意 Node 能力。 */

import { randomUUID } from 'node:crypto'
import type { HarnessEventSink, HarnessToolContext, ToolDefinition, ToolExecution, ToolRegistry, ToolSchema } from '@fastlda/ai'
import type { ApprovalBroker } from './host-tools'
import { PARAMETRIC_NATIVE_DEFINITIONS } from './parametric-tool-definitions'

interface NativeDefinition extends ToolDefinition { parameters: Record<string, unknown> }
interface PendingNative { resolve(result: ToolExecution): void; timer: NodeJS.Timeout }
export interface NativeToolRegistry extends ToolRegistry { resolve(callId: string, result: unknown): boolean }

const object = (properties: Record<string, unknown> = {}, required: string[] = []): Record<string, unknown> => ({ type: 'object', additionalProperties: false, properties, required })
const targetProperties = (maxLimit: number): Record<string, unknown> => ({
  scope: { type: 'string', enum: ['targets', 'selection', 'all'], default: 'targets', description: 'targets 只读 targetIds；selection 读当前选择；all 从整机根遍历' },
  targetIds: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 128, uniqueItems: true, description: '仅 scope=targets 使用；空数组表示空结果，未知 id 单独返回' },
  depth: { type: 'integer', minimum: 0, maximum: 8, description: '从每个目标向下遍历的深度；0 仅目标自身，all 缺省 8' },
  limit: { type: 'integer', minimum: 1, maximum: maxLimit, description: '最大部件数；超出时 truncated=true' },
})
const DEFINITIONS: NativeDefinition[] = [
  ...PARAMETRIC_NATIVE_DEFINITIONS,
  { name: 'aero.get_capabilities', permission: 'R0', description: '读取 FastLDA 求解模式、当前状态和适用边界', fields: [], parameters: object() },
  { name: 'aero.get_setup', permission: 'R0', description: '读取共享计算工作区的工况、网格和曲线配置', fields: [], parameters: object() },
  { name: 'aero.propose_setup', permission: 'W1', description: '校验并更新求解配置；不修改设计文档，不自动开始计算', fields: [], parameters: object({ setup: { type: 'object' } }, ['setup']) },
  { name: 'aero.run', permission: 'W3', description: '按当前配置启动绑定设计 revision 的计算任务', fields: [], parameters: object() },
  { name: 'aero.get_progress', permission: 'R0', description: '读取当前计算阶段、运行状态和关联 revision', fields: [], parameters: object() },
  { name: 'aero.cancel', permission: 'W3', description: '取消当前计算任务', fields: [], parameters: object() },
  { name: 'aero.get_result', permission: 'R0', description: '读取最近一次计算摘要、警告、收敛和适用边界', fields: [], parameters: object() },
  { name: 'view.get_state', permission: 'R0', description: '读取选择、隐藏、隔离和相机状态', fields: [], parameters: object() },
  { name: 'view.select', permission: 'W1', description: '按真实部件 id 更新选择', fields: [], parameters: object({ componentIds: { type: 'array', items: { type: 'string' } } }, ['componentIds']) },
  { name: 'view.fit', permission: 'W1', description: '适应当前选择或整机视图', fields: [], parameters: object() },
  {
    name: 'design.get_modeling_context', permission: 'R0',
    description: '按目标子树读取真实参数、paramSources、frame、模板、链接、关系、翼型摘要、完整布局规则与核心权威校验；有界且缺数据显式标出',
    fields: [],
    parameters: object({
      ...targetProperties(128),
      include: {
        type: 'array', uniqueItems: true,
        items: { type: 'string', enum: ['params', 'frame', 'geometry', 'links', 'relations', 'airfoils', 'rules', 'templates', 'validation'] },
        description: '缺省读取全部类别；部件身份摘要始终返回',
      },
    }),
  },
  {
    name: 'geometry.measure', permission: 'R0',
    description: '在渲染侧用现有几何门面测量目标部件的局部/世界 AABB、闭合性、bodyCount、体积与拓扑；质量需显式密度，失败返回 unknown/skipped',
    fields: [],
    parameters: object({
      ...targetProperties(64),
      metrics: { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['bbox', 'topology', 'volume', 'mass'] }, description: '缺省全部测量' },
      space: { type: 'string', enum: ['local', 'world', 'both'], default: 'both' },
      densityKgPerM3: { type: 'number', exclusiveMinimum: 0, maximum: 1e9, description: '仅用于 volume×density 质量计算；缺省时 massKg/massG=null' },
    }),
  },
  { name: 'checks.run', permission: 'R0', description: '运行当前设计的只读结构检查并返回问题清单', fields: [], parameters: object() },
  { name: 'project.save', permission: 'W4', description: '通过正常保存对话框与原子写盘保存当前项目', fields: [], parameters: object() },
  { name: 'project.open', permission: 'W4', description: '通过正常打开对话框和完整校验打开项目', fields: [], parameters: object() },
  { name: 'project.export', permission: 'W4', description: '按指定格式走正常导出、回读校验与原子写盘', fields: [], parameters: object({ format: { type: 'string', enum: ['glb', 'stl', 'step', 'document-json', 'tree-json', 'components-csv'] } }, ['format']) },
]

export function createNativeTools(options: { emit: HarnessEventSink; approvals: ApprovalBroker }): NativeToolRegistry {
  const pending = new Map<string, PendingNative>()
  async function authorize(definition: NativeDefinition, args: Record<string, unknown>, context: HarnessToolContext): Promise<void> {
    if (definition.name === 'design.commit_preview' && (!context.taskGraphId || (context.mode !== 'auto' && context.mode !== 'develop'))) {
      throw new Error('AI_E_PERMISSION_DENIED: 内部预览提交仅限长程自动执行上下文')
    }
    if (context.mode === 'plan' && definition.permission !== 'R0') throw new Error('AI_E_PERMISSION_DENIED: 计划模式为强制只读')
    if (definition.permission === 'R0') return
    // 自动模式明确允许经过本地校验的建模 W1 预览与定稿；W4 文件等高风险权限仍需审批。
    if ((context.mode === 'auto' || context.mode === 'develop') && (definition.permission === 'W1' || definition.name === 'aero.propose_setup')) return
    const approved = await options.approvals.request({
      toolName: definition.name, summary: definition.description, args, context,
    })
    if (!approved) throw new Error('AI_E_PERMISSION_DENIED: 用户拒绝了这次操作')
  }
  return {
    definitions: () => DEFINITIONS.map(({ parameters: _parameters, ...definition }) => definition),
    schemas: context => DEFINITIONS.filter(definition => {
      if (definition.name === 'design.commit_preview') return false
      if (context?.mode === 'plan' && definition.permission !== 'R0') return false
      if (context?.enabledTools && !context.enabledTools.includes(definition.name)) return false
      return true
    }).map((definition): ToolSchema => ({ type: 'function', function: { name: definition.name, description: definition.description, parameters: definition.parameters } })),
    permissionOf: name => DEFINITIONS.find(definition => definition.name === name)?.permission ?? null,
    async execute(caller, name, args, context = { aiRunId: 'direct', sessionId: 'direct', mode: 'approval' }) {
      const definition = DEFINITIONS.find(item => item.name === name)
      if (!definition) return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: `未知原生工具：${name}` }
      if (caller !== 'model') return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: '原生模型工具只能由 harness 调用' }
      try {
        await authorize(definition, args, context)
        const callId = `native_${randomUUID().replace(/-/g, '').slice(0, 20)}`
        const result = await new Promise<ToolExecution>(resolve => {
          const timer = setTimeout(() => { pending.delete(callId); resolve({ ok: false, code: 'E_NATIVE_TIMEOUT', message: `${name} 等待界面执行超时` }) }, 10 * 60_000)
          pending.set(callId, { resolve, timer })
          options.emit({
            type: 'native.call', aiRunId: context.aiRunId, sessionId: context.sessionId, timestampMs: Date.now(),
            callId, toolName: name, args, status: 'running', summary: definition.description,
            ...(context.taskGraphId ? { taskGraphId: context.taskGraphId } : {}),
          })
          const signal = context.signal as AbortSignal | undefined
          signal?.addEventListener('abort', () => {
            const item = pending.get(callId)
            if (!item) return
            pending.delete(callId); clearTimeout(item.timer)
            item.resolve({ ok: false, code: 'AI_E_CANCELLED', message: '运行已取消' })
          }, { once: true })
        })
        return result
      } catch (error) {
        return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: error instanceof Error ? error.message : String(error) }
      }
    },
    resolve(callId, value) {
      const item = pending.get(callId)
      if (!item) return false
      pending.delete(callId); clearTimeout(item.timer)
      const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
      item.resolve(record.ok === false
        ? { ok: false, code: typeof record.code === 'string' ? record.code : 'E_NATIVE_FAILED', message: typeof record.message === 'string' ? record.message : '原生工具执行失败' }
        : { ok: true, result: (record.result ?? record) as Record<string, unknown> })
      return true
    },
  }
}
