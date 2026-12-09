import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../../public/atomic-file'
import { canonicalJson, sha256Canonical } from './artifact-store'
import { DEFAULT_DESIGN_TASK_BUDGET, normalizeDesignTaskAutoRepair, normalizeDesignTaskInvocation } from './design-task-contract'
import type {
  DesignRunGraph,
  DesignRunGraphStore,
  DesignTaskBudget,
  DesignTaskInvocation,
  DesignTaskKind,
  DesignTaskNode,
  DesignTaskRole,
  DesignTaskStatus,
  DesignTaskUsage,
  EvidenceExecution
} from './evidence-types'

const GRAPH_SCHEMA = 'fastlda.design-run-graph/v1' as const
const GRAPH_VERSION = '1' as const
const MAX_NODES = 128
const MAX_DEPENDENCIES = 32
const MAX_REFS = 64
const MAX_ERROR_LENGTH = 2_048
const MAX_MODEL_CALLS = DEFAULT_DESIGN_TASK_BUDGET.maxModelCalls
const MAX_TOOL_CALLS = DEFAULT_DESIGN_TASK_BUDGET.maxToolCalls
const MAX_DURATION_MS = DEFAULT_DESIGN_TASK_BUDGET.maxDurationMs
const GRAPH_ID_PATTERN = /^[A-Za-z0-9_-]{2,100}$/
const NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/
const PERSISTED_NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,160}$/
const KINDS: readonly DesignTaskKind[] = ['model', 'tool', 'gate', 'approval']
const ROLES: readonly DesignTaskRole[] = ['mission', 'concept', 'modeling', 'solver', 'verifier', 'optimizer']
const STATUSES: readonly DesignTaskStatus[] = [
  'pending', 'ready', 'running', 'waiting-approval', 'completed', 'failed', 'stale', 'cancelled'
]

export interface DesignRunGraphStoreOptions {
  appDataDir: string
  now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNotFound(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function assertGraphId(value: unknown): string {
  if (typeof value !== 'string' || !GRAPH_ID_PATTERN.test(value)) {
    throw new Error('E_GRAPH_ID_INVALID: expected 2-100 letters, digits, underscores or hyphens')
  }
  return value
}

function assertSessionId(value: unknown): string {
  if (typeof value !== 'string' || !GRAPH_ID_PATTERN.test(value)) {
    throw new Error('E_SESSION_ID_INVALID: expected 2-100 letters, digits, underscores or hyphens')
  }
  return value
}

function assertNodeId(value: unknown, persisted = false): string {
  const pattern = persisted ? PERSISTED_NODE_ID_PATTERN : NODE_ID_PATTERN
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error('E_NODE_ID_INVALID: node ids cannot contain paths or empty text')
  }
  return value
}

function assertKind(value: unknown): DesignTaskKind {
  if (!KINDS.includes(value as DesignTaskKind)) throw new Error('E_NODE_KIND_INVALID')
  return value as DesignTaskKind
}

function assertRole(value: unknown): DesignTaskRole {
  if (!ROLES.includes(value as DesignTaskRole)) throw new Error('E_NODE_ROLE_INVALID')
  return value as DesignTaskRole
}

function assertStatus(value: unknown): DesignTaskStatus {
  if (!STATUSES.includes(value as DesignTaskStatus)) throw new Error('E_NODE_STATUS_INVALID')
  return value as DesignTaskStatus
}

function assertRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('E_REVISION_INVALID: expected a non-negative safe integer')
  }
  return value
}

function assertTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('E_TIMESTAMP_INVALID')
  }
  return value
}

function assertBudget(value: unknown): DesignTaskBudget {
  if (!isRecord(value)) throw new Error('E_BUDGET_INVALID: budget must be an object')
  const budget = {
    maxModelCalls: value.maxModelCalls,
    maxToolCalls: value.maxToolCalls,
    maxDurationMs: value.maxDurationMs
  }
  for (const [name, limit] of [
    ['maxModelCalls', MAX_MODEL_CALLS],
    ['maxToolCalls', MAX_TOOL_CALLS],
    ['maxDurationMs', MAX_DURATION_MS]
  ] as const) {
    const candidate = budget[name]
    if (typeof candidate !== 'number' || !Number.isFinite(candidate) || !Number.isInteger(candidate) || candidate <= 0 || candidate > limit) {
      throw new Error(`E_BUDGET_INVALID: ${name} must be a positive integer no greater than ${limit}`)
    }
  }
  return budget as DesignTaskBudget
}

