/** Harness 的纯数据契约。这里不出现 Electron、Node、DOM 或环境全局。 */

import type { ModelCostEstimate, ProviderParams } from '../types'

export type HarnessMode = 'plan' | 'approval' | 'auto' | 'develop'
export type HarnessEffort = ProviderParams['reasoningEffort']

export interface HarnessHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface HarnessRunOptions {
  mode: HarnessMode
  reasoningEffort?: HarnessEffort
  sessionId: string
  /** 仅由主进程协调器设置；来自渲染进程的字段一律忽略。 */
  agentId?: string
  /** 跨会话咨询链深度；只由主进程沿真实调用链传递。 */
  consultDepth?: number
  /** 缺省表示使用宿主当前启用清单；空数组表示不开放宿主工具。 */
  enabledTools?: string[]
  /** 主进程长程执行器内部身份；不进入线协议，渲染 IPC 不得自行指定。 */
  taskGraphId?: string
  /** 长程节点阶段；模型阶段允许宿主对已验收预览取得提交回执。 */
  taskPhase?: 'model' | 'tool'
}

export interface HarnessToolContext extends HarnessRunOptions {
  aiRunId: string
  signal?: unknown
}

export type HarnessEventType =
  | 'run.started'
  | 'run.completed'
  | 'run.failed'
  | 'run.cancelled'
  | 'model.started'
  | 'model.completed'
  | 'model.delta'
  | 'model.reasoning'
  | 'thought.summary'
  | 'tool.started'
  | 'tool.completed'
  | 'tool.failed'
  | 'native.call'
  | 'approval.requested'
  | 'approval.resolved'
  | 'skill.loaded'
  | 'agent.started'
  | 'agent.completed'
  | 'agent.failed'
  | 'agent.cancelled'
  | 'agent.message'
  | 'notice'

export interface HarnessRunEvent {
  type: HarnessEventType
  aiRunId: string
  sessionId?: string
  agentId?: string
  timestampMs: number
  toolName?: string
  callId?: string
  status?: 'running' | 'ok' | 'error' | 'cancelled' | 'rejected'
  message?: string
  summary?: string
  args?: Record<string, unknown>
  result?: unknown
  error?: { code: string; message: string; hint?: string }
  approvalId?: string
  latencyMs?: number
  requestedModel?: string
  actualModel?: string | null
  reasoningEffort?: HarnessEffort
  usage?: { promptTokens: number | null; completionTokens: number | null; cachedTokens: number | null }
  cost?: ModelCostEstimate
  /** 仅长程执行器内部使用；不发送到模型。 */
  taskGraphId?: string
}

export type HarnessEventSink = (event: HarnessRunEvent) => void

export function normalizeHarnessMode(value: unknown): HarnessMode {
  return value === 'plan' || value === 'auto' || value === 'develop' ? value : 'approval'
}

export function normalizeHistory(value: readonly HarnessHistoryMessage[] | undefined): HarnessHistoryMessage[] {
  if (!value) return []
  const output: HarnessHistoryMessage[] = []
  let remaining = 24_000
  for (let index = value.length - 1; index >= 0 && output.length < 16; index -= 1) {
    const item = value[index]
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') continue
    const content = item.content.trim().slice(0, 6_000)
    if (!content || remaining <= 0) continue
    const clipped = content.slice(0, remaining)
    output.unshift({ role: item.role, content: clipped })
    remaining -= clipped.length
  }
  return output
}
