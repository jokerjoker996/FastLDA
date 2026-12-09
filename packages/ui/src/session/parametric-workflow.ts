/** 连接唯一 CommandBus 与参数候选账本；模型结果中不回传完整 shadowDocument。 */
import type { CommandResult, DesignCommand, PreviewSession } from '@fastlda/contracts'
import type { ToolExecution } from '@fastlda/ai'
import { compileParametricEdit, inspectParametricCandidate, type FastLDADocument } from '@fastlda/io'
import { CandidateWorkflowError, ParametricCandidateLedger } from './parametric-candidates'

export interface ParametricWorkflowBus {
  document(): FastLDADocument
  revision(): number
  preview(commands: DesignCommand[], opts: { source: 'ai'; baseRevision: number; label: string }): PreviewSession | CommandResult
  rejectPreview(previewId: string): unknown
}

function failure(code: string, message: string): ToolExecution {
  return { ok: false, code, message: message.slice(0, 1200) }
}

/** 在 shadowDocument 上预览并测量，候选可继续修复；正式文档和历史不变。 */
export function previewParametricCandidate(bus: ParametricWorkflowBus, ledger: ParametricCandidateLedger, raw: unknown): ToolExecution {
  const compiled = compileParametricEdit(raw)
  if (!compiled.ok) {
    return failure('AI_E_PLAN_INVALID', compiled.issues.slice(0, 8).map(item => `${item.code}@${item.path}: ${item.message}`).join(' | '))
  }
  const currentRevision = bus.revision()
  if (compiled.edit.baseRevision !== currentRevision) {
    return failure('E_REVISION_CONFLICT', `编辑基于 revision ${compiled.edit.baseRevision}，当前为 ${currentRevision}；必须重新读取上下文`)
  }
  const allowedAttempts = (compiled.edit.budget?.maxRepairAttempts ?? 2) + 1
  if (ledger.attemptCount(currentRevision) >= allowedAttempts) {
    return failure('E_REPAIR_BUDGET_EXCEEDED', `该工作流最多允许 ${allowedAttempts} 次候选预览（含初始候选）；请根据现有诊断停止或缩小任务`)
  }

  const baseDocument = bus.document()
  const session = bus.preview(compiled.commands, {
    source: 'ai', baseRevision: currentRevision, label: `参数编辑工作流（${compiled.edit.items.length} 项）`,
  })
  if ('ok' in session) return failure(session.error?.code ?? 'E_PREVIEW_FAILED', session.error?.message ?? '核心拒绝参数编辑预览')

  const candidateId = `cand_${session.id}`
  const report = inspectParametricCandidate({
    candidateId,
    baseDocument,
    candidateDocument: session.shadowDocument,
    edit: compiled.edit,
    affectedIds: session.affectedIds,
    diff: session.diff,
  })
  try {
    const { supersededPreviewIds } = ledger.add({ edit: compiled.edit, preview: session, report })
    for (const previewId of supersededPreviewIds) bus.rejectPreview(previewId)
    return { ok: true, result: { ...report, supersededPreviewIds } }
  } catch (error) {
    bus.rejectPreview(session.id)
    return failure(error instanceof CandidateWorkflowError ? error.code : 'E_CANDIDATE_FAILED', error instanceof Error ? error.message : String(error))
  }
}

/** 重读候选证据；stale/superseded 只允许诊断，不允许继续定稿。 */
export function inspectParametricCandidateWorkflow(bus: ParametricWorkflowBus, ledger: ParametricCandidateLedger, raw: unknown): ToolExecution {
  const candidateId = typeof raw === 'object' && raw !== null && typeof (raw as Record<string, unknown>).candidateId === 'string'
    ? (raw as Record<string, string>).candidateId
    : ''
  if (!candidateId) return failure('E_SCHEMA', 'candidateId 必填')
  try {
    const inspected = ledger.inspect(candidateId, bus.revision())
    const blocked = inspected.status === 'stale' || inspected.status === 'superseded'
    return { ok: true, result: {
      ...inspected,
      report: blocked
        ? { ...inspected.report, status: 'needs_repair' as const, commit: { allowed: false, reason: inspected.status === 'stale' ? 'PREVIEW_STALE' : 'CANDIDATE_SUPERSEDED' } }
        : inspected.report,
    } }
  } catch (error) {
    return failure(error instanceof CandidateWorkflowError ? error.code : 'E_CANDIDATE_FAILED', error instanceof Error ? error.message : String(error))
  }
}

/** 返回完整预览供 UI 展示；调用方必须在发回模型前移除 shadowDocument。 */
export function finalizeParametricCandidate(bus: ParametricWorkflowBus, ledger: ParametricCandidateLedger, raw: unknown): { preview: PreviewSession; intent: string } {
  const candidateId = typeof raw === 'object' && raw !== null && typeof (raw as Record<string, unknown>).candidateId === 'string'
    ? (raw as Record<string, string>).candidateId
    : ''
  if (!candidateId) throw new CandidateWorkflowError('E_SCHEMA', 'candidateId 必填')
  return ledger.finalize(candidateId, bus.revision())
}
