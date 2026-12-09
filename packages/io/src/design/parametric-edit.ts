/** 现有设计的参数编辑工作流：严格输入、单命令编译、真实几何与非目标保持检查。 */
import type { DesignCommand } from '@fastlda/contracts'
import { canonicalJson } from '../util/canonical-json'
import {
  validateDesignCandidate,
  type CandidateCheckResult,
  type CandidateIssue,
  type CandidateMeasurement,
  type DesignCandidateValidationResult,
} from './candidate-validation'
import type { Component, FastLDADocument } from './types'

export const PARAMETRIC_EDIT_SCHEMA = 'fastlda.parametric-edit/v1' as const
const MAX_EDIT_ITEMS = 32
const MAX_ACCEPTANCE = 16
const MAX_ISSUES = 80
const DOCUMENT_PRESERVE_KEYS = ['documentId', 'rootOrder', 'links', 'relations', 'airfoils', 'globals', 'assets'] as const

export interface ParametricSetParamItem {
  componentId: string
  param: string
  value: unknown
}

export interface ParametricEditInput {
  schema: typeof PARAMETRIC_EDIT_SCHEMA
  baseRevision: number
  operation: 'set_parameters'
  items: ParametricSetParamItem[]
  acceptance: Record<string, unknown>[]
  preserve?: {
    componentIds?: string[]
    relationIds?: string[]
    airfoilIds?: string[]
  }
  budget?: { maxRepairAttempts?: number; maxGeometryMs?: number }
}

export type ParametricEditStatus = 'ready_for_user' | 'needs_repair' | 'no_op'

export interface ParametricCandidateReport {
  schema: 'fastlda.parametric-candidate/v1'
  candidateId: string
  operation: 'set_parameters'
  baseRevision: number
  candidateRevision: number
  status: ParametricEditStatus
  hasDesignChange: boolean
  contentHash: string
  affectedIds: string[]
  validation: {
    structure: DesignCandidateValidationResult['structureStatus']
    geometry: DesignCandidateValidationResult['geometryStatus']
    requirements: DesignCandidateValidationResult['requirementsStatus']
    preserve: 'pass' | 'failed'
  }
  issues: CandidateIssue[]
  checks: CandidateCheckResult[]
  measurements: Record<string, CandidateMeasurement>
  diff: unknown[]
  budget: { maxRepairAttempts: number; maxGeometryMs: number }
  commit: { allowed: boolean; reason: string | null }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function issue(code: string, path: string, message: string, repairHint: string, refs?: Record<string, unknown>): CandidateIssue {
  return { code, severity: 'error', path, message, repairHint, ...(refs ? { refs } : {}) }
}

function normalizeAcceptance(raw: unknown[]): { rules: Record<string, unknown>[]; issues: CandidateIssue[] } {
  const issues: CandidateIssue[] = []
  const rules: Record<string, unknown>[] = []
  raw.forEach((entry, index) => {
    const path = `acceptance[${index}]`
    const value = record(entry)
    if (!value || typeof value.check !== 'string' || value.check.trim().length === 0) {
      issues.push(issue('E_ACCEPTANCE_INVALID', path, '验收项必须包含非空 check', '使用候选验证器已支持的检查名称'))
      return
    }
    const normalized = { ...value }
    if (normalized.ref === undefined && typeof normalized.componentId === 'string') normalized.ref = normalized.componentId
    if (normalized.minGap === undefined && typeof normalized.minGapMm === 'number') normalized.minGap = normalized.minGapMm
    rules.push(normalized)
  })
  return { rules, issues }
}

/** 把模型可见的工作流输入编译为一条现有核心命令；不接触正式文档。 */
export function compileParametricEdit(raw: unknown): { ok: true; edit: ParametricEditInput; commands: DesignCommand[] } | { ok: false; issues: CandidateIssue[] } {
  const input = record(raw)
  const issues: CandidateIssue[] = []
  if (!input) return { ok: false, issues: [issue('E_SCHEMA', '$', '参数编辑输入必须是对象', '按 fastlda.parametric-edit/v1 提供完整对象')] }
  if (input.schema !== PARAMETRIC_EDIT_SCHEMA) issues.push(issue('E_SCHEMA', 'schema', `schema 必须是 ${PARAMETRIC_EDIT_SCHEMA}`, '修正 schema 标识'))
  if (!Number.isInteger(input.baseRevision) || (input.baseRevision as number) < 0) issues.push(issue('E_SCHEMA', 'baseRevision', 'baseRevision 必须是非负整数', '使用 design.get_modeling_context 返回的当前 revision'))
  if (input.operation !== 'set_parameters') issues.push(issue('E_OPERATION_UNSUPPORTED', 'operation', '首版仅支持 set_parameters', '其他原生操作使用各自独立工作流，不要伪造通用 payload'))
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > MAX_EDIT_ITEMS) issues.push(issue('E_SCHEMA', 'items', `items 必须包含 1–${MAX_EDIT_ITEMS} 项`, '合并为一次参数编辑事务，不要超过上限'))
  if (!Array.isArray(input.acceptance) || input.acceptance.length === 0 || input.acceptance.length > MAX_ACCEPTANCE) issues.push(issue('E_ACCEPTANCE_REQUIRED', 'acceptance', `acceptance 必须包含 1–${MAX_ACCEPTANCE} 项`, '至少声明一个可机器验证的目标条件'))

