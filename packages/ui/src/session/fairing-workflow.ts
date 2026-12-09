/** 两两光顺融合：手动与 AI 共用的真实预览、验收与报告。 */
import type { DesignCommand } from '@fastlda/contracts'
import { validateDesignCandidate } from '@fastlda/io'
import type { AiCandidateReport, DocumentLike, FairingGeometryPort, FuseFilletInput } from '../ports'
import type { ParametricWorkflowBus } from './parametric-workflow'

export type { FuseFilletInput } from '../ports'

type FairingEvaluation = Awaited<ReturnType<FairingGeometryPort['evaluate']>>

export function previewFairingEvaluationWorkflow(bus: ParametricWorkflowBus, evaluated: FairingEvaluation, geometry: FairingGeometryPort, baseRevision = bus.revision()) {
  const preview = bus.preview(evaluated.commands as unknown as DesignCommand[], { source: 'ai', baseRevision, label: evaluated.intent })
  if ('ok' in preview) throw new Error(preview.error?.message ?? '融合命令未通过预览')
  const validation = validateDesignCandidate(preview.shadowDocument, { validationMode: 'strict' })
  if (!validation.ok) {
    bus.rejectPreview(preview.id)
    const issue = validation.issues.find(item => item.severity === 'error')
    const error = new Error(issue?.message ?? '融合结果未通过本地几何验收') as Error & { code: string }
    error.code = issue?.code ?? 'E_FAIRING_VALIDATION'
    throw error
  }
  const candidateReport: AiCandidateReport = {
    sourceFormat: 'design-tree-gen', sourceHash: evaluated.evidence.sourceHash,
    schemaHash: 'fastlda.operation.fuse_fillet/v1', contentHash: validation.contentHash,
    componentCount: Object.keys(preview.shadowDocument.components).length,
    defaultsApplied: [], templateVersions: { [geometry.templateId]: geometry.generatorVersion },
    validation, issues: validation.issues, checks: validation.checks,
  }
  return { intent: evaluated.intent, preview, validation, evidence: evaluated.evidence, candidateReport }
}

export async function previewFuseFilletWorkflow(bus: ParametricWorkflowBus, input: FuseFilletInput, geometry: FairingGeometryPort) {
  const baseRevision = bus.revision()
  const evaluated = await geometry.evaluate(bus.document() as unknown as DocumentLike, input)
  return previewFairingEvaluationWorkflow(bus, evaluated, geometry, baseRevision)
}
