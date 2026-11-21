/**
 * 校验报告对象（`fastlda.validate-report/v1`，05 §5.2）。
 *
 * 报告的三条硬要求：
 * 1. **可定位**：每条结果必须给出 `targetIds`（稳定编号）、`paramKey`、`helpAnchor`；
 * 2. **可比较**：报告强绑 `snapshot.revision + docHash`，版本一变即"报告过期"（R-11）；
 * 3. **不许假装通过**：降级结论必须显式标 `evidenceLevel`，禁止把 `degraded` 说成"已验证"。
 */

import { helpAnchorForRule, type CheckSeverity } from './registry'

export const VALIDATE_REPORT_SCHEMA = 'fastlda.validate-report/v1'

/** 证据级别（05 §5.2）：决定这条结论"能说什么、不能说什么"。 */
export type EvidenceLevel = 'geometric-verified' | 'geometric-approximate' | 'degraded' | 'skipped'

export interface ValidateResultItem {
  ruleId: string
  severity: CheckSeverity
  /** 可被界面直接选中/定位的部件编号（稳定编号） */
  targetIds: string[]
  /** 右栏应展开的参数路径；无可展开项为 null */
  paramKey: string | null
  /** 帮助深链（完整式 `help/<域>/<项>`） */
  helpAnchor: string
  message: string
  /** 测量值；纯定性规则为 null（界面显示"未计算"，不是 0） */
  measured: Record<string, number | string | boolean | null> | null
  unit?: string
  suggestion?: string
  evidenceLevel: EvidenceLevel
}

export interface ValidateReportSummary {
  error: number
  warning: number
  info: number
  skipped: number
}

export interface ValidateReport {
  schema: typeof VALIDATE_REPORT_SCHEMA
  /** ISO 时间；由调用方注入（内核不读时钟） */
  generatedAt?: string
  profile: string
  snapshot: {
    revision: number
    docHash?: string
    assetHashes?: string[]
  }
  summary: ValidateReportSummary
  results: ValidateResultItem[]
  timing?: {
    totalMs: number
    stageMs?: Record<string, number>
  }
  /** 规则包来源声明（阈值不是适航/结构判据，R-09） */
  provenance?: { profileName: string; note: string }
}

export interface CheckResultInput {
  ruleId: string
  severity: CheckSeverity
  targetIds: string[]
  message: string
  measured?: Record<string, number | string | boolean | null> | null
  paramKey?: string | null
  unit?: string
  suggestion?: string
  evidenceLevel?: EvidenceLevel
}

/** 构造一条结果：`helpAnchor` 一律从登记表取，禁止硬编码。 */
export function checkResult(input: CheckResultInput): ValidateResultItem {
  return {
    ruleId: input.ruleId,
    severity: input.severity,
    targetIds: [...input.targetIds],
    paramKey: input.paramKey ?? null,
    helpAnchor: helpAnchorForRule(input.ruleId),
    message: input.message,
    measured: input.measured ?? null,
    ...(input.unit === undefined ? {} : { unit: input.unit }),
    ...(input.suggestion === undefined ? {} : { suggestion: input.suggestion }),
    evidenceLevel: input.evidenceLevel ?? 'geometric-verified'
  }
}

export function summarizeResults(results: readonly ValidateResultItem[]): ValidateReportSummary {
  const summary: ValidateReportSummary = { error: 0, warning: 0, info: 0, skipped: 0 }
  for (const item of results) {
    if (item.evidenceLevel === 'skipped') summary.skipped += 1
    if (item.severity === 'error') summary.error += 1
    else if (item.severity === 'warning') summary.warning += 1
    else summary.info += 1
  }
  return summary
}

export interface BuildReportInput {
  results: ValidateResultItem[]
  snapshot: ValidateReport['snapshot']
  profileName: string
  generatedAt?: string
  timing?: ValidateReport['timing']
}

export function buildValidateReport(input: BuildReportInput): ValidateReport {
  const results = [...input.results]
  return {
    schema: VALIDATE_REPORT_SCHEMA,
    ...(input.generatedAt === undefined ? {} : { generatedAt: input.generatedAt }),
    profile: input.profileName,
    snapshot: input.snapshot,
    summary: summarizeResults(results),
    results,
    ...(input.timing === undefined ? {} : { timing: input.timing }),
    provenance: {
      profileName: input.profileName,
      note:
        '本报告的阈值是出厂经验默认值（可被项目规则包覆盖），不是适航、结构或气动标准条文；' +
        '通过本报告不代表飞行安全、气动有效或结构可行。'
    }
  }
}

/** 报告是否阻断导出（存在 error）：仅"是否放行"的判断，不改变设计文档。 */
export function reportBlocksExport(report: ValidateReport): boolean {
  return report.summary.error > 0
}

/** 只保留指定 checks 分组的结果（`design.validate` 的 `checks` 入参用，04 的 6 个名字）。 */
export const CHECK_GROUPS = {
  unit: ['CHK-UNIT-00', 'CHK-UNIT-01', 'CHK-UNIT-02', 'CHK-UNIT-03', 'CHK-AXIS-00'],
  overlap: ['CHK-OVL-00', 'CHK-OVL-01', 'CHK-MESH-01'],
  disc_gap: ['CHK-DISC-01', 'CHK-DISC-02', 'CHK-DISC-03'],
  duct_gap: ['CHK-DUCT-01', 'CHK-DUCT-02'],
  ground: ['CHK-GND-01', 'CHK-GND-02']
} as const

export type CheckGroupName = keyof typeof CHECK_GROUPS

export function filterResultsByGroups(
  results: readonly ValidateResultItem[],
  groups: readonly string[] | undefined
): ValidateResultItem[] {
  if (!groups || groups.length === 0) return [...results]
  const allowed = new Set<string>()
  for (const group of groups) {
    const list = (CHECK_GROUPS as Record<string, readonly string[]>)[group]
    if (list) for (const ruleId of list) allowed.add(ruleId)
  }
  // `range` 与文件/版本类规则始终保留（它们不是可选项）
  const always = new Set(['CHK-MNT-00', 'CHK-MNT-01', 'CHK-VER-00', 'CHK-VER-01', 'CHK-VER-02', 'CHK-VER-03', 'CHK-LIC-01'])
  return results.filter((item) => allowed.has(item.ruleId) || always.has(item.ruleId))
}

/** 一行摘要（状态栏用；不参与任何判定）。 */
export function formatReportSummary(report: ValidateReport): string {
  const { error, warning, info, skipped } = report.summary
  const parts = [`错误 ${error}`, `警告 ${warning}`, `提示 ${info}`]
  if (skipped > 0) parts.push(`未计算 ${skipped}`)
  return `检查：${parts.join(' / ')}（rev ${report.snapshot.revision}）`
}
