/** FastLDA 无窗口原生建模评测：只走 core/io/geometry 的真实同步路径。 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { CommandResult, DesignCommand, FastLDADocument } from '@fastlda/contracts'
import {
  cloneDocument,
  createCommandBus,
  loadDesignDocument,
  serializeDesignDocument,
  worldPositionOf,
  type FastLDACommandBus,
} from '@fastlda/core'
import {
  canonicalJson,
  sha256Digest,
  stableJsonText,
  validateDesignCandidate,
  type DesignCandidateValidationResult,
} from '@fastlda/io'

export const NATIVE_EVAL_MANIFEST_SCHEMA = 'fastlda.native-modeling-fixtures/v1'
export const NATIVE_EVAL_RESULT_SCHEMA = 'fastlda.native-modeling-result/v1'
export const NATIVE_EVAL_SUMMARY_SCHEMA = 'fastlda.native-modeling-summary/v1'

export type NativeTaskKind = 'create' | 'edit' | 'expectedError' | 'noop' | 'undo' | 'skip'
export type NativeStepOperation = 'commands' | 'reopen' | 'undo'

export interface NativeCommandInput {
  type: string
  payload: Record<string, unknown>
  schema?: DesignCommand['schema']
  baseRevision?: number
}

export interface NativeTaskStep {
  op: NativeStepOperation
  name?: string
  commands?: NativeCommandInput[]
  baseRevision?: number
}

export interface NativeCheckInput {
  check: string
  ref?: string
  refs?: string[]
  kind?: string
  equals?: unknown
  [key: string]: unknown
}

export interface NativeModelingTask {
  id: string
  group: 'A' | 'B' | 'C' | 'D' | 'E' | 'F'
  title: string
  kind: NativeTaskKind
  initial: string
  steps?: NativeTaskStep[]
  expectedError?: { code: string }
  skipReason?: string
  acceptance?: unknown[]
  nativeChecks?: NativeCheckInput[]
}

export interface NativeModelingManifest {
  schema: typeof NATIVE_EVAL_MANIFEST_SCHEMA
  version: 1
  initialDesigns: Record<string, string>
  tasks: NativeModelingTask[]
}

export interface NativeCheckResult {
  check: string
  status: 'passed' | 'failed'
  message: string
  expected?: unknown
  actual?: unknown
  ref?: string
}

export interface NativeStepResult {
  index: number
  name: string
  op: NativeStepOperation
  resultOk: boolean
  revisionBefore: number
  revisionAfter: number
  contentHashBefore: string
  contentHashAfter: string
  historyBefore: number
  historyAfter: number
  commands?: DesignCommand[]
  transactionId?: string
  patchesCount?: number
  inversePatchesCount?: number
  affectedIds?: string[]
  created?: Record<string, string>
  warnings?: CommandResult['warnings']
  errorCode?: string
  errorMessage?: string
  restoredContent?: boolean
}

export interface NativeTaskResult {
  schema: typeof NATIVE_EVAL_RESULT_SCHEMA
  schemaVersion: 1
  taskId: string
  group: NativeModelingTask['group']
  title: string
  kind: NativeTaskKind
  status: 'passed' | 'failed' | 'skipped'
  initial: { fixture: string; revision: number; contentHash: string }
  revision: number
  final: {
    revision: number
    contentHash: string
    componentCount: number
    relationCount: number
    historyLength: number
  }
  commands: Array<DesignCommand & { stepIndex: number }>
  steps: NativeStepResult[]
  structureStatus: DesignCandidateValidationResult['structureStatus'] | 'skipped'
  geometryStatus: DesignCandidateValidationResult['geometryStatus'] | 'skipped'
  requirementsStatus: DesignCandidateValidationResult['requirementsStatus'] | 'skipped'
  errorCode: string | null
  errorCodes: string[]
  expectedErrorCode?: string
  skipReason?: string
  validation?: DesignCandidateValidationResult
  nativeChecks: NativeCheckResult[]
  failures: Array<{ code: string; message: string }>
  actualMeasurements: {
    geometry: DesignCandidateValidationResult['measurements']
    worldPositions: Record<string, readonly number[] | null>
    componentCount: number
    relationCount: number
  }
}

export interface NativeEvalSummary {
  schema: typeof NATIVE_EVAL_SUMMARY_SCHEMA
  schemaVersion: 1
  fixtureSchema: string
  fixtureVersion: number
  total: number
  denominator: number
  executed: number
  passed: number
  failed: number
  skipped: number
  passRateAll: number
  passRateExecuted: number | null
  byGroup: Record<string, { total: number; executed: number; passed: number; failed: number; skipped: number }>
  manifestPath?: string
  resultsPath?: string
  outputDir?: string
  durationMs?: number
}

export interface RunNativeEvalOptions {
  rootDir: string
  outputDir?: string
  manifestPath?: string
  taskIds?: readonly string[]
}

const clone = <T>(value: T): T => cloneDocument(value)
const hashDocument = (document: FastLDADocument): string => sha256Digest(canonicalJson(document))
const contentWithoutRevision = (document: FastLDADocument): string => canonicalJson({ ...document, revision: null })
const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null

/**
 * 可读的确定性实体编号。26 位十进制主体符合核心 ID 契约；避开初始文档已有编号。
 * 这只负责评测夹具的确定性，不替代生产 ULID 工厂。
 */
