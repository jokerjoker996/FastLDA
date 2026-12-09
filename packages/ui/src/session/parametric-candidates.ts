/** 参数候选生命周期：只管理预览，不提交正式文档。 */
import type { PreviewSession } from '@fastlda/contracts'
import type { ParametricCandidateReport, ParametricEditInput } from '@fastlda/io'

export class CandidateWorkflowError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'CandidateWorkflowError'
  }
}

interface CandidateRecord {
  edit: ParametricEditInput
  report: ParametricCandidateReport
  preview: PreviewSession
  state: 'active' | 'superseded' | 'finalized'
}

export interface CandidateInspection {
  candidateId: string
  status: 'active' | 'superseded' | 'finalized' | 'stale'
  report: ParametricCandidateReport
}

/** 进程内候选账本；同一 baseRevision 只保留一个活动候选，正式提交仍走 CommandBus。 */
export class ParametricCandidateLedger {
  private readonly records = new Map<string, CandidateRecord>()

  add(input: { edit: ParametricEditInput; preview: PreviewSession; report: ParametricCandidateReport }): { supersededPreviewIds: string[] } {
    const { edit, preview, report } = input
    if (preview.baseRevision !== edit.baseRevision || report.baseRevision !== edit.baseRevision) {
      throw new CandidateWorkflowError('E_REVISION_CONFLICT', '候选、预览和编辑输入的 baseRevision 不一致')
    }
    if (this.records.has(report.candidateId)) throw new CandidateWorkflowError('E_CANDIDATE_DUPLICATE', `候选 ${report.candidateId} 已存在`)
    const supersededPreviewIds: string[] = []
    for (const record of this.records.values()) {
      if (record.state === 'active' && record.edit.baseRevision === edit.baseRevision) {
        record.state = 'superseded'
        supersededPreviewIds.push(record.preview.id)
      }
    }
    this.records.set(report.candidateId, { edit, report, preview, state: 'active' })
    return { supersededPreviewIds }
  }

  attemptCount(baseRevision: number): number {
    return [...this.records.values()].filter(record => record.edit.baseRevision === baseRevision).length
  }

  inspect(candidateId: string, currentRevision: number): CandidateInspection {
    const record = this.require(candidateId)
    return {
      candidateId,
      status: record.edit.baseRevision !== currentRevision ? 'stale' : record.state,
      report: record.report,
    }
  }

  finalize(candidateId: string, currentRevision: number): { preview: PreviewSession; intent: string } {
    const record = this.require(candidateId)
    if (record.edit.baseRevision !== currentRevision) throw new CandidateWorkflowError('E_PREVIEW_STALE', `候选基于 revision ${record.edit.baseRevision}，当前为 ${currentRevision}；请重新读取并生成候选`)
    if (record.state === 'superseded') throw new CandidateWorkflowError('E_CANDIDATE_SUPERSEDED', '候选已被后续修复取代，不能定稿旧版本')
    if (record.state === 'finalized') throw new CandidateWorkflowError('E_CANDIDATE_FINALIZED', '候选已定稿，不能重复创建用户预览')
    if (record.report.status === 'no_op') throw new CandidateWorkflowError('E_CANDIDATE_NOOP', '候选没有实际设计变化')
    if (record.report.status !== 'ready_for_user' || !record.report.commit.allowed) throw new CandidateWorkflowError('E_CANDIDATE_NOT_READY', '候选尚未通过结构、几何、需求或保持项检查')
    record.state = 'finalized'
    return { preview: record.preview, intent: `参数编辑候选 ${candidateId} 已通过本地验证` }
  }

  private require(candidateId: string): CandidateRecord {
    const record = this.records.get(candidateId)
    if (!record) throw new CandidateWorkflowError('E_CANDIDATE_NOT_FOUND', `候选 ${candidateId} 不存在或已清理`)
    return record
  }
}
