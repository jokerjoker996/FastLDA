import type { AiActivity } from '../ports'

const labels: Record<string, string> = {
  'design.get_modeling_context': '读取建模上下文',
  'geometry.measure': '测量真实几何',
  'design.preview_commands': '生成原生命令预览',
  'design.preview_parametric_edit': '生成参数编辑候选',
  'design.fuse_fillet': '两部件并集圆角',
  'design.rebuild_fairing': '按源参数重建光顺融合',
  'design.task_start': '启动长程建模任务',
  'design.task_resume': '恢复长程建模任务',
  'design.task_revise': '返修长程任务节点',
  'design.task_status': '读取长程任务状态',
  'design.task_cancel': '取消长程建模任务',
  'design.commit_preview': '应用已校验候选',
  'design.inspect_candidate': '检查候选几何与保持项',
  'design.finalize_candidate': '定稿候选并等待用户确认',
  'design.get_state': '读取设计状态',
  'design.get_selection': '读取当前选择',
  'design.list_parts': '读取部件列表',
  'design.query_spatial': '查询空间位置',
  'design.get_available_rules': '读取可用布局规则',
  'design.validate': '校验当前设计',
  'design.reject_preview': '丢弃未接受预览',
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) } catch { return String(value) }
}

/** 只保留建模操作的有限输入/结果；敏感键永不进入活动卡片。 */
export function modelingActivityDetail(value: unknown): string {
  const clean = (input: unknown, depth: number): unknown => {
    if (typeof input === 'string') return input.slice(0, 300)
    if (typeof input !== 'object' || input === null || depth > 4) return input
    if (Array.isArray(input)) return input.slice(0, 12).map(item => clean(item, depth + 1))
    return Object.fromEntries(Object.entries(input as Record<string, unknown>)
      .filter(([key]) => !/(?:secret|api[_-]?key|token|authorization|password)/i.test(key))
      .slice(0, 30).map(([key, item]) => [key, clean(item, depth + 1)]))
  }
  return text(clean(value, 0)).slice(0, 1800)
}

export function modelingOperationSummary(toolName: string, args: Record<string, unknown>, result?: unknown): string {
  const base = labels[toolName] ?? `执行建模操作 ${toolName}`
  const items = Array.isArray(args.items) ? args.items as Record<string, unknown>[] : []
  const commands = Array.isArray(args.commands) ? args.commands as Record<string, unknown>[] : []
  const target = toolName === 'design.fuse_fillet' ? `${String(args.sourceA ?? '')} + ${String(args.sourceB ?? '')}`
    : typeof args.componentId === 'string' ? args.componentId
      : typeof items[0]?.componentId === 'string' ? items[0].componentId : null
  const changes = toolName === 'design.fuse_fillet' ? args.radius : items[0]?.set ?? items[0]?.params
  const detail = target ? ` · ${target}` : commands.length ? ` · ${commands.length} 条命令` : ''
  const changeText = changes ? ` · ${modelingActivityDetail(changes)}` : ''
  if (result === undefined) return `${base}${detail}${changeText}`
  const failed = typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === false
  return `${base}${detail}${changeText} · ${failed ? '失败' : '完成'}`
}

export function isModelingActivity(activity: AiActivity): boolean {
  return activity.type === 'native.call' || activity.type === 'native.completed'
}