function createEvalIdFactory(initial: FastLDADocument): (prefix: string) => string {
  const used = new Set<string>([
    ...Object.keys(initial.components),
    ...Object.keys(initial.relations),
    ...Object.keys(initial.links),
    ...Object.keys(initial.airfoils),
    ...Object.keys(initial.assets),
  ])
  const counters = new Map<string, number>()
  return (prefix: string): string => {
    let counter = counters.get(prefix) ?? 0
    for (;;) {
      counter += 1
      const id = `${prefix}_${String(counter).padStart(26, '0')}`
      if (!used.has(id)) {
        counters.set(prefix, counter)
        used.add(id)
        return id
      }
    }
  }
}

function createBus(document: FastLDADocument, idFactory: (prefix: string) => string): FastLDACommandBus {
  return createCommandBus(document, { idFactory, now: () => 0, historyLimit: 100 })
}

function resolveReference(ref: string, created: Record<string, string>): string {
  if (!ref.startsWith('$created:')) return ref
  return created[ref.slice('$created:'.length)] ?? ref
}

function acceptanceIdMap(acceptance: readonly unknown[], created: Record<string, string>): Record<string, string> {
  const idMap: Record<string, string> = {}
  for (const raw of acceptance) {
    const rule = asRecord(raw)
    if (!rule) continue
    for (const key of ['ref', 'otherRef']) {
      const ref = rule[key]
      if (typeof ref === 'string') idMap[ref] = resolveReference(ref, created)
    }
  }
  return idMap
}

function worldPositions(document: FastLDADocument): Record<string, readonly number[] | null> {
  return Object.fromEntries(Object.keys(document.components).sort().map(id => [id, worldPositionOf(document, id)]))
}

function baseResult(task: NativeModelingTask, initial: FastLDADocument): NativeTaskResult {
  return {
    schema: NATIVE_EVAL_RESULT_SCHEMA,
    schemaVersion: 1,
    taskId: task.id,
    group: task.group,
    title: task.title,
    kind: task.kind,
    status: 'failed',
    initial: { fixture: task.initial, revision: initial.revision, contentHash: hashDocument(initial) },
    revision: initial.revision,
    final: {
      revision: initial.revision,
      contentHash: hashDocument(initial),
      componentCount: Object.keys(initial.components).length,
      relationCount: Object.keys(initial.relations).length,
      historyLength: 0,
    },
    commands: [],
    steps: [],
    structureStatus: 'skipped',
    geometryStatus: 'skipped',
    requirementsStatus: 'skipped',
    errorCode: null,
    errorCodes: [],
    nativeChecks: [],
    failures: [],
    actualMeasurements: {
      geometry: {},
      worldPositions: worldPositions(initial),
      componentCount: Object.keys(initial.components).length,
      relationCount: Object.keys(initial.relations).length,
    },
  }
}

