import type { AiAgentState, AiRunEvent, UiCommand } from '../ports'

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function commands(value: unknown): UiCommand[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: UiCommand[] = []
  for (const item of value) {
    const entry = record(item)
    if (!entry || typeof entry.type !== 'string') return undefined
    result.push({ type: entry.type, payload: record(entry.payload) ?? {} })
  }
  return result
}

/** 子智能体事件的唯一归约入口；网络载荷不直接进入组件状态。 */
export function reduceAgentEvent(previous: AiAgentState | undefined, event: AiRunEvent): AiAgentState | null {
  const id = event.agentId
  if (!id || !event.type.startsWith('agent.')) return null
  if (event.type === 'agent.message') {
    if (!previous) return null
    const message = record(event.result)
    const body = typeof message?.body === 'string' ? message.body.slice(0, 4000) : ''
    if (!body) return previous
    const from = typeof message?.from === 'string' ? message.from : 'agent'
    const to = typeof message?.to === 'string' ? message.to : '*'
    return { ...previous, messages: [...(previous.messages ?? []), `${from} → ${to}：${body}`].slice(-20) }
  }
  const source = record(event.result)
  if (!source || source.id !== id) return previous ?? null
  const role = source.role === 'modeling' || source.role === 'solver' || source.role === 'analysis' ? source.role : previous?.role
  const status = source.status === 'queued' || source.status === 'running' || source.status === 'completed' || source.status === 'failed' || source.status === 'cancelled' ? source.status : previous?.status
  if (!role || !status) return null
  const parsedCommands = commands(source.commands)
  return {
    id, role, status,
    task: typeof source.task === 'string' ? source.task.slice(0, 4000) : previous?.task ?? '',
    result: typeof source.result === 'string' ? source.result.slice(0, 8000) : previous?.result ?? '',
    error: typeof source.error === 'string' ? source.error.slice(0, 1000) : null,
    ...(typeof source.baseRevision === 'number' ? { baseRevision: source.baseRevision } : {}),
    ...(parsedCommands ? { commands: parsedCommands } : {}),
    ...(previous?.messages ? { messages: previous.messages } : {}),
  }
}
