/**
 * 脱敏与密钥保护（04 §5.8；验收 A2 / A3 / A19 的单元级证据）
 *
 * 断言口径：磁盘上不得出现明文；日志里不得出现密钥键；配置里只允许 `secretRef`。
 */

import { describe, expect, it } from 'vitest'
import {
  REDACTED,
  assertNoSecretFields,
  createFakeSecretBackend,
  createMemorySecretFiles,
  createSafeLogger,
  createSecretManager,
  createUnavailableSecretBackend,
  describeSecretStrength,
  findSecretFieldPaths,
  redactForLog,
  redactText,
  redactValue,
  scanDiagnosticsBundle,
} from '../src/index'
import type { SecretBackendPort, SecretBackendStatus } from '../src/index'
import { createFakeClock, silentLogger } from './helpers'

const CANARY = 'sk-test-LEAKCANARY-0001'

describe('脱敏器', () => {
  it('替换 Bearer / sk- / AKIA 形态，不残留密钥片段', () => {
    const text = `Authorization: Bearer ${CANARY} and AKIAIOSFODNN7EXAMPLE also sk-abcdefgh12345678`
    const safe = redactText(text)
    expect(safe).toContain(REDACTED)
    expect(safe).not.toContain('LEAKCANARY')
    expect(safe).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(safe).not.toContain('abcdefgh12345678')
  })

  it('深脱敏替换敏感键的值，但保留 secretRef 这类引用', () => {
    const redacted = redactValue({
      apiKey: 'short-value',
      nested: { token: 'abc', password: 'p' },
      secretRef: 'secret://prov_test0001/apiKey',
      name: '本地 Ollama',
    }) as Record<string, unknown>

    expect(redacted.apiKey).toBe(REDACTED)
    expect((redacted.nested as Record<string, unknown>).token).toBe(REDACTED)
    expect((redacted.nested as Record<string, unknown>).password).toBe(REDACTED)
    expect(redacted.secretRef).toBe('secret://prov_test0001/apiKey')
    expect(redacted.name).toBe('本地 Ollama')
  })

  it('配置结构检查：检出密钥字段、放过 secretRef', () => {
    expect(findSecretFieldPaths({ apiKey: 'x' })).toEqual(['apiKey'])
    expect(findSecretFieldPaths({ auth: { secretRef: 'secret://p/apiKey', mode: 'bearer' } })).toEqual([])
    expect(() => assertNoSecretFields({ token: 'x' }, 'ai-providers.json')).toThrow(/密钥字段/)
  })

  it('日志字段长度受限且脱敏', () => {
    const long = `${CANARY}${'x'.repeat(4096)}`
    const safe = redactForLog(long, 128)
    expect(safe.length).toBeLessThanOrEqual(128 + 32)
    expect(safe).not.toContain('LEAKCANARY')
  })

  it('诊断包扫描：命中 canary 即判定不安全', () => {
    const result = scanDiagnosticsBundle(
      [
        { name: 'ai-20260101.jsonl', content: `{ "event": "x", "note": "${CANARY}" }` },
        { name: 'config.json', content: '{ "secretRef": "secret://p/apiKey" }' },
      ],
      [CANARY],
    )
    expect(result.safe).toBe(false)
    expect(result.hits[0]?.file).toBe('ai-20260101.jsonl')
    expect(result.hits[0]?.kinds).toContain('canary')
  })

  it('密钥强度提示不记录、不泄漏', () => {
    expect(describeSecretStrength('').ok).toBe(false)
    expect(describeSecretStrength('short').ok).toBe(false)
    expect(describeSecretStrength('has space in it').ok).toBe(false)
    expect(describeSecretStrength(CANARY).ok).toBe(true)
  })
})

describe('安全日志器', () => {
  it('丢弃请求/响应原文类字段，保留结构性字段', () => {
    const clock = createFakeClock()
    const logger = createSafeLogger({ clock })
    logger.log({
      event: 'ai.model.call_ok',
      timestampMs: clock.now(),
      providerId: 'prov_test0001',
      model: 'test-model',
      latencyMs: 123,
      status: 200,
      text: '这是用户原文',
      body: '{"secret":"x"}',
      stderr: 'raw stderr',
      apiKey: CANARY,
    })

    const record = logger.records()[0]
    expect(record).toBeDefined()
    expect(record?.providerId).toBe('prov_test0001')
    expect(record?.latencyMs).toBe(123)
    expect(record?.text).toBeUndefined()
    expect(record?.body).toBeUndefined()
    expect(record?.stderr).toBeUndefined()
    expect(record?.apiKey).toBe(REDACTED)
    expect(JSON.stringify(record)).not.toContain('LEAKCANARY')
  })
})