function evaluateNativeChecks(
  task: NativeModelingTask,
  before: FastLDADocument,
  after: FastLDADocument,
  created: Record<string, string>,
  historyLength: number,
): NativeCheckResult[] {
  return (task.nativeChecks ?? []).map((rule, index) => {
    const path = `nativeChecks[${index}]`
    const fail = (message: string, expected?: unknown, actual?: unknown, ref?: string): NativeCheckResult => ({
      check: typeof rule.check === 'string' ? rule.check : 'unknown', status: 'failed', path,
      message, ...(expected !== undefined ? { expected } : {}), ...(actual !== undefined ? { actual } : {}),
      ...(ref ? { ref } : {}),
    } as NativeCheckResult)
    const pass = (message: string, expected?: unknown, actual?: unknown, ref?: string): NativeCheckResult => ({
      check: rule.check, status: 'passed', message,
      ...(expected !== undefined ? { expected } : {}), ...(actual !== undefined ? { actual } : {}),
      ...(ref ? { ref } : {}),
    })
    if (rule.check === 'unchanged_components') {
      if (!Array.isArray(rule.refs) || rule.refs.length === 0) return fail('unchanged_components 需要非空 refs')
      const measurements = rule.refs.map(rawRef => {
        const id = resolveReference(rawRef, created)
        const previous = before.components[id]
        const current = after.components[id]
        const unchanged = previous !== undefined && current !== undefined && canonicalJson(previous) === canonicalJson(current)
        return {
          ref: rawRef, componentId: id, unchanged,
          beforeHash: previous ? sha256Digest(canonicalJson(previous)) : null,
          afterHash: current ? sha256Digest(canonicalJson(current)) : null,
        }
      })
      return measurements.every(item => item.unchanged)
        ? pass('所有非目标部件逐字段保持不变', 'unchanged', measurements)
        : fail('至少一个非目标部件发生变化或丢失', 'unchanged', measurements)
    }
    if (rule.check === 'component_name') {
      const id = typeof rule.ref === 'string' ? resolveReference(rule.ref, created) : ''
      const actual = after.components[id]?.name
      return id && actual === rule.equals
        ? pass('部件名称符合预期', rule.equals, actual, rule.ref)
        : fail('部件名称不符合预期或引用不存在', rule.equals, actual, rule.ref)
    }
    if (rule.check === 'relation_count') {
      const actual = Object.values(after.relations).filter(relation => rule.kind === undefined || relation.kind === rule.kind).length
      return actual === rule.equals
        ? pass('布局关系数量符合预期', rule.equals, actual)
        : fail('布局关系数量不符合预期', rule.equals, actual)
    }
    if (rule.check === 'revision_delta') {
      const actual = after.revision - before.revision
      return actual === rule.equals
        ? pass('revision 增量符合预期', rule.equals, actual)
        : fail('revision 增量不符合预期', rule.equals, actual)
    }
    if (rule.check === 'history_length') {
      return historyLength === rule.equals
        ? pass('历史长度符合预期', rule.equals, historyLength)
        : fail('历史长度不符合预期', rule.equals, historyLength)
    }
    if (rule.check === 'created_exists') {
      const id = typeof rule.ref === 'string' ? resolveReference(rule.ref, created) : ''
      const actual = id ? after.components[id]?.id ?? null : null
      return actual
        ? pass('创建结果引用可解析且部件存在', 'existing component', actual, rule.ref)
        : fail('创建结果引用无法解析或部件不存在', 'existing component', actual, rule.ref)
    }
    return fail(`未知原生检查 ${String(rule.check)}；没有证据时不默认通过`, '受支持的检查名称', rule.check)
  })
}

function commandError(result: CommandResult): { code?: string; message?: string } {
  return {
    ...(result.error?.code ? { code: result.error.code } : {}),
    ...(result.error?.message ? { message: result.error.message } : {}),
  }
}

