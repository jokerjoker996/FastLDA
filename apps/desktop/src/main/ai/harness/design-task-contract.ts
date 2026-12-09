/** 长程任务的持久化输入：有界、纯 JSON、无凭据，不携带可执行函数。 */
import { canonicalJson } from './artifact-store'
import type { DesignTaskAutoRepairPolicy, DesignTaskBudget, DesignTaskExpectation, DesignTaskInvocation, DesignTaskKind, DesignTaskRepairContext } from './evidence-types'

/** 大任务允许上限，不是消耗目标；验收、取消和无进展停止仍优先。 */
export const DEFAULT_DESIGN_TASK_BUDGET: DesignTaskBudget = Object.freeze({ maxModelCalls: 256, maxToolCalls: 2048, maxDurationMs: 4 * 60 * 60_000 })

const SECRET_KEY = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization|credential|credentials)$/i
const SECRET_TEXT = /\bBearer\s+\S+|\bapi[-_]?key\s*[:=]|\b(?:sk|ak)-[A-Za-z0-9_-]{12,}/i
const TOOL_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/
const PATH_PART = /^(?:[A-Za-z_][A-Za-z0-9_-]*|\d+)$/

function fail(code: string, message: string): never {
  const error = new Error(`${code}: ${message}`) as Error & { code: string }
  error.code = code
  throw error
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('E_TASK_INVALID', message)
  return value as Record<string, unknown>
}

function text(value: unknown, field: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > maxLength) {
    fail('E_TASK_INVALID', `${field} must be a ${allowEmpty ? '' : 'non-empty '}string no longer than ${maxLength}`)
  }
  if (SECRET_TEXT.test(value)) fail('E_TASK_SENSITIVE_INPUT', `${field} appears to contain a credential`)
  return value
}

function boundedJson(value: unknown, seen = new WeakSet<object>(), depth = 0, counter = { count: 0 }): void {
  counter.count += 1
  if (counter.count > 4096 || depth > 10) fail('E_TASK_INPUT_TOO_LARGE', 'task input exceeds the structural bounds')
  if (value === null || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('E_TASK_INVALID', 'numbers must be finite')
    return
  }
  if (typeof value === 'string') { text(value, 'task string', 16_000, true); return }
  if (typeof value !== 'object') fail('E_TASK_INVALID', 'task input must contain plain JSON only')
  if (seen.has(value)) fail('E_TASK_INVALID', 'task input cannot contain circular references')
  seen.add(value)
  if (Array.isArray(value)) {
    if (value.length > 128) fail('E_TASK_INPUT_TOO_LARGE', 'an input array exceeds 128 items')
    for (const item of value) boundedJson(item, seen, depth + 1, counter)
  } else {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail('E_TASK_INVALID', 'only plain objects are accepted')
    const entries = Object.entries(value)
    if (entries.length > 128) fail('E_TASK_INPUT_TOO_LARGE', 'an input object exceeds 128 keys')
    for (const [key, item] of entries) {
      if (SECRET_KEY.test(key)) fail('E_TASK_SENSITIVE_INPUT', `secret field ${key} is not allowed in a task`)
      boundedJson(item, seen, depth + 1, counter)
    }
  }
  seen.delete(value)
}

function json(value: unknown): unknown {
  boundedJson(value)
  const serialized = canonicalJson(value)
  if (Buffer.byteLength(serialized, 'utf8') > 128 * 1024) fail('E_TASK_INPUT_TOO_LARGE', 'task input exceeds 128 KiB')
  return JSON.parse(serialized) as unknown
}

function args(value: unknown): Record<string, unknown> {
  return json(record(value, 'tool args must be an object')) as Record<string, unknown>
}

export function normalizeDesignTaskAutoRepair(value: unknown): DesignTaskAutoRepairPolicy {
  const input = typeof value === 'boolean' ? { enabled: value } : value === undefined ? {} : record(value, 'autoRepair must be a boolean or object')
  const enabled = input.enabled ?? true
  if (typeof enabled !== 'boolean') fail('E_TASK_INVALID', 'autoRepair.enabled must be boolean')
  const limits = {
    maxAttemptsPerNode: input.maxAttemptsPerNode ?? 3,
    maxRepeatedDiagnostics: input.maxRepeatedDiagnostics ?? 2,
    maxNoProgress: input.maxNoProgress ?? 2,
  }
  for (const [key, candidate] of Object.entries(limits)) {
    if (typeof candidate !== 'number' || !Number.isSafeInteger(candidate) || candidate < 1 || candidate > 8) {
      fail('E_TASK_INVALID', `autoRepair.${key} must be an integer from 1 to 8`)
    }
  }
  const preserve = input.preserve ?? []
  if (!Array.isArray(preserve) || preserve.length > 32) fail('E_TASK_INVALID', 'autoRepair.preserve must contain at most 32 items')
  return {
    enabled,
    maxAttemptsPerNode: limits.maxAttemptsPerNode as number,
    maxRepeatedDiagnostics: limits.maxRepeatedDiagnostics as number,
    maxNoProgress: limits.maxNoProgress as number,
    preserve: preserve.map((item, index) => text(item, `autoRepair.preserve[${index}]`, 1000)),
  }
}