  const items: ParametricSetParamItem[] = []
  const edited = new Set<string>()
  const targets = new Set<string>()
  if (Array.isArray(input.items)) {
    input.items.forEach((entry, index) => {
      const path = `items[${index}]`
      const value = record(entry)
      if (!value) {
        issues.push(issue('E_SCHEMA', path, '编辑项必须是对象', '提供 componentId、param 和 value'))
        return
      }
      const componentId = typeof value.componentId === 'string' ? value.componentId.trim() : ''
      const param = typeof value.param === 'string' ? value.param.trim() : ''
      if (!componentId) issues.push(issue('E_SCHEMA', `${path}.componentId`, 'componentId 必填', '先读取真实部件 ID，不使用名称或像素位置'))
      if (!param) issues.push(issue('E_SCHEMA', `${path}.param`, 'param 必填', '先读取目标部件的真实参数'))
      if (!Object.prototype.hasOwnProperty.call(value, 'value')) issues.push(issue('E_SCHEMA', `${path}.value`, 'value 必填', '提供有限数值、字符串、布尔值或合法参数结构'))
      if (typeof value.value === 'number' && !Number.isFinite(value.value)) issues.push(issue('E_INVALID_PARAM', `${path}.value`, '参数值必须是有限数值', '不要发送 NaN 或 Infinity'))
      const key = `${componentId}\u0000${param}`
      if (edited.has(key)) issues.push(issue('E_DUPLICATE_EDIT', path, `同一参数被重复编辑：${componentId}.${param}`, '每个参数在一次事务中只保留一个目标值'))
      edited.add(key)
      targets.add(componentId)
      items.push({ componentId, param, value: value.value })
    })
  }

  const acceptance = normalizeAcceptance(Array.isArray(input.acceptance) ? input.acceptance : [])
  issues.push(...acceptance.issues)
  const preserve = record(input.preserve)
  if (input.preserve !== undefined && !preserve) issues.push(issue('E_SCHEMA', 'preserve', 'preserve 必须是对象', '使用 componentIds/relationIds/airfoilIds 字符串数组'))
  for (const key of ['componentIds', 'relationIds', 'airfoilIds'] as const) {
    const values = preserve?.[key]
    if (values !== undefined && (!Array.isArray(values) || values.some(value => typeof value !== 'string' || value.trim().length === 0))) {
      issues.push(issue('E_SCHEMA', `preserve.${key}`, `${key} 必须是非空字符串数组`, '使用当前文档中的真实 ID'))
    }
  }
  const budget = record(input.budget)
  const maxRepairAttempts = typeof budget?.maxRepairAttempts === 'number' ? budget.maxRepairAttempts : 2
  const maxGeometryMs = typeof budget?.maxGeometryMs === 'number' ? budget.maxGeometryMs : 20_000
  if (!Number.isInteger(maxRepairAttempts) || maxRepairAttempts < 0 || maxRepairAttempts > 3) issues.push(issue('E_BUDGET_INVALID', 'budget.maxRepairAttempts', '修复次数必须是 0–3 的整数', '使用有界修复预算'))
  if (!Number.isFinite(maxGeometryMs) || maxGeometryMs < 100 || maxGeometryMs > 30_000) issues.push(issue('E_BUDGET_INVALID', 'budget.maxGeometryMs', '几何预算必须在 100–30000 ms', '缩小任务或调整明确预算'))

