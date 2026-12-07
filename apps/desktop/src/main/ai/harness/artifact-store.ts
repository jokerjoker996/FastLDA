import { createHash, randomBytes } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type {
  ArtifactKind,
  ArtifactProducer,
  ArtifactRecord,
  ArtifactRef,
  ArtifactStore,
  EvidenceCostEstimate,
  EvidenceExecution,
  EvidenceGrade,
  EvidenceTokenUsage,
  PutArtifactInput
} from './evidence-types'

const DEFAULT_MAX_BYTES = 1024 * 1024
const ARTIFACT_ID_PATTERN = /^[A-Za-z0-9_-]{2,100}$/
const ARTIFACT_FILE_PATTERN = /^([A-Za-z0-9_-]{2,100})\.json$/
const CONTENT_HASH_PATTERN = /^sha256:[a-f0-9]{64}$/
const ARTIFACT_SCHEMA = 'fastlda.evidence-artifact/v1' as const

const ARTIFACT_KINDS = new Set<ArtifactKind>([
  'mission',
  'design',
  'geometry-report',
  'aero-result',
  'mass-energy',
  'constraint-report',
  'trade-study'
])
const EVIDENCE_GRADES = new Set<EvidenceGrade>([
  'measured',
  'computed',
  'literature',
  'assumption',
  'missing'
])
const REASONING_EFFORTS = new Set<EvidenceExecution['reasoningEffort']>([
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  null
])

export interface CreateArtifactStoreOptions {
  appDataDir: string
  now?: () => number
  maxBytes?: number
}

interface CanonicalArtifact {
  kind: ArtifactKind
  sourceRevision: number
  producer: ArtifactProducer
  parents: string[]
  evidence: EvidenceGrade
  execution: EvidenceExecution | null
  content: unknown
}

type CodedError = Error & { code: string }

function fail(code: string, message: string): never {
  const error = new Error(`${code}: ${message}`) as CodedError
  error.code = code
  throw error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasCode(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code
}

function canonicalPart(value: unknown, ancestors: Set<object>, path: string): string {
  if (value === null) return 'null'

  switch (typeof value) {
    case 'string':
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) fail('E_ARTIFACT_CANONICAL', `${path} must be a finite number`)
      return JSON.stringify(value)
    case 'undefined':
    case 'function':
    case 'symbol':
    case 'bigint':
      fail('E_ARTIFACT_CANONICAL', `${path} has unsupported type ${typeof value}`)
    case 'object':
      break
    default:
      fail('E_ARTIFACT_CANONICAL', `${path} has an unsupported value`)
  }

  const object = value as object
  if (ancestors.has(object)) fail('E_ARTIFACT_CANONICAL', `${path} contains a circular reference`)
  ancestors.add(object)

  try {
    if (Array.isArray(value)) {
      const parts: string[] = []
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          fail('E_ARTIFACT_CANONICAL', `${path}[${index}] is undefined`)
        }
        parts.push(canonicalPart(value[index], ancestors, `${path}[${index}]`))
      }
      return `[${parts.join(',')}]`
    }

    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      fail('E_ARTIFACT_CANONICAL', `${path} must contain only plain JSON objects`)
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      fail('E_ARTIFACT_CANONICAL', `${path} must not contain symbol keys`)
    }

    const record = value as Record<string, unknown>
    const parts = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalPart(record[key], ancestors, `${path}.${key}`)}`)
    return `{${parts.join(',')}}`
  } finally {
    ancestors.delete(object)
  }
}

/** Deterministic JSON for JSON-safe data: sorted object keys and unchanged array order. */
export function canonicalJson(value: unknown): string {
  return canonicalPart(value, new Set(), '$')
}

function sha256Text(value: string): string {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`
}

export function sha256Canonical(value: unknown): string {
  return sha256Text(canonicalJson(value))
}