/** 执行单个任务；输入文档不会被修改。 */
export function evaluateNativeModelingTask(task: NativeModelingTask, input: FastLDADocument): NativeTaskResult {
  const initial = clone(input)
  const result = baseResult(task, initial)
  if (task.kind === 'skip') {
    result.status = 'skipped'
    result.skipReason = task.skipReason ?? '任务显式声明当前无窗口 runner 无法真实评测'
    return result
  }

  const idFactory = createEvalIdFactory(initial)
  let bus = createBus(clone(initial), idFactory)
  const created: Record<string, string> = {}
  const mutationSnapshots: Array<{ stepIndex: number; content: string }> = []
  let mutationCount = 0
  let undoCount = 0

  for (const [index, step] of (task.steps ?? []).entries()) {
    const before = clone(bus.document())
    const base: NativeStepResult = {
      index,
      name: step.name ?? `${step.op}-${index + 1}`,
      op: step.op,
      resultOk: false,
      revisionBefore: before.revision,
      revisionAfter: before.revision,
      contentHashBefore: hashDocument(before),
      contentHashAfter: hashDocument(before),
      historyBefore: bus.history().length,
      historyAfter: bus.history().length,
    }
    if (step.op === 'commands') {
      const baseRevision = step.baseRevision ?? before.revision
      const commands = (step.commands ?? []).map(command => ({
        schema: command.schema ?? 'fastlda.command/v1',
        type: command.type,
        payload: clone(command.payload),
        source: 'user' as const,
        baseRevision: command.baseRevision ?? baseRevision,
      }))
      const committed = bus.commit(commands, { source: 'user', baseRevision })
      Object.assign(created, committed.created ?? {})
      const error = commandError(committed)
      Object.assign(base, {
        resultOk: committed.ok,
        commands,
        transactionId: committed.transactionId,
        patchesCount: committed.patches?.length ?? 0,
        inversePatchesCount: committed.inversePatches?.length ?? 0,
        affectedIds: committed.affectedIds,
        created: committed.created ?? {},
        warnings: committed.warnings,
        ...(error.code ? { errorCode: error.code } : {}),
        ...(error.message ? { errorMessage: error.message } : {}),
      })
      result.commands.push(...commands.map(command => ({ ...command, stepIndex: index })))
      if (committed.ok && (committed.patches?.length ?? 0) > 0) {
        mutationCount += 1
        mutationSnapshots.push({ stepIndex: index, content: contentWithoutRevision(before) })
      }
    } else if (step.op === 'reopen') {
      const serialized = serializeDesignDocument(bus.document())
      const loaded = loadDesignDocument(serialized)
      if (loaded.ok && loaded.document) {
        const reopened = clone(loaded.document)
        const identical = hashDocument(reopened) === hashDocument(before)
        base.resultOk = identical
        base.restoredContent = identical
        if (!identical) {
          base.errorCode = 'E_REOPEN_CONTENT_MISMATCH'
          base.errorMessage = '纯序列化/加载后文档内容发生变化'
        }
        bus = createBus(reopened, idFactory)
      } else {
        base.errorCode = loaded.error?.code ?? 'E_REOPEN_FAILED'
        base.errorMessage = loaded.error?.message ?? '文档重开失败'
      }
    } else if (step.op === 'undo') {
      const target = mutationSnapshots.pop()
      const entry = bus.undo()
      undoCount += 1
      const afterUndo = bus.document()
      const restored = target !== undefined && entry !== null && contentWithoutRevision(afterUndo) === target.content
      base.resultOk = entry !== null && target !== undefined && restored && afterUndo.revision > before.revision
      base.restoredContent = restored
      if (!entry) {
        base.errorCode = 'E_UNDO_EMPTY'
        base.errorMessage = '历史栈没有可撤销项'
      } else if (!target) {
        base.errorCode = 'E_UNDO_TARGET_MISSING'
        base.errorMessage = 'runner 没有对应的变更前快照'
      } else if (!restored) {
        base.errorCode = 'E_UNDO_CONTENT_MISMATCH'
        base.errorMessage = '撤销后内容与目标变更前快照不一致'
      } else if (afterUndo.revision <= before.revision) {
        base.errorCode = 'E_UNDO_REVISION_NOT_MONOTONIC'
        base.errorMessage = '撤销后 revision 没有单调递增'
      }
    } else {
      base.errorCode = 'E_UNKNOWN_STEP'
      base.errorMessage = `不支持的操作 ${String(step.op)}`
    }
    base.revisionAfter = bus.revision()
    base.contentHashAfter = hashDocument(bus.document())
    base.historyAfter = bus.history().length
    result.steps.push(base)
  }

  const finalDocument = clone(bus.document())
  const validation = validateDesignCandidate(finalDocument, {
    acceptance: task.acceptance ?? [],
    idMap: acceptanceIdMap(task.acceptance ?? [], created),
    validationMode: 'strict',
  })
  const nativeChecks = evaluateNativeChecks(task, initial, finalDocument, created, bus.history().length)
  const finalHash = hashDocument(finalDocument)
  const unchangedDocument = finalHash === result.initial.contentHash && finalDocument.revision === initial.revision
  const failedCommandSteps = result.steps.filter(step => step.op === 'commands' && !step.resultOk)
  let executionPass = false
  let executionFailure: { code: string; message: string } | null = null

  if (task.kind === 'create' || task.kind === 'edit') {
    executionPass = result.steps.every(step => step.resultOk) && mutationCount > 0
    if (!executionPass) executionFailure = {
      code: mutationCount === 0 ? 'E_UNEXPECTED_NOOP' : 'E_COMMAND_FAILED',
      message: mutationCount === 0 ? 'create/edit 没有产生真实内容变更，不能记为成功' : 'create/edit 存在失败步骤',
    }
  } else if (task.kind === 'noop') {
    executionPass = result.steps.length > 0 && result.steps.every(step => step.resultOk && (step.patchesCount ?? 0) === 0)
      && unchangedDocument && bus.history().length === 0
    if (!executionPass) executionFailure = {
      code: 'E_NOOP_CHANGED_DOCUMENT',
      message: 'noop 必须保持内容、revision 与历史不变；发生变化时不能记为成功',
    }
  } else if (task.kind === 'expectedError') {
    const expectedCode = task.expectedError?.code
    const matches = expectedCode !== undefined && failedCommandSteps.length === 1
      && failedCommandSteps[0]?.errorCode === expectedCode
    executionPass = matches && unchangedDocument && bus.history().length === 0
    if (!executionPass) executionFailure = {
      code: failedCommandSteps.length === 0 ? 'E_EXPECTED_ERROR_MISSING' : !unchangedDocument ? 'E_ERROR_NOT_ATOMIC' : 'E_UNEXPECTED_ERROR',
      message: `expectedError 必须恰好返回 ${String(expectedCode)} 且文档/历史不变`,
    }
  } else if (task.kind === 'undo') {
    executionPass = mutationCount > 0 && undoCount > 0 && result.steps.every(step => step.resultOk)
    if (!executionPass) executionFailure = {
      code: result.steps.find(step => step.errorCode)?.errorCode ?? 'E_UNDO_FAILED',
      message: 'undo 必须真实撤销目标变更、恢复内容并保持 revision 单调',
    }
  } else {
    executionFailure = { code: 'E_UNKNOWN_TASK_KIND', message: `未知任务类别 ${String(task.kind)}` }
  }

  if (executionFailure) result.failures.push(executionFailure)
  if (!validation.ok) result.failures.push({
    code: validation.issues.find(issue => issue.severity === 'error')?.code ?? 'E_VALIDATION_FAILED',
    message: '最终结构/几何/需求校验未通过',
  })
  for (const check of nativeChecks.filter(check => check.status === 'failed')) {
    result.failures.push({ code: 'E_NATIVE_CHECK_FAILED', message: `${check.check}: ${check.message}` })
  }

  result.status = executionPass && validation.ok && nativeChecks.every(check => check.status === 'passed') ? 'passed' : 'failed'
  result.validation = validation
  result.nativeChecks = nativeChecks
  result.revision = finalDocument.revision
  result.final = {
    revision: finalDocument.revision,
    contentHash: finalHash,
    componentCount: Object.keys(finalDocument.components).length,
    relationCount: Object.keys(finalDocument.relations).length,
    historyLength: bus.history().length,
  }
  result.structureStatus = validation.structureStatus
  result.geometryStatus = validation.geometryStatus
  result.requirementsStatus = validation.requirementsStatus
  result.actualMeasurements = {
    geometry: validation.measurements,
    worldPositions: worldPositions(finalDocument),
    componentCount: Object.keys(finalDocument.components).length,
    relationCount: Object.keys(finalDocument.relations).length,
  }
  result.errorCodes = [...new Set([
    ...result.steps.map(step => step.errorCode).filter((code): code is string => typeof code === 'string'),
    ...validation.issues.filter(issue => issue.severity === 'error').map(issue => issue.code),
    ...result.failures.map(failure => failure.code),
  ])]
  result.errorCode = result.steps.find(step => step.errorCode)?.errorCode ?? result.errorCodes[0] ?? null
  if (task.expectedError) result.expectedErrorCode = task.expectedError.code
  return result
}