  if (issues.length > 0) return { ok: false, issues }
  const edit: ParametricEditInput = {
    schema: PARAMETRIC_EDIT_SCHEMA,
    baseRevision: input.baseRevision as number,
    operation: 'set_parameters',
    items,
    acceptance: acceptance.rules,
    ...(preserve ? { preserve: preserve as unknown as ParametricEditInput['preserve'] } : {}),
    budget: { maxRepairAttempts, maxGeometryMs },
  }
  const commands: DesignCommand[] = [{
    schema: 'fastlda.command/v1',
    type: 'component.set_params',
    payload: { items: items.map(item => ({ ...item })) },
    source: 'ai',
    baseRevision: edit.baseRevision,
    rationale: `按工作流修改 ${items.length} 个参数并验证候选`,
  }]
  return { ok: true, edit, commands }
}

const MAX_MEASUREMENTS = 40

function measurementsForReport(all: Record<string, CandidateMeasurement>, edit: ParametricEditInput): Record<string, CandidateMeasurement> {
  const targetIds = edit.items.map(item => item.componentId)
  const acceptanceIds = edit.acceptance.flatMap(rule => [rule.componentId, rule.ref, rule.otherRef])
    .filter((value): value is string => typeof value === 'string')
  const ordered = [...new Set([...targetIds, ...acceptanceIds, ...Object.keys(all)])]
  return Object.fromEntries(ordered.filter(id => all[id] !== undefined).slice(0, MAX_MEASUREMENTS).map(id => [id, all[id]]))
}

function changed(before: unknown, after: unknown): boolean {
  return canonicalJson(before) !== canonicalJson(after)
}

function withoutKeys(value: Record<string, unknown>, keys: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.has(key)))
}