function validateArtifactId(value: unknown): string {
  if (typeof value !== 'string' || !ARTIFACT_ID_PATTERN.test(value)) {
    fail('E_ARTIFACT_INVALID_ID', 'Artifact id must contain 2-100 letters, digits, underscores, or hyphens')
  }
  return value
}

function validateNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('E_ARTIFACT_INVALID', `${field} must be a finite non-negative number`)
  }
  return value
}

function validateRequiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('E_ARTIFACT_INVALID', `${field} must be a non-empty string`)
  }
  return value
}

function validateNullableString(value: unknown, field: string): string | null {
  if (value === null) return null
  return validateRequiredString(value, field)
}

function validateKind(value: unknown): ArtifactKind {
  if (typeof value !== 'string' || !ARTIFACT_KINDS.has(value as ArtifactKind)) {
    fail('E_ARTIFACT_INVALID', 'kind is not a supported artifact kind')
  }
  return value as ArtifactKind
}

function validateEvidence(value: unknown): EvidenceGrade {
  if (typeof value !== 'string' || !EVIDENCE_GRADES.has(value as EvidenceGrade)) {
    fail('E_ARTIFACT_INVALID', 'evidence is not a supported evidence grade')
  }
  return value as EvidenceGrade
}

function validateProducer(value: unknown): ArtifactProducer {
  if (!isRecord(value)) fail('E_ARTIFACT_INVALID', 'producer must be an object')
  return {
    agentId: validateRequiredString(value.agentId, 'producer.agentId'),
    tool: validateRequiredString(value.tool, 'producer.tool'),
    toolVersion: validateRequiredString(value.toolVersion, 'producer.toolVersion')
  }
}

function validateUsage(value: unknown): EvidenceTokenUsage | null {
  if (value === null) return null
  if (!isRecord(value)) fail('E_ARTIFACT_INVALID', 'execution.usage must be an object or null')
  return {
    promptTokens:
      value.promptTokens === null ? null : validateNonNegativeNumber(value.promptTokens, 'execution.usage.promptTokens'),
    completionTokens:
      value.completionTokens === null
        ? null
        : validateNonNegativeNumber(value.completionTokens, 'execution.usage.completionTokens'),
    cachedTokens:
      value.cachedTokens === null ? null : validateNonNegativeNumber(value.cachedTokens, 'execution.usage.cachedTokens')
  }
}

function validateNullableCost(value: unknown, field: string): number | null {
  return value === null ? null : validateNonNegativeNumber(value, field)
}

function validateCost(value: unknown): EvidenceCostEstimate | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) fail('E_ARTIFACT_INVALID', 'execution.cost must be an object')
  if (value.status !== 'estimated' && value.status !== 'partial' && value.status !== 'unavailable') fail('E_ARTIFACT_INVALID', 'execution.cost.status is invalid')
  if (value.currency !== 'CNY') fail('E_ARTIFACT_INVALID', 'execution.cost.currency must be CNY')
  if (value.modelBasis !== 'actual' && value.modelBasis !== 'requested') fail('E_ARTIFACT_INVALID', 'execution.cost.modelBasis is invalid')
  const source = validateRequiredString(value.pricingSource, 'execution.cost.pricingSource')
  const url = validateRequiredString(value.pricingUrl, 'execution.cost.pricingUrl')
  if (!url.startsWith('https://')) fail('E_ARTIFACT_INVALID', 'execution.cost.pricingUrl must use HTTPS')
  const totalCny = validateNullableCost(value.totalCny, 'execution.cost.totalCny')
  const uncachedInputCny = validateNullableCost(value.uncachedInputCny, 'execution.cost.uncachedInputCny')
  const cachedInputCny = validateNullableCost(value.cachedInputCny, 'execution.cost.cachedInputCny')
  const outputCny = validateNullableCost(value.outputCny, 'execution.cost.outputCny')
  if (value.status === 'estimated' && (totalCny === null || uncachedInputCny === null || cachedInputCny === null || outputCny === null)) fail('E_ARTIFACT_INVALID', 'estimated cost requires all components')
  if (value.status !== 'estimated' && totalCny !== null) fail('E_ARTIFACT_INVALID', 'partial or unavailable cost cannot have a total')
  return {
    status: value.status,
    currency: 'CNY',
    model: validateNullableString(value.model, 'execution.cost.model'),
    modelBasis: value.modelBasis,
    pricingSource: source,
    pricingUrl: url,
    totalCny,
    uncachedInputCny,
    cachedInputCny,
    outputCny,
    reason: value.reason === null ? null : validateRequiredString(value.reason, 'execution.cost.reason'),
  }
}

