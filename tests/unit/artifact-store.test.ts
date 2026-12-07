import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalJson,
  createArtifactStore,
  sha256Canonical
} from '../../apps/desktop/src/main/ai/harness/artifact-store'
import type {
  EvidenceExecution,
  PutArtifactInput
} from '../../apps/desktop/src/main/ai/harness/evidence-types'

const DEFAULT_MAX_BYTES = 1024 * 1024
const FIXTURE_HASH = 'sha256:b79681b4b9d761c26665820473c2029dbc419ac509d32964aec7db0aaec75395'
const FIXTURE_ID = 'artifact_b79681b4b9d761c26665820473c2029dbc419ac509d32964aec7db0aaec75395'
const tempRoots: string[] = []

const execution: EvidenceExecution = {
  runnerId: 'runner-1',
  requestedModel: 'requested-model',
  actualModel: 'actual-model',
  reasoningEffort: 'high',
  modelCalls: 2,
  usage: {
    promptTokens: 10,
    completionTokens: 5,
    cachedTokens: 3
  }
}

function fixtureInput(overrides: Partial<PutArtifactInput> = {}): PutArtifactInput {
  return {
    kind: 'aero-result',
    content: { z: 3, a: [2, 1], nested: { b: true, a: null } },
    sourceRevision: 7,
    producer: { toolVersion: '1.2.3', agentId: 'agent-1', tool: 'solver' },
    parents: [],
    evidence: 'computed',
    execution: {
      ...execution,
      usage: execution.usage === null ? null : { ...execution.usage }
    },
    ...overrides
  }
}

function canonicalArtifactForTest(input: PutArtifactInput): string {
  return canonicalJson({
    kind: input.kind,
    sourceRevision: input.sourceRevision,
    producer: input.producer,
    parents: input.parents ?? [],
    evidence: input.evidence,
    execution: input.execution ?? null,
    content: input.content
  })
}

async function newAppDataDir(): Promise<string> {
  const root = await mkdtemp(join(process.cwd(), '.artifact-store-test-'))
  tempRoots.push(root)
  return join(root, 'app-data')
}

function artifactPath(appDataDir: string, id: string): string {
  return join(appDataDir, 'copilot', 'evidence', 'artifacts', `${id}.json`)
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('canonicalJson', () => {
  it('对象键稳定排序且数组顺序保留', () => {
    // Arrange
    const value = {
      z: 0,
      list: [{ b: 2, a: 1 }, 3],
      a: { z: 2, a: 1 }
    }

    // Act
    const canonical = canonicalJson(value)

    // Assert
    expect(canonical).toBe('{"a":{"a":1,"z":2},"list":[{"a":1,"b":2},3],"z":0}')
    expect(sha256Canonical([1, 2])).not.toBe(sha256Canonical([2, 1]))
  })

  it('允许重复引用但拒绝循环引用', () => {
    // Arrange
    const shared = { b: 2, a: 1 }
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic

    // Act
    const canonical = canonicalJson({ left: shared, right: shared })

    // Assert
    expect(canonical).toBe('{"left":{"a":1,"b":2},"right":{"a":1,"b":2}}')
    expect(() => canonicalJson(cyclic)).toThrow(/E_ARTIFACT_CANONICAL/)
  })

  it.each([
    ['undefined', undefined],
    ['function', () => undefined],
    ['symbol', Symbol('unsupported')],
    ['bigint', 1n],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY]
  ])('拒绝%s', (_name, value) => {
    // Arrange
    const input = { value }

    // Act
    const act = (): string => canonicalJson(input)

    // Assert
    expect(act).toThrow(/E_ARTIFACT_CANONICAL/)
  })
})