function assertRef(value: unknown): string {
  if (
    typeof value !== 'string' || value.length === 0 || value.length > 256 || value.trim() !== value ||
    value === '.' || value === '..' || /[/\\\0]/.test(value)
  ) {
    throw new Error('E_REF_INVALID: artifact references must be bounded path-free ids')
  }
  return value
}

function assertRefs(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`E_${field}_INVALID: expected an array`)
  if (value.length > MAX_REFS) throw new Error(`E_${field}_TOO_LARGE: maximum is ${MAX_REFS}`)
  return value.map(assertRef)
}

function assertDependencies(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('E_DEPENDS_ON_INVALID: expected an array')
  if (value.length > MAX_DEPENDENCIES) throw new Error(`E_DEPENDS_ON_TOO_LARGE: maximum is ${MAX_DEPENDENCIES}`)
  return value.map((id) => assertNodeId(id, true))
}

function assertIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || /[\0\r\n]/.test(value)) {
    throw new Error('E_IDEMPOTENCY_KEY_INVALID')
  }
  return value
}

interface CanonicalTaskInput {
  id: string
  kind: DesignTaskKind
  role: DesignTaskRole
  dependsOn: string[]
  inputRefs: string[]
  baseRevision: number
  task?: DesignTaskInvocation
}

function canonicalInputHash(node: CanonicalTaskInput): string {
  return sha256Canonical({
    nodeId: node.id,
    kind: node.kind,
    role: node.role,
    dependsOn: node.dependsOn,
    inputRefs: node.inputRefs,
    baseRevision: node.baseRevision,
    // 不带 task 的旧证据图沿用原哈希；新任务参数必须参与幂等判定。
    ...(node.task ? { task: node.task } : {})
  })
}

function defaultIdempotencyKey(node: CanonicalTaskInput): string {
  return `${GRAPH_VERSION}:${node.id}:${canonicalInputHash(node)}`
}

function assertDag(nodes: readonly { id: string; dependsOn: string[] }[]): void {
  if (nodes.length > MAX_NODES) throw new Error(`E_GRAPH_TOO_LARGE: maximum is ${MAX_NODES} nodes`)
  const byId = new Map<string, { id: string; dependsOn: string[] }>()
  for (const node of nodes) {
    if (byId.has(node.id)) throw new Error(`E_NODE_DUPLICATE: ${node.id}`)
    byId.set(node.id, node)
  }
  const dependents = new Map<string, string[]>()
  const indegree = new Map<string, number>()
  for (const node of nodes) {
    indegree.set(node.id, node.dependsOn.length)
    for (const dependency of node.dependsOn) {
      if (!byId.has(dependency)) throw new Error(`E_DEPENDENCY_MISSING: ${node.id} depends on ${dependency}`)
      const list = dependents.get(dependency) ?? []
      list.push(node.id)
      dependents.set(dependency, list)
    }
  }
  const queue = nodes.filter((node) => node.dependsOn.length === 0).map((node) => node.id)
  let visited = 0
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const id = queue[cursor]!
    visited += 1
    for (const dependent of dependents.get(id) ?? []) {
      const next = indegree.get(dependent)! - 1
      indegree.set(dependent, next)
      if (next === 0) queue.push(dependent)
    }
  }
  if (visited !== nodes.length) throw new Error('E_GRAPH_CYCLE: graph must be acyclic')
}

function boundedError(error: unknown): string {
  let text: string
  try {
    if (typeof error === 'string') text = error
    else if (error instanceof Error) text = error.message || error.name
    else text = canonicalJson(error)
  } catch {
    try {
      text = String(error)
    } catch {
      text = 'Unknown error'
    }
  }
  if (!text) text = 'Unknown error'
  return text.length <= MAX_ERROR_LENGTH
    ? text
    : `${text.slice(0, MAX_ERROR_LENGTH - 12)}…[truncated]`
}

function normalizeExecution(value: unknown): EvidenceExecution | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error('E_EXECUTION_INVALID')
  // Canonicalization rejects non-JSON values before they reach a persisted snapshot.
  canonicalJson(value)
  return clone(value) as unknown as EvidenceExecution
}