function validateExecution(value: unknown): EvidenceExecution {
  if (!isRecord(value)) fail('E_ARTIFACT_INVALID', 'execution must be an object')
  if (typeof value.modelCalls !== 'number' || !Number.isInteger(value.modelCalls) || value.modelCalls < 0) {
    fail('E_ARTIFACT_INVALID', 'execution.modelCalls must be a non-negative integer')
  }
  if (!REASONING_EFFORTS.has(value.reasoningEffort as EvidenceExecution['reasoningEffort'])) {
    fail('E_ARTIFACT_INVALID', 'execution.reasoningEffort is not supported')
  }
  const cost = validateCost(value.cost)
  return {
    runnerId: validateRequiredString(value.runnerId, 'execution.runnerId'),
    requestedModel: validateNullableString(value.requestedModel, 'execution.requestedModel'),
    actualModel: validateNullableString(value.actualModel, 'execution.actualModel'),
    reasoningEffort: value.reasoningEffort as EvidenceExecution['reasoningEffort'],
    modelCalls: value.modelCalls,
    usage: validateUsage(value.usage),
    ...(cost ? { cost } : {}),
  }
}

function validateParents(value: unknown): string[] {
  if (!Array.isArray(value)) fail('E_ARTIFACT_INVALID', 'parents must be an array')
  if (value.length > 32) fail('E_ARTIFACT_INVALID', 'parents must contain at most 32 ids')
  return value.map((parent) => validateArtifactId(parent))
}

function canonicalArtifact(value: CanonicalArtifact): string {
  return canonicalJson({
    kind: value.kind,
    sourceRevision: value.sourceRevision,
    producer: value.producer,
    parents: value.parents,
    evidence: value.evidence,
    execution: value.execution,
    content: value.content
  })
}

function corrupt(id: string): never {
  fail('E_ARTIFACT_CORRUPT', `Artifact ${id} is not a valid immutable record`)
}

function decodeRecord(value: unknown, expectedId: string): ArtifactRecord {
  try {
    if (!isRecord(value) || !isRecord(value.ref)) corrupt(expectedId)
    const rawRef = value.ref
    if (rawRef.schema !== ARTIFACT_SCHEMA) corrupt(expectedId)

    const id = validateArtifactId(rawRef.id)
    if (id !== expectedId) corrupt(expectedId)
    if (typeof rawRef.contentHash !== 'string' || !CONTENT_HASH_PATTERN.test(rawRef.contentHash)) {
      corrupt(expectedId)
    }

    const execution = rawRef.execution === undefined ? null : validateExecution(rawRef.execution)
    const semantic: CanonicalArtifact = {
      kind: validateKind(rawRef.kind),
      sourceRevision: validateNonNegativeNumber(rawRef.sourceRevision, 'sourceRevision'),
      producer: validateProducer(rawRef.producer),
      parents: validateParents(rawRef.parents),
      evidence: validateEvidence(rawRef.evidence),
      execution,
      content: value.content
    }
    if (semantic.parents.includes(id)) corrupt(expectedId)

    const canonical = canonicalArtifact(semantic)
    if (sha256Text(canonical) !== rawRef.contentHash) corrupt(expectedId)

    const ref: ArtifactRef = {
      schema: ARTIFACT_SCHEMA,
      id,
      kind: semantic.kind,
      contentHash: rawRef.contentHash,
      sourceRevision: semantic.sourceRevision,
      producer: semantic.producer,
      parents: semantic.parents,
      evidence: semantic.evidence,
      createdAtMs: validateNonNegativeNumber(rawRef.createdAtMs, 'createdAtMs')
    }
    if (execution !== null) ref.execution = execution
    return { ref, content: semantic.content }
  } catch (error) {
    if (hasCode(error, 'E_ARTIFACT_CORRUPT')) throw error
    corrupt(expectedId)
  }
}