function expectations(value: unknown): DesignTaskExpectation[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 16) fail('E_TASK_INVALID', 'expect must be an array of at most 16 assertions')
  return value.map(raw => {
    const input = record(raw, 'expectation must be an object')
    const path = text(input.path, 'expectation path', 256)
    const parts = path.split('.')
    if (parts.some(part => !PATH_PART.test(part) || part === '__proto__' || part === 'prototype' || part === 'constructor')) {
      fail('E_TASK_INVALID', 'expectation path contains unsafe or empty segments')
    }
    const operator = input.operator
    if (!['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains'].includes(String(operator))) fail('E_TASK_INVALID', 'unknown expectation operator')
    return { path, operator: operator as DesignTaskExpectation['operator'], value: json(input.value) }
  })
}

function repairContext(value: unknown): DesignTaskRepairContext | undefined {
  if (value === undefined) return undefined
  const input = record(value, 'repairContext must be an object')
  if (typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 0) fail('E_TASK_INVALID', 'repairContext.revision must be a non-negative integer')
  const preserve = input.preserve
  if (!Array.isArray(preserve) || preserve.length > 64) fail('E_TASK_INVALID', 'repairContext.preserve must contain at most 64 items')
  return {
    failedNodeId: text(input.failedNodeId, 'repairContext.failedNodeId', 160),
    diagnostic: text(input.diagnostic, 'repairContext.diagnostic', 1800),
    revision: input.revision,
    preserve: preserve.map((item, index) => text(item, `repairContext.preserve[${index}]`, 1000)),
  }
}

export function normalizeDesignTaskInvocation(value: unknown, kind: DesignTaskKind): DesignTaskInvocation {
  const input = record(value, `node ${kind} requires a task object`)
  if (input.type !== kind) fail('E_TASK_KIND_MISMATCH', `node kind ${kind} does not match task type ${String(input.type)}`)
  if (kind === 'model') {
    const prompt = text(input.prompt, 'model prompt', 16_000)
    const enabledTools = input.enabledTools === undefined ? undefined : input.enabledTools
    if (enabledTools !== undefined && (!Array.isArray(enabledTools) || enabledTools.length > 32 || enabledTools.some(name => typeof name !== 'string' || !TOOL_NAME.test(name)))) {
      fail('E_TASK_INVALID', 'enabledTools must contain at most 32 qualified tool names')
    }
    const providerId = input.providerId === undefined ? undefined : text(input.providerId, 'providerId', 128)
    const reasoningEffort = input.reasoningEffort
    if (reasoningEffort !== undefined && reasoningEffort !== null && !['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(reasoningEffort))) {
      fail('E_TASK_INVALID', 'invalid reasoningEffort')
    }
    if (input.includeDesign !== undefined && typeof input.includeDesign !== 'boolean') fail('E_TASK_INVALID', 'includeDesign must be boolean')
    const repair = repairContext(input.repairContext)
    return {
      type: 'model', prompt,
      ...(enabledTools ? { enabledTools: [...enabledTools] as string[] } : {}),
      ...(input.includeDesign === undefined ? {} : { includeDesign: input.includeDesign as boolean }),
      ...(providerId === undefined ? {} : { providerId }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null }),
      ...(repair ? { repairContext: repair } : {}),
    }
  }
  if (kind === 'approval') return { type: 'approval', summary: text(input.summary, 'approval summary', 4000) }
  const toolName = text(input.toolName, 'toolName', 128)
  if (!TOOL_NAME.test(toolName)) fail('E_TASK_INVALID', 'toolName must be a qualified tool name')
  const expected = expectations(input.expect)
  const requireSolid = input.requireSolid
  if (requireSolid !== undefined && typeof requireSolid !== 'boolean') fail('E_TASK_INVALID', 'requireSolid must be boolean')
  if (requireSolid !== undefined && (kind !== 'gate' || toolName !== 'geometry.measure')) fail('E_TASK_INVALID', 'requireSolid is only valid on geometry.measure gates')
  return {
    type: kind, toolName, args: args(input.args),
    ...(expected ? { expect: expected } : {}),
    ...(requireSolid === undefined ? {} : { requireSolid }),
  }
}
