import { randomUUID } from 'node:crypto'
import type { HarnessEventSink } from '@fastlda/ai'
import type { ApprovalBroker, ApprovalRequest } from './host-tools'

interface PendingApproval {
  request: ApprovalRequest
  resolve(approved: boolean): void
  timer: NodeJS.Timeout
  abort?: () => void
}

function visibleArgs(args: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(args, (key, value) => /secret|token|api[-_]?key|authorization/i.test(key) ? '[已隐藏]' : value)) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function createApprovalBroker(emit: HarnessEventSink): ApprovalBroker & {
  resolve(approvalId: string, approved: boolean): boolean
  dispose(): void
} {
  const pending = new Map<string, PendingApproval>()
  const settle = (approvalId: string, approved: boolean): boolean => {
    const item = pending.get(approvalId)
    if (!item) return false
    pending.delete(approvalId)
    clearTimeout(item.timer)
    const signal = item.request.context.signal as AbortSignal | undefined
    if (item.abort) signal?.removeEventListener('abort', item.abort)
    emit({
      type: 'approval.resolved', aiRunId: item.request.context.aiRunId, sessionId: item.request.context.sessionId,
      timestampMs: Date.now(), approvalId, toolName: item.request.toolName,
      status: approved ? 'ok' : 'rejected', message: approved ? '已批准' : '已拒绝',
    })
    item.resolve(approved)
    return true
  }
  return {
    request(input) {
      const approvalId = `approval_${randomUUID().replace(/-/g, '').slice(0, 20)}`
      const args = visibleArgs(input.args)
      return new Promise<boolean>(resolve => {
        const signal = input.context.signal as AbortSignal | undefined
        const timer = setTimeout(() => settle(approvalId, false), 5 * 60_000)
        const abort = (): void => { settle(approvalId, false) }
        pending.set(approvalId, { request: { ...input, approvalId, args }, resolve, timer, abort })
        if (signal?.aborted) { settle(approvalId, false); return }
        signal?.addEventListener('abort', abort, { once: true })
        emit({
          type: 'approval.requested', aiRunId: input.context.aiRunId, sessionId: input.context.sessionId,
          timestampMs: Date.now(), approvalId, toolName: input.toolName, summary: input.summary, args, status: 'running',
        })
      })
    },
    resolve: settle,
    dispose() { for (const id of [...pending.keys()]) settle(id, false) },
  }
}