/** 对核心 shadowDocument 做真实几何、验收与逐字段保持检查；不修改任何文档。 */
export function inspectParametricCandidate(input: {
  candidateId: string
  baseDocument: FastLDADocument
  candidateDocument: FastLDADocument
  edit: ParametricEditInput
  affectedIds?: string[]
  diff?: unknown[]
  now?: () => number
  signal?: { readonly aborted?: boolean }
}): ParametricCandidateReport {
  const { baseDocument, candidateDocument, edit } = input
  const validation = validateDesignCandidate(candidateDocument, {
    acceptance: edit.acceptance,
    validationMode: 'strict',
    timeoutMs: edit.budget?.maxGeometryMs ?? 20_000,
    ...(input.now ? { now: input.now } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  })
  const preserveIssues: CandidateIssue[] = []
  const editedKeys = new Map<string, Set<string>>()
  for (const item of edit.items) {
    const keys = editedKeys.get(item.componentId) ?? new Set<string>()
    keys.add(item.param)
    editedKeys.set(item.componentId, keys)
  }
  const targetIds = new Set(editedKeys.keys())
  const explicitPreserve = new Set(edit.preserve?.componentIds ?? [])

  for (const id of new Set([...Object.keys(baseDocument.components), ...Object.keys(candidateDocument.components)])) {
    const before = baseDocument.components[id] as Component | undefined
    const after = candidateDocument.components[id] as Component | undefined
    const path = `components.${id}`
    if (!targetIds.has(id) || explicitPreserve.has(id)) {
      if (changed(before, after)) preserveIssues.push(issue('E_PRESERVE_VIOLATION', path, `非目标部件 ${id} 发生变化`, '撤销非目标改动，只修改 items 明确指定的参数', { componentId: id, expected: 'unchanged', actual: 'changed' }))
      continue
    }
    if (!before || !after) {
      preserveIssues.push(issue('E_PRESERVE_VIOLATION', path, `目标部件 ${id} 被创建或删除`, '参数编辑不得创建或删除部件', { componentId: id }))
      continue
    }
    const beforeRecord = before as unknown as Record<string, unknown>
    const afterRecord = after as unknown as Record<string, unknown>
    const structuralBefore = withoutKeys(beforeRecord, new Set(['params', 'paramSources']))
    const structuralAfter = withoutKeys(afterRecord, new Set(['params', 'paramSources']))
    if (changed(structuralBefore, structuralAfter)) preserveIssues.push(issue('E_PRESERVE_VIOLATION', path, `目标部件 ${id} 的非参数字段发生变化`, 'set_parameters 只允许修改 params 与对应 paramSources', { componentId: id }))

    const allowed = editedKeys.get(id) ?? new Set<string>()
    const beforeParams = withoutKeys(before.params as Record<string, unknown>, allowed)
    const afterParams = withoutKeys(after.params as Record<string, unknown>, allowed)
    if (changed(beforeParams, afterParams)) preserveIssues.push(issue('E_PRESERVE_VIOLATION', `${path}.params`, `目标部件 ${id} 的未指定参数发生变化`, '只保留 items 中声明的参数变化', { componentId: id }))
    const beforeSources = withoutKeys((before.paramSources ?? {}) as Record<string, unknown>, allowed)
    const afterSources = withoutKeys((after.paramSources ?? {}) as Record<string, unknown>, allowed)
    if (changed(beforeSources, afterSources)) preserveIssues.push(issue('E_PRESERVE_VIOLATION', `${path}.paramSources`, `目标部件 ${id} 的未指定参数来源发生变化`, '只允许被编辑参数的来源变为 manual', { componentId: id }))
  }

  for (const key of DOCUMENT_PRESERVE_KEYS) {
    if (changed(baseDocument[key], candidateDocument[key])) preserveIssues.push(issue('E_PRESERVE_VIOLATION', key, `非目标文档字段 ${key} 发生变化`, '撤销关系、链接、翼型、资产或结构中的非目标改动', { expected: 'unchanged', actual: 'changed' }))
  }

  const hasDesignChange = changed(baseDocument.components, candidateDocument.components)
  const issues = [...validation.issues, ...preserveIssues]
  const hasError = issues.some(item => item.severity === 'error')
  const status: ParametricEditStatus = !hasDesignChange ? 'no_op' : hasError || !validation.ok ? 'needs_repair' : 'ready_for_user'
  const affectedIds = input.affectedIds ?? [...targetIds]
  return {
    schema: 'fastlda.parametric-candidate/v1',
    candidateId: input.candidateId,
    operation: 'set_parameters',
    baseRevision: edit.baseRevision,
    candidateRevision: candidateDocument.revision,
    status,
    hasDesignChange,
    contentHash: validation.contentHash,
    affectedIds: [...affectedIds],
    validation: {
      structure: validation.structureStatus,
      geometry: validation.geometryStatus,
      requirements: validation.requirementsStatus,
      preserve: preserveIssues.length === 0 ? 'pass' : 'failed',
    },
    issues: issues.slice(0, MAX_ISSUES),
    checks: validation.checks.slice(0, MAX_ACCEPTANCE),
    measurements: measurementsForReport(validation.measurements, edit),
    diff: (input.diff ?? []).slice(0, 80),
    budget: {
      maxRepairAttempts: edit.budget?.maxRepairAttempts ?? 2,
      maxGeometryMs: edit.budget?.maxGeometryMs ?? 20_000,
    },
    commit: {
      allowed: status === 'ready_for_user',
      reason: status === 'ready_for_user' ? null : status === 'no_op' ? 'NO_DESIGN_CHANGE' : 'HARD_CONSTRAINT_FAILED',
    },
  }
}