/** 对模型或外部工具产生的候选文档复用同一几何、需求与原生保持验收。 */
export function evaluateNativeCandidateDocument(
  task: NativeModelingTask,
  initialInput: FastLDADocument,
  finalInput: FastLDADocument,
  created: Record<string, string>,
  historyLength: number,
): {
  ok: boolean
  validation: ReturnType<typeof validateDesignCandidate>
  nativeChecks: NativeCheckResult[]
  failures: { code: string; message: string }[]
  actualMeasurements: NativeTaskResult['actualMeasurements']
} {
  const initial = clone(initialInput)
  const finalDocument = clone(finalInput)
  const validation = validateDesignCandidate(finalDocument, {
    acceptance: task.acceptance ?? [],
    idMap: acceptanceIdMap(task.acceptance ?? [], created),
    validationMode: 'strict',
  })
  const nativeChecks = evaluateNativeChecks(task, initial, finalDocument, created, historyLength)
  const failures: { code: string; message: string }[] = []
  const changed = contentWithoutRevision(initial) !== contentWithoutRevision(finalDocument)
  if ((task.kind === 'create' || task.kind === 'edit') && (!changed || finalDocument.revision <= initial.revision)) {
    failures.push({ code: changed ? 'E_REVISION_NOT_MONOTONIC' : 'E_UNEXPECTED_NOOP', message: '候选必须产生真实内容变化并推进 revision' })
  }
  if (task.kind === 'noop' && (changed || finalDocument.revision !== initial.revision || historyLength !== 0)) {
    failures.push({ code: 'E_NOOP_CHANGED_DOCUMENT', message: 'noop 必须保持内容、revision 与历史不变' })
  }
  if (!validation.ok) failures.push({
    code: validation.issues.find(issue => issue.severity === 'error')?.code ?? 'E_VALIDATION_FAILED',
    message: '最终结构/几何/需求校验未通过',
  })
  for (const check of nativeChecks.filter(check => check.status === 'failed')) {
    failures.push({ code: 'E_NATIVE_CHECK_FAILED', message: `${check.check}: ${check.message}` })
  }
  return {
    ok: failures.length === 0,
    validation,
    nativeChecks,
    failures,
    actualMeasurements: {
      geometry: validation.measurements,
      worldPositions: worldPositions(finalDocument),
      componentCount: Object.keys(finalDocument.components).length,
      relationCount: Object.keys(finalDocument.relations).length,
    },
  }
}