describe('密钥管理', () => {
  it('落盘内容不是明文，且读回可用', async () => {
    const files = createMemorySecretFiles()
    const manager = createSecretManager({
      backend: createFakeSecretBackend({ canPersist: true, backend: 'dpapi' }),
      files,
      logger: silentLogger,
    })

    const result = await manager.set('prov_test0001', CANARY)
    expect(result.persisted).toBe(true)

    const snapshot = files.snapshot()
    const stored = snapshot.prov_test0001
    expect(typeof stored).toBe('string')
    expect(stored).not.toContain(CANARY)
    expect(JSON.stringify(snapshot)).not.toContain('LEAKCANARY')

    expect(await manager.has('prov_test0001')).toBe(true)
    const used = await manager.use('prov_test0001', async (secret) => secret)
    expect(used).toBe(CANARY)
  })

  it('后端不可用时不落盘，只保留本次运行（并明确告知）', async () => {
    const files = createMemorySecretFiles()
    const manager = createSecretManager({
      backend: createUnavailableSecretBackend(),
      files,
      logger: silentLogger,
    })

    const result = await manager.set('prov_test0001', CANARY)
    expect(result.persisted).toBe(false)
    expect(result.message).toContain('本次运行')
    expect(files.snapshot()).toEqual({})
    expect(manager.isEphemeral('prov_test0001')).toBe(true)

    const used = await manager.use('prov_test0001', async (secret) => secret)
    expect(used).toBe(CANARY)
  })

  it('basic_text 后端（等同明文保护）被拒绝落盘', async () => {
    const files = createMemorySecretFiles()
    const manager = createSecretManager({
      // 后端自称可以持久化，但 basic_text 必须被守住
      backend: createFakeSecretBackend({ canPersist: true, backend: 'basic_text' }),
      files,
      logger: silentLogger,
    })
    const result = await manager.set('prov_test0001', CANARY)
    expect(result.persisted).toBe(false)
    expect(files.snapshot()).toEqual({})
  })

  it('shouldReEncrypt 时读后重写密文', async () => {
    let encryptCounter = 0
    const rotatingBackend: SecretBackendPort = {
      async status(): Promise<SecretBackendStatus> {
        return { canPersist: true, backend: 'dpapi', reEncryptRequired: true, message: '需要轮换' }
      },
      async encrypt(plaintext: string) {
        encryptCounter += 1
        return `cipher(#${encryptCounter}):${plaintext.length}`
      },
      async decrypt(ciphertext: string) {
        // 只校验形状，返回固定明文（本用例关注"是否重写了密文"）
        if (!ciphertext.startsWith('cipher(')) throw new Error('格式不符')
        return CANARY
      },
    }

    // 初始密文里编码的长度必须与 decrypt 返回的明文长度一致（CANARY 的长度），
    // 否则"重加密写回"的断言会拿错的基线比较。
    const canaryLength = Array.from(CANARY).length
    const files = createMemorySecretFiles({ prov_test0001: `cipher(#0):${canaryLength}` })
    const manager = createSecretManager({ backend: rotatingBackend, files, logger: silentLogger })

    await manager.use('prov_test0001', async () => undefined)
    expect(encryptCounter).toBe(1)
    expect(files.snapshot().prov_test0001).toBe(`cipher(#1):${canaryLength}`)
  })

  it('空密钥被拒绝；删除后 has 为 false', async () => {
    const files = createMemorySecretFiles()
    const manager = createSecretManager({
      backend: createFakeSecretBackend(),
      files,
      logger: silentLogger,
    })
    await expect(manager.set('prov_test0001', '   ')).rejects.toThrow(/不能为空/)

    await manager.set('prov_test0001', CANARY)
    expect(await manager.has('prov_test0001')).toBe(true)
    await manager.remove('prov_test0001')
    expect(await manager.has('prov_test0001')).toBe(false)
    expect(files.snapshot()).toEqual({})
  })
})