function normalizeUsage(value: unknown): DesignTaskUsage {
  const input = value === undefined ? {} : value
  if (!isRecord(input)) throw new Error('E_USAGE_INVALID')
  const usage = { modelCalls: 0, toolCalls: 0, elapsedMs: 0 }
  for (const key of ['modelCalls', 'toolCalls', 'elapsedMs'] as const) {
    const candidate = input[key] ?? 0
    if (typeof candidate !== 'number' || !Number.isSafeInteger(candidate) || candidate < 0) throw new Error(`E_USAGE_INVALID: ${key}`)
    usage[key] = candidate
  }
  return usage
}

function normalizeGraph(value: unknown, expectedId: string): DesignRunGraph {
  try {
    if (!isRecord(value)) throw new Error('graph is not an object')
    if (value.schema !== GRAPH_SCHEMA || value.graphVersion !== GRAPH_VERSION) throw new Error('unsupported schema')
    const id = assertGraphId(value.id)
    if (id !== expectedId) throw new Error('filename and graph id differ')
    if (!Array.isArray(value.nodes)) throw new Error('nodes is not an array')
    const nodes: DesignTaskNode[] = value.nodes.map((raw) => {
      if (!isRecord(raw)) throw new Error('node is not an object')
      const attempt = raw.attempt
      if (typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error('invalid attempt')
      const nodeId = assertNodeId(raw.id, true)
      if (attempt > 1 && !nodeId.endsWith(`__attempt${attempt}`)) throw new Error('attempt id mismatch')
      const error = raw.error
      if (error !== null && (typeof error !== 'string' || error.length > MAX_ERROR_LENGTH)) throw new Error('invalid error')
      return {
        id: nodeId,
        kind: assertKind(raw.kind),
        role: assertRole(raw.role),
        dependsOn: assertDependencies(raw.dependsOn),
        inputRefs: assertRefs(raw.inputRefs, 'INPUT_REFS'),
        outputRefs: assertRefs(raw.outputRefs, 'OUTPUT_REFS'),
        baseRevision: assertRevision(raw.baseRevision),
        idempotencyKey: assertIdempotencyKey(raw.idempotencyKey),
        budget: assertBudget(raw.budget),
        ...(raw.task === undefined ? {} : { task: normalizeDesignTaskInvocation(raw.task, assertKind(raw.kind)) }),
        status: assertStatus(raw.status),
        ...(normalizeExecution(raw.execution) ? { execution: normalizeExecution(raw.execution)! } : {}),
        error,
        attempt,
        createdAtMs: assertTimestamp(raw.createdAtMs),
        updatedAtMs: assertTimestamp(raw.updatedAtMs)
      }
    })
    assertDag(nodes)
    const revision = value.revision
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error('invalid revision')
    return {
      schema: GRAPH_SCHEMA,
      graphVersion: GRAPH_VERSION,
      id,
      sessionId: assertSessionId(value.sessionId),
      revision,
      nodes,
      ...(value.budget === undefined ? {} : { budget: assertBudget(value.budget) }),
      usage: normalizeUsage(value.usage),
      autoRepair: normalizeDesignTaskAutoRepair(value.autoRepair),
      createdAtMs: assertTimestamp(value.createdAtMs),
      updatedAtMs: assertTimestamp(value.updatedAtMs)
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'invalid graph document'
    throw new Error(`E_GRAPH_CORRUPT: ${expectedId}: ${reason}`)
  }
}

function findNode(graph: DesignRunGraph, nodeId: string): DesignTaskNode {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId)
  if (!node) throw new Error(`E_NODE_NOT_FOUND: ${nodeId}`)
  return node
}

function dependenciesCompleted(graph: DesignRunGraph, node: DesignTaskNode): boolean {
  return node.dependsOn.every((id) => findNode(graph, id).status === 'completed')
}

function staleFamily(graph: DesignRunGraph, targetId: string): Set<string> {
  const stale = new Set([targetId])
  let changed = true
  while (changed) {
    changed = false
    for (const node of graph.nodes) {
      if (!stale.has(node.id) && node.dependsOn.some((id) => stale.has(id))) {
        stale.add(node.id)
        changed = true
      }
    }
  }
  return stale
}

function markStale(graph: DesignRunGraph, ids: ReadonlySet<string>, atMs: number): boolean {
  let changed = false
  for (const node of graph.nodes) {
    if (ids.has(node.id) && node.status !== 'stale') {
      node.status = 'stale'
      node.updatedAtMs = atMs
      changed = true
    }
  }
  return changed
}

function attemptBase(node: DesignTaskNode): string {
  if (attemptIsOriginal(node)) return node.id
  const suffix = `__attempt${node.attempt}`
  return node.id.endsWith(suffix) ? node.id.slice(0, -suffix.length) : node.id
}

function attemptIsOriginal(node: DesignTaskNode): boolean {
  return node.attempt === 1
}

/** One JSON document per graph; this module never executes a runner or an approval. */
export function createDesignRunGraphStore(options: DesignRunGraphStoreOptions): DesignRunGraphStore {
  const now = options.now ?? Date.now
  const graphDir = join(options.appDataDir, 'copilot', 'evidence', 'graphs')
  const locks = new Map<string, Promise<void>>()
  const fileFor = (id: string): string => join(graphDir, `${id}.json`)
  const readNow = (): number => assertTimestamp(now())

  async function exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = locks.get(id) ?? Promise.resolve()
    const result = previous.catch(() => undefined).then(operation)
    const settled = result.then(() => undefined, () => undefined)
    locks.set(id, settled)
    void settled.then(() => {
      if (locks.get(id) === settled) locks.delete(id)
    })
    return result
  }

  async function persist(graph: DesignRunGraph): Promise<void> {
    await writeFileAtomic(fileFor(graph.id), `${canonicalJson(graph)}\n`)
  }

  async function requireGraph(id: string): Promise<DesignRunGraph> {
    const graph = await store.get(id)
    if (!graph) throw new Error(`E_GRAPH_NOT_FOUND: ${id}`)
    return graph
  }

  function touch(graph: DesignRunGraph, atMs: number): void {
    graph.revision += 1
    graph.updatedAtMs = atMs
  }

  const store: DesignRunGraphStore = {
    async create(input) {
      const id = input.id === undefined ? `graph_${randomUUID().replaceAll('-', '')}` : assertGraphId(input.id)
      const sessionId = assertSessionId(input.sessionId)
      return exclusive(id, async () => {
        if (!Array.isArray(input.nodes) || input.nodes.length > MAX_NODES) {
          throw new Error(`E_GRAPH_TOO_LARGE: maximum is ${MAX_NODES} nodes`)
        }
        const atMs = readNow()
        const nodes: DesignTaskNode[] = input.nodes.map((node) => {
          const nodeId = assertNodeId(node.id)
          const kind = assertKind(node.kind)
          const role = assertRole(node.role)
          const dependsOn = assertDependencies(node.dependsOn ?? [])
          const inputRefs = assertRefs(node.inputRefs ?? [], 'INPUT_REFS')
          const baseRevision = assertRevision(node.baseRevision)
          const budget = assertBudget(node.budget)
          const task = node.task === undefined ? undefined : normalizeDesignTaskInvocation(node.task, kind)
          const hashInput = { id: nodeId, kind, role, dependsOn, inputRefs, baseRevision, ...(task ? { task } : {}) }
          return {
            id: nodeId,
            kind,
            role,
            dependsOn,
            inputRefs,
            outputRefs: [],
            baseRevision,
            idempotencyKey: node.idempotencyKey === undefined
              ? defaultIdempotencyKey(hashInput)
              : assertIdempotencyKey(node.idempotencyKey),
            budget,
            ...(task ? { task } : {}),
            status: dependsOn.length === 0 ? 'ready' : 'pending',
            error: null,
            attempt: 1,
            createdAtMs: atMs,
            updatedAtMs: atMs
          }
        })
        assertDag(nodes)
        const graph: DesignRunGraph = {
          schema: GRAPH_SCHEMA,
          graphVersion: GRAPH_VERSION,
          id,
          sessionId,
          revision: 0,
          nodes,
          budget: assertBudget(input.budget ?? { maxModelCalls: MAX_MODEL_CALLS, maxToolCalls: MAX_TOOL_CALLS, maxDurationMs: MAX_DURATION_MS }),
          usage: { modelCalls: 0, toolCalls: 0, elapsedMs: 0 },
          autoRepair: normalizeDesignTaskAutoRepair(input.autoRepair),
          createdAtMs: atMs,
          updatedAtMs: atMs
        }
        const exists = await fs.stat(fileFor(id)).then(() => true).catch((error: unknown) => {
          if (isNotFound(error)) return false
          throw error
        })
        if (exists) throw new Error(`E_GRAPH_EXISTS: ${id}`)
        await persist(graph)
        return clone(graph)
      })
    },

    async get(id) {
      const graphId = assertGraphId(id)
      let text: string
      try {
        text = await fs.readFile(fileFor(graphId), 'utf8')
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
      try {
        return normalizeGraph(JSON.parse(text), graphId)
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('E_GRAPH_CORRUPT:')) throw error
        throw new Error(`E_GRAPH_CORRUPT: ${graphId}`)
      }
    },

    async list(sessionId) {
      const expectedSession = assertSessionId(sessionId)
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(graphDir, { withFileTypes: true })
      } catch (error) {
        if (isNotFound(error)) return []
        throw error
      }
      const graphs: DesignRunGraph[] = []
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const id = entry.name.slice(0, -'.json'.length)
        if (!GRAPH_ID_PATTERN.test(id)) continue
        try {
          const graph = await store.get(id)
          if (graph?.sessionId === expectedSession) graphs.push(graph)
        } catch {
          // A damaged graph is quarantined from list/get of every other graph.
        }
      }
      return graphs.sort((left, right) => left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id))
    },

    async start(graphId, nodeId) {
      const id = assertGraphId(graphId)
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const node = findNode(graph, nodeId)
        if (node.status === 'running') return clone(node)
        // recover deliberately yields pending; a pending node with completed deps is
        // therefore accepted here, but no ordinary pending node can bypass dependencies.
        if (node.status !== 'ready' && node.status !== 'pending') {
          throw new Error(`E_NODE_STATE: cannot start ${node.status} node`)
        }
        if (!dependenciesCompleted(graph, node)) throw new Error('E_DEPENDENCY_NOT_COMPLETED')
        const atMs = readNow()
        node.status = 'running'
        node.updatedAtMs = atMs
        touch(graph, atMs)
        await persist(graph)
        return clone(node)
      })
    },

    async complete(graphId, nodeId, outputRefs, execution) {
      const id = assertGraphId(graphId)
      const refs = assertRefs(outputRefs, 'OUTPUT_REFS')
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const node = findNode(graph, nodeId)
        if (node.status === 'completed') {
          if (canonicalJson(node.outputRefs) === canonicalJson(refs)) return clone(node)
          throw new Error('E_NODE_CONFLICT: completed outputs differ')
        }
        if (node.status !== 'running') throw new Error(`E_NODE_STATE: cannot complete ${node.status} node`)
        const atMs = readNow()
        node.status = 'completed'
        node.outputRefs = refs
        node.error = null
        if (execution !== undefined) node.execution = clone(execution)
        node.updatedAtMs = atMs
        for (const dependent of graph.nodes) {
          if (dependent.status === 'pending' && dependenciesCompleted(graph, dependent)) {
            dependent.status = 'ready'
            dependent.updatedAtMs = atMs
          }
        }
        touch(graph, atMs)
        await persist(graph)
        return clone(node)
      })
    },

    async fail(graphId, nodeId, error, execution) {
      const id = assertGraphId(graphId)
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const node = findNode(graph, nodeId)
        if (node.status === 'failed') return clone(node)
        if (node.status !== 'running' && node.status !== 'waiting-approval') {
          throw new Error(`E_NODE_STATE: cannot fail ${node.status} node`)
        }
        const atMs = readNow()
        node.status = 'failed'
        node.error = boundedError(error)
        if (execution !== undefined) node.execution = clone(execution)
        node.updatedAtMs = atMs
        touch(graph, atMs)
        await persist(graph)
        return clone(node)
      })
    },

    async cancel(graphId, nodeId, reason) {
      const id = assertGraphId(graphId)
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const node = findNode(graph, nodeId)
        if (node.status === 'cancelled') return clone(node)
        if (node.status === 'completed' || node.status === 'failed' || node.status === 'stale') {
          throw new Error(`E_NODE_STATE: cannot cancel ${node.status} node`)
        }
        const atMs = readNow()
        node.status = 'cancelled'
        node.error = boundedError(reason ?? 'Cancelled')
        node.updatedAtMs = atMs
        touch(graph, atMs)
        await persist(graph)
        return clone(node)
      })
    },

    async recover(graphId) {
      const id = assertGraphId(graphId)
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const active = graph.nodes.filter((node) => node.status === 'running' || node.status === 'waiting-approval')
        if (active.length === 0) return graph
        const atMs = readNow()
        for (const node of active) {
          node.status = 'pending'
          // outputRefs/execution/error/timestamps remain as recovery audit data.
          node.updatedAtMs = atMs
        }
        touch(graph, atMs)
        await persist(graph)
        return graph
      })
    },

    async invalidate(graphId, nodeId) {
      const id = assertGraphId(graphId)
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        findNode(graph, nodeId)
        const ids = staleFamily(graph, nodeId)
        if (![...ids].some((nodeId) => findNode(graph, nodeId).status !== 'stale')) return graph
        const atMs = readNow()
        markStale(graph, ids, atMs)
        touch(graph, atMs)
        await persist(graph)
        return graph
      })
    },

    async recordUsage(graphId, delta) {
      const id = assertGraphId(graphId)
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const current = graph.usage ?? { modelCalls: 0, toolCalls: 0, elapsedMs: 0 }
        const next = { ...current }
        for (const key of ['modelCalls', 'toolCalls', 'elapsedMs'] as const) {
          const value = delta[key]
          if (value === undefined) continue
          if (!Number.isSafeInteger(value) || value < 0) throw new Error(`E_USAGE_INVALID: ${key}`)
          next[key] += value
        }
        const atMs = readNow()
        graph.usage = next
        touch(graph, atMs)
        await persist(graph)
        return clone(next)
      })
    },

    async revise(graphId, nodeId, inputRefs, task) {
      const id = assertGraphId(graphId)
      const refs = assertRefs(inputRefs, 'INPUT_REFS')
      return exclusive(id, async () => {
        const graph = await requireGraph(id)
        const old = findNode(graph, nodeId)
        const family = staleFamily(graph, old.id)
        if (graph.nodes.length + family.size > MAX_NODES) throw new Error(`E_GRAPH_TOO_LARGE: maximum is ${MAX_NODES} nodes`)
        const descendants = graph.nodes.filter(node => family.has(node.id) && node.id !== old.id)
        const atMs = readNow()
        markStale(graph, family, atMs)
        const replacements = new Map<string, string>()

        function remapTask(value: unknown): unknown {
          if (typeof value === 'string' && value.startsWith('$ref:')) {
            const [prefix, dependency, ...rest] = value.split(':')
            return `${prefix}:${replacements.get(dependency ?? '') ?? dependency}:${rest.join(':')}`
          }
          if (Array.isArray(value)) return value.map(remapTask)
          if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapTask(item)]))
          return value
        }

        function createAttempt(source: DesignTaskNode, dependsOn: string[], inputRefs: string[], nextTask: DesignTaskNode['task']): DesignTaskNode {
          const base = attemptBase(source)
          const nextAttempt = Math.max(...graph.nodes.filter(node => attemptBase(node) === base).map(node => node.attempt)) + 1
          const newId = assertNodeId(`${base}__attempt${nextAttempt}`, true)
          if (graph.nodes.some(node => node.id === newId)) throw new Error(`E_NODE_DUPLICATE: ${newId}`)
          const hashInput = { id: newId, kind: source.kind, role: source.role, dependsOn, inputRefs, baseRevision: source.baseRevision, ...(nextTask ? { task: nextTask } : {}) }
          return {
            id: newId, kind: source.kind, role: source.role, dependsOn, inputRefs, outputRefs: [],
            baseRevision: source.baseRevision, idempotencyKey: defaultIdempotencyKey(hashInput), budget: { ...source.budget },
            ...(nextTask ? { task: nextTask } : {}),
            status: dependsOn.length === 0 || dependenciesCompleted(graph, { ...source, dependsOn }) ? 'ready' : 'pending',
            error: null, attempt: nextAttempt, createdAtMs: atMs, updatedAtMs: atMs,
          }
        }

        const attempt = createAttempt(old, [...old.dependsOn], refs, task === undefined ? old.task : normalizeDesignTaskInvocation(task, old.kind))
        replacements.set(old.id, attempt.id)
        graph.nodes.push(attempt)
        // 旧分支保留为审计；依赖新输出的下游也必须有自己的新尝试，不能永久停留在 stale。
        for (const descendant of descendants) {
          const dependsOn = descendant.dependsOn.map(dependency => replacements.get(dependency) ?? dependency)
          const nextTask = descendant.task ? normalizeDesignTaskInvocation(remapTask(descendant.task), descendant.kind) : undefined
          // 下游因更上游修复而重跑时，旧诊断和旧 revision 已过期，不能再次注入模型。
          if (nextTask?.type === 'model') delete nextTask.repairContext
          const next = createAttempt(descendant, dependsOn, [...descendant.inputRefs], nextTask)
          replacements.set(descendant.id, next.id)
          graph.nodes.push(next)
        }
        assertDag(graph.nodes)
        touch(graph, atMs)
        await persist(graph)
        return clone(attempt)
      })
    }
  }

  return store
}