/** 汇总保留全部任务分母；显式 skipped 永远不并入 passed。 */
export function summarizeNativeModelingResults(results: readonly NativeTaskResult[]): NativeEvalSummary {
  const groups = new Map<string, { total: number; executed: number; passed: number; failed: number; skipped: number }>()
  for (const result of results) {
    const group = groups.get(result.group) ?? { total: 0, executed: 0, passed: 0, failed: 0, skipped: 0 }
    group.total += 1
    if (result.status === 'skipped') group.skipped += 1
    else {
      group.executed += 1
      if (result.status === 'passed') group.passed += 1
      else group.failed += 1
    }
    groups.set(result.group, group)
  }
  const passed = results.filter(result => result.status === 'passed').length
  const failed = results.filter(result => result.status === 'failed').length
  const skipped = results.filter(result => result.status === 'skipped').length
  const executed = passed + failed
  return {
    schema: NATIVE_EVAL_SUMMARY_SCHEMA,
    schemaVersion: 1,
    fixtureSchema: NATIVE_EVAL_MANIFEST_SCHEMA,
    fixtureVersion: 1,
    total: results.length,
    denominator: results.length,
    executed,
    passed,
    failed,
    skipped,
    passRateAll: results.length === 0 ? 0 : passed / results.length,
    passRateExecuted: executed === 0 ? null : passed / executed,
    byGroup: Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b))),
  }
}