describe('ArtifactStore', () => {
  it('固定样例产生固定内容哈希和默认 ID', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir, now: () => 1234 })

    // Act
    const ref = await store.put(fixtureInput())

    // Assert
    expect(ref.contentHash).toBe(FIXTURE_HASH)
    expect(ref.id).toBe(FIXTURE_ID)
    expect(ref.createdAtMs).toBe(1234)
    await expect(store.get(FIXTURE_ID)).resolves.toMatchObject({
      ref: { contentHash: FIXTURE_HASH },
      content: { a: [2, 1], nested: { a: null, b: true }, z: 3 }
    })
    if (process.platform !== 'win32') {
      expect((await stat(artifactPath(appDataDir, ref.id))).mode & 0o777).toBe(0o600)
    }
  })

  it('时间戳不进入内容 hash', async () => {
    // Arrange
    const firstDir = await newAppDataDir()
    const secondDir = await newAppDataDir()
    const firstStore = createArtifactStore({ appDataDir: firstDir, now: () => 100 })
    const secondStore = createArtifactStore({ appDataDir: secondDir, now: () => 999999 })

    // Act
    const first = await firstStore.put(fixtureInput())
    const second = await secondStore.put(fixtureInput())

    // Assert
    expect(first.contentHash).toBe(second.contentHash)
    expect(first.id).toBe(second.id)
    expect(first.createdAtMs).not.toBe(second.createdAtMs)
  })

  it('同 ID 同语义内容幂等并保留原时间戳', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    let timestamp = 1000
    const store = createArtifactStore({ appDataDir, now: () => timestamp })
    const firstInput = fixtureInput({ id: 'stable_artifact' })
    const equivalentInput = fixtureInput({
      id: 'stable_artifact',
      content: { nested: { a: null, b: true }, a: [2, 1], z: 3 },
      producer: { agentId: 'agent-1', tool: 'solver', toolVersion: '1.2.3' }
    })
    const first = await store.put(firstInput)

    // Act
    timestamp = 2000
    const second = await store.put(equivalentInput)

    // Assert
    expect(second).toEqual(first)
    expect(second.createdAtMs).toBe(1000)
    const files = await readdir(join(appDataDir, 'copilot', 'evidence', 'artifacts'))
    expect(files.filter((file) => file.endsWith('.json'))).toHaveLength(1)
  })

  it('并发重复提交只创建一个产物', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    let timestamp = 1000
    const store = createArtifactStore({
      appDataDir,
      now: () => timestamp++
    })

    // Act
    const refs = await Promise.all([
      store.put(fixtureInput()),
      store.put(fixtureInput()),
      store.put(fixtureInput())
    ])

    // Assert
    expect(refs.map((ref) => ref.id)).toEqual([FIXTURE_ID, FIXTURE_ID, FIXTURE_ID])
    expect(refs.map((ref) => ref.createdAtMs)).toEqual([1000, 1000, 1000])
    expect(await store.list()).toHaveLength(1)
  })

  it('同 ID 不同 hash 拒绝且不覆盖原内容', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const original = await store.put(fixtureInput({ id: 'immutable_artifact' }))

    // Act
    const attempt = store.put(fixtureInput({ id: 'immutable_artifact', content: { changed: true } }))

    // Assert
    await expect(attempt).rejects.toMatchObject({ code: 'E_ARTIFACT_CONFLICT' })
    const record = await store.get(original.id)
    expect(record?.ref.contentHash).toBe(FIXTURE_HASH)
    expect(record?.content).toEqual(fixtureInput().content)
  })

  it('接受现存父产物并拒绝缺父、自身父引用和超过 32 个父引用', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const parent = await store.put(fixtureInput({ id: 'parent_artifact' }))
    const tooManyParents = Array.from({ length: 33 }, (_, index) => `parent_${index}`)

    // Act
    const child = await store.put(fixtureInput({ id: 'child_artifact', parents: [parent.id] }))

    // Assert
    expect(child.parents).toEqual([parent.id])
    await expect(store.put(fixtureInput({ parents: ['missing_parent'] }))).rejects.toMatchObject({
      code: 'E_ARTIFACT_PARENT_MISSING'
    })
    await expect(store.put(fixtureInput({ id: 'self_parent', parents: ['self_parent'] }))).rejects.toMatchObject({
      code: 'E_ARTIFACT_INVALID'
    })
    await expect(store.put(fixtureInput({ parents: tooManyParents }))).rejects.toMatchObject({
      code: 'E_ARTIFACT_INVALID'
    })
  })

  it('拒绝非法 evidence、kind、producer、revision、execution 和 usage', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const invalidInputs: Array<[string, PutArtifactInput]> = [
      ['evidence', fixtureInput({ evidence: 'verified' as never })],
      ['kind', fixtureInput({ kind: 'unknown' as never })],
      ['producer', fixtureInput({ producer: { agentId: '', tool: 'solver', toolVersion: '1' } })],
      ['negative revision', fixtureInput({ sourceRevision: -1 })],
      ['non-finite revision', fixtureInput({ sourceRevision: Number.NaN })],
      ['fractional modelCalls', fixtureInput({ execution: { ...execution, modelCalls: 1.5 } })],
      ['negative modelCalls', fixtureInput({ execution: { ...execution, modelCalls: -1 } })],
      [
        'negative usage',
        fixtureInput({
          execution: {
            ...execution,
            usage: { promptTokens: 1, completionTokens: 1, cachedTokens: -1 }
          }
        })
      ],
      [
        'non-finite usage',
        fixtureInput({
          execution: {
            ...execution,
            usage: { promptTokens: Number.POSITIVE_INFINITY, completionTokens: 1, cachedTokens: null }
          }
        })
      ]
    ]

    for (const [name, input] of invalidInputs) {
      // Act
      const attempt = store.put(input)

      // Assert
      await expect(attempt, name).rejects.toMatchObject({ code: 'E_ARTIFACT_INVALID' })
    }
    expect(await store.list()).toEqual([])
  })

  it('默认 1 MiB 规范内容边界可写入且超出一字节拒绝', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const empty = fixtureInput({ content: '' })
    const contentLength = DEFAULT_MAX_BYTES - Buffer.byteLength(canonicalArtifactForTest(empty), 'utf8')
    const exact = fixtureInput({ content: 'x'.repeat(contentLength) })
    const oversized = fixtureInput({ content: 'x'.repeat(contentLength + 1) })
    expect(Buffer.byteLength(canonicalArtifactForTest(exact), 'utf8')).toBe(DEFAULT_MAX_BYTES)

    // Act
    const ref = await store.put(exact)

    // Assert
    expect(ref.id).toMatch(/^artifact_[a-f0-9]{64}$/)
    await expect(store.put(oversized)).rejects.toMatchObject({ code: 'E_ARTIFACT_TOO_LARGE' })
  })

  it('重启后可读回且幂等提交保留原始记录', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const input = fixtureInput({ id: 'restart_artifact' })
    const writer = createArtifactStore({ appDataDir, now: () => 111 })
    const original = await writer.put(input)
    const reader = createArtifactStore({ appDataDir, now: () => 222 })

    // Act
    const record = await reader.get(original.id)
    const repeated = await reader.put(input)
    const refs = await reader.list()

    // Assert
    expect(record).toEqual({ ref: original, content: input.content })
    expect(repeated).toEqual(original)
    expect(repeated.createdAtMs).toBe(111)
    expect(refs).toEqual([original])
    expect(JSON.stringify({ refs, record })).not.toContain(appDataDir)
  })

  it('启动列表跳过损坏文件且 get 明确报告损坏', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const good = await store.put(fixtureInput({ id: 'good_artifact' }))
    await store.put(fixtureInput({ id: 'broken_artifact', content: { broken: false } }))
    await store.put(fixtureInput({ id: 'tampered_artifact', content: { tampered: false } }))
    await writeFile(artifactPath(appDataDir, 'broken_artifact'), '{not-json', 'utf8')
    const tamperedPath = artifactPath(appDataDir, 'tampered_artifact')
    const tampered = JSON.parse(await readFile(tamperedPath, 'utf8')) as { content: unknown }
    tampered.content = { tampered: true }
    await writeFile(tamperedPath, JSON.stringify(tampered), 'utf8')
    const restarted = createArtifactStore({ appDataDir })

    // Act
    const refs = await restarted.list()

    // Assert
    expect(refs).toEqual([good])
    await expect(restarted.get('broken_artifact')).rejects.toMatchObject({ code: 'E_ARTIFACT_CORRUPT' })
    await expect(restarted.get('tampered_artifact')).rejects.toMatchObject({ code: 'E_ARTIFACT_CORRUPT' })
    await expect(restarted.get('absent_artifact')).resolves.toBeNull()
  })

  it('半写临时文件不会被当成完整产物', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const artifactsDir = join(appDataDir, 'copilot', 'evidence', 'artifacts')
    await mkdir(artifactsDir, { recursive: true })
    await writeFile(join(artifactsDir, '.partial_artifact.123.tmp'), '{"ref":', 'utf8')
    await writeFile(join(artifactsDir, 'partial_artifact.json.tmp'), '{"ref":{}}', 'utf8')
    const store = createArtifactStore({ appDataDir })

    // Act
    const refs = await store.list()

    // Assert
    expect(refs).toEqual([])
    await expect(store.get('partial_artifact')).resolves.toBeNull()
  })

  it('所有读写入口拒绝路径穿越和非法 ID', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })

    // Act
    const putAttempt = store.put(fixtureInput({ id: '../escape' }))
    const getAttempt = store.get('../../outside')
    const listAttempt = store.list(['../escape'])

    // Assert
    await expect(putAttempt).rejects.toMatchObject({ code: 'E_ARTIFACT_INVALID_ID' })
    await expect(getAttempt).rejects.toMatchObject({ code: 'E_ARTIFACT_INVALID_ID' })
    await expect(listAttempt).rejects.toMatchObject({ code: 'E_ARTIFACT_INVALID_ID' })
    await expect(store.put(fixtureInput({ id: 'x' }))).rejects.toMatchObject({ code: 'E_ARTIFACT_INVALID_ID' })
    await expect(store.put(fixtureInput({ id: 'x'.repeat(101) }))).rejects.toMatchObject({
      code: 'E_ARTIFACT_INVALID_ID'
    })
  })
})