export function createArtifactStore(options: CreateArtifactStoreOptions): ArtifactStore {
  if (!isRecord(options) || typeof options.appDataDir !== 'string' || options.appDataDir.length === 0) {
    fail('E_ARTIFACT_INVALID_OPTIONS', 'appDataDir must be a non-empty string')
  }
  const now = options.now ?? Date.now
  if (typeof now !== 'function') fail('E_ARTIFACT_INVALID_OPTIONS', 'now must be a function')

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  if (typeof maxBytes !== 'number' || !Number.isInteger(maxBytes) || maxBytes < 0) {
    fail('E_ARTIFACT_INVALID_OPTIONS', 'maxBytes must be a non-negative integer')
  }

  const artifactsDir = resolve(options.appDataDir, 'copilot', 'evidence', 'artifacts')
  const putLocks = new Map<string, Promise<void>>()

  async function readArtifact(id: string): Promise<ArtifactRecord | null> {
    let raw: string
    try {
      raw = await readFile(join(artifactsDir, `${id}.json`), 'utf8')
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return null
      throw error
    }

    try {
      return decodeRecord(JSON.parse(raw), id)
    } catch (error) {
      if (hasCode(error, 'E_ARTIFACT_CORRUPT')) throw error
      corrupt(id)
    }
  }

  async function get(id: string): Promise<ArtifactRecord | null> {
    return readArtifact(validateArtifactId(id))
  }

  async function list(ids?: readonly string[]): Promise<ArtifactRef[]> {
    if (ids !== undefined) {
      if (!Array.isArray(ids)) fail('E_ARTIFACT_INVALID_ID', 'ids must be an array')
      const refs: ArtifactRef[] = []
      const seen = new Set<string>()
      for (const rawId of ids) {
        const id = validateArtifactId(rawId)
        if (seen.has(id)) continue
        seen.add(id)
        try {
          const record = await readArtifact(id)
          if (record !== null) refs.push(record.ref)
        } catch (error) {
          if (!hasCode(error, 'E_ARTIFACT_CORRUPT')) throw error
        }
      }
      return refs
    }

    let entries
    try {
      entries = await readdir(artifactsDir, { withFileTypes: true })
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return []
      throw error
    }

    const refs: ArtifactRef[] = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const match = ARTIFACT_FILE_PATTERN.exec(entry.name)
      if (match === null) continue
      try {
        const record = await readArtifact(match[1])
        if (record !== null) refs.push(record.ref)
      } catch (error) {
        if (!hasCode(error, 'E_ARTIFACT_CORRUPT')) throw error
      }
    }
    return refs.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  }

  async function putUnlocked(input: PutArtifactInput, requestedId: string | undefined): Promise<ArtifactRef> {
    if (!isRecord(input)) fail('E_ARTIFACT_INVALID', 'input must be an object')

    const semantic: CanonicalArtifact = {
      kind: validateKind(input.kind),
      sourceRevision: validateNonNegativeNumber(input.sourceRevision, 'sourceRevision'),
      producer: validateProducer(input.producer),
      parents: validateParents(input.parents ?? []),
      evidence: validateEvidence(input.evidence),
      execution: input.execution === undefined ? null : validateExecution(input.execution),
      content: input.content
    }
    const canonical = canonicalArtifact(semantic)
    if (Buffer.byteLength(canonical, 'utf8') > maxBytes) {
      fail('E_ARTIFACT_TOO_LARGE', `Canonical artifact exceeds ${maxBytes} bytes`)
    }

    const contentHash = sha256Text(canonical)
    const id = requestedId ?? `artifact_${contentHash.slice('sha256:'.length)}`
    if (semantic.parents.includes(id)) fail('E_ARTIFACT_INVALID', 'parents must not contain the artifact itself')

    // Parse the canonical bytes so later caller mutation cannot detach content from its hash.
    const snapshot = JSON.parse(canonical) as CanonicalArtifact
    const existing = await readArtifact(id)
    if (existing !== null) {
      if (existing.ref.contentHash !== contentHash || canonicalArtifact({
        kind: existing.ref.kind,
        sourceRevision: existing.ref.sourceRevision,
        producer: existing.ref.producer,
        parents: existing.ref.parents,
        evidence: existing.ref.evidence,
        execution: existing.ref.execution ?? null,
        content: existing.content
      }) !== canonical) {
        fail('E_ARTIFACT_CONFLICT', `Artifact ${id} already contains different content`)
      }
      return existing.ref
    }

    for (const parent of semantic.parents) {
      if (await readArtifact(parent) === null) {
        fail('E_ARTIFACT_PARENT_MISSING', `Parent artifact ${parent} does not exist`)
      }
    }

    const createdAtMs = validateNonNegativeNumber(now(), 'createdAtMs')
    const ref: ArtifactRef = {
      schema: ARTIFACT_SCHEMA,
      id,
      kind: snapshot.kind,
      contentHash,
      sourceRevision: snapshot.sourceRevision,
      producer: snapshot.producer,
      parents: snapshot.parents,
      evidence: snapshot.evidence,
      createdAtMs
    }
    if (snapshot.execution !== null) ref.execution = snapshot.execution

    const serialized = canonicalJson({ ref, content: snapshot.content })
    await mkdir(artifactsDir, { recursive: true, mode: 0o700 })
    const temporaryPath = join(
      artifactsDir,
      `.${id}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
    )
    const finalPath = join(artifactsDir, `${id}.json`)
    let handle: Awaited<ReturnType<typeof open>> | null = null

    try {
      handle = await open(temporaryPath, 'wx', 0o600)
      await handle.writeFile(serialized, 'utf8')
      await handle.sync()
      await handle.close()
      handle = null
      await rename(temporaryPath, finalPath)
    } catch (error) {
      if (handle !== null) await handle.close().catch(() => undefined)
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }

    return ref
  }

  async function put(input: PutArtifactInput): Promise<ArtifactRef> {
    if (!isRecord(input)) fail('E_ARTIFACT_INVALID', 'input must be an object')
    const requestedId = input.id === undefined ? undefined : validateArtifactId(input.id)

    // The default id needs the semantic hash; validation and hashing are repeated only for this branch.
    // A temporary lock key keeps concurrent identical generated puts serialized as well.
    let lockId = requestedId
    if (lockId === undefined) {
      const probe = canonicalArtifact({
        kind: validateKind(input.kind),
        sourceRevision: validateNonNegativeNumber(input.sourceRevision, 'sourceRevision'),
        producer: validateProducer(input.producer),
        parents: validateParents(input.parents ?? []),
        evidence: validateEvidence(input.evidence),
        execution: input.execution === undefined ? null : validateExecution(input.execution),
        content: input.content
      })
      lockId = `artifact_${sha256Text(probe).slice('sha256:'.length)}`
    }

    const predecessor = putLocks.get(lockId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const tail = predecessor.then(() => gate)
    putLocks.set(lockId, tail)

    await predecessor
    try {
      return await putUnlocked(input, requestedId)
    } finally {
      release()
      if (putLocks.get(lockId) === tail) putLocks.delete(lockId)
    }
  }

  return { put, get, list }
}