function readManifest(path: string): NativeModelingManifest {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as NativeModelingManifest
  if (parsed.schema !== NATIVE_EVAL_MANIFEST_SCHEMA || parsed.version !== 1) {
    throw new Error(`E_FIXTURE_VERSION: 需要 ${NATIVE_EVAL_MANIFEST_SCHEMA} version=1`)
  }
  if (!asRecord(parsed.initialDesigns) || !Array.isArray(parsed.tasks)) throw new Error('E_FIXTURE_SCHEMA: 缺少 initialDesigns 或 tasks')
  const ids = new Set<string>()
  for (const task of parsed.tasks) {
    if (!task.id || ids.has(task.id)) throw new Error(`E_FIXTURE_SCHEMA: 任务 id 缺失或重复 ${String(task.id)}`)
    ids.add(task.id)
    if (!parsed.initialDesigns[task.initial]) throw new Error(`E_FIXTURE_SCHEMA: ${task.id} 引用了未知初始设计 ${task.initial}`)
    if (task.kind === 'expectedError' && !task.expectedError?.code) throw new Error(`E_FIXTURE_SCHEMA: ${task.id} 缺少 expectedError.code`)
    if (task.kind === 'skip' && !task.skipReason) throw new Error(`E_FIXTURE_SCHEMA: ${task.id} 显式跳过必须给出 skipReason`)
  }
  return parsed
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, path)
}

export function runNativeModelingEval(options: RunNativeEvalOptions): { summary: NativeEvalSummary; results: NativeTaskResult[] } {
  const started = Date.now()
  const rootDir = resolve(options.rootDir)
  const manifestPath = resolve(options.manifestPath ?? resolve(rootDir, 'tests/fixtures/native-modeling/manifest.json'))
  const outputDir = resolve(options.outputDir ?? resolve(rootDir, 'tmp/native-modeling-eval'))
  const manifest = readManifest(manifestPath)
  const selected = options.taskIds && options.taskIds.length > 0
    ? manifest.tasks.filter(task => options.taskIds?.includes(task.id))
    : manifest.tasks
  if (options.taskIds && selected.length !== new Set(options.taskIds).size) {
    const found = new Set(selected.map(task => task.id))
    throw new Error(`E_TASK_NOT_FOUND: ${options.taskIds.filter(id => !found.has(id)).join(', ')}`)
  }
  const initialCache = new Map<string, FastLDADocument>()
  const results: NativeTaskResult[] = []
  for (const task of selected) {
    const key = task.initial
    let initial = initialCache.get(key)
    if (!initial) {
      const initialPath = resolve(dirname(manifestPath), manifest.initialDesigns[key]!)
      const loaded = loadDesignDocument(readFileSync(initialPath, 'utf8'))
      if (!loaded.ok || !loaded.document) throw new Error(`E_INITIAL_DESIGN: ${key}: ${loaded.error?.code ?? ''} ${loaded.error?.message ?? ''}`)
      initial = loaded.document
      initialCache.set(key, initial)
    }
    results.push(evaluateNativeModelingTask(task, initial))
  }
  const summary = summarizeNativeModelingResults(results)
  summary.manifestPath = manifestPath
  summary.outputDir = outputDir
  summary.resultsPath = resolve(outputDir, 'results.jsonl')
  summary.durationMs = Date.now() - started
  writeAtomic(summary.resultsPath, `${results.map(result => canonicalJson(result)).join('\n')}\n`)
  writeAtomic(resolve(outputDir, 'summary.json'), stableJsonText(summary))
  return { summary, results }
}

interface CliArgs { outputDir?: string; manifestPath?: string; taskIds?: string[] }
function parseCliArgs(argv: readonly string[]): CliArgs {
  const parsed: CliArgs = {}
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]!
    const next = argv[index + 1]
    if ((item === '--out' || item === '--output') && next) { parsed.outputDir = next; index += 1; continue }
    if (item === '--manifest' && next) { parsed.manifestPath = next; index += 1; continue }
    if (item === '--task' && next) { parsed.taskIds = [...(parsed.taskIds ?? []), ...next.split(',').filter(Boolean)]; index += 1; continue }
    throw new Error(`E_USAGE: 未知或缺参参数 ${item}；支持 --out、--manifest、--task`)
  }
  return parsed
}

export async function main(argv = process.argv.slice(2), rootDir = process.cwd()): Promise<void> {
  try {
    const args = parseCliArgs(argv)
    const { summary } = runNativeModelingEval({ rootDir, ...args })
    console.log(JSON.stringify(summary))
    process.exitCode = summary.failed > 0 ? 1 : 0
  } catch (error) {
    console.log(JSON.stringify({ ok: false, errorCode: error instanceof Error && 'code' in error ? String(error.code) : 'E_NATIVE_EVAL', message: error instanceof Error ? error.message : String(error) }))
    process.exitCode = 2
  }
}