describe('产物费用元数据', () => {
  it('完整估算随不可变产物保存并在重启后恢复', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const priced: EvidenceExecution = {
      ...execution,
      cost: {
        status: 'estimated', currency: 'CNY', model: 'step-5', modelBasis: 'actual',
        pricingSource: 'stepfun-public-payg-2026-12-07', pricingUrl: 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md',
        totalCny: 0.001, uncachedInputCny: 0.0004, cachedInputCny: 0.0001, outputCny: 0.0005, reason: null,
      },
    }
    // Act
    const ref = await store.put(fixtureInput({ execution: priced }))
    const restored = await createArtifactStore({ appDataDir }).get(ref.id)
    // Assert
    expect(ref.execution?.cost?.totalCny).toBe(0.001)
    expect(restored?.ref.execution?.cost).toEqual(priced.cost)
  })

  it('部分估算不能携带完整总价', async () => {
    // Arrange
    const appDataDir = await newAppDataDir()
    const store = createArtifactStore({ appDataDir })
    const invalid: EvidenceExecution = {
      ...execution,
      cost: {
        status: 'partial', currency: 'CNY', model: 'step-5', modelBasis: 'actual',
        pricingSource: 'stepfun-public-payg-2026-12-07', pricingUrl: 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md',
        totalCny: 1, uncachedInputCny: null, cachedInputCny: null, outputCny: 1, reason: '缺字段',
      },
    }
    // Act / Assert
    await expect(store.put(fixtureInput({ execution: invalid }))).rejects.toMatchObject({ code: 'E_ARTIFACT_INVALID' })
  })
})
