/**
 * 密钥存储与日志脱敏的用例（06 §5.4 / §6.1 第 12 项，A10 / A19 / R25）。
 *
 * 这两块是**合规与信任的底线**，因此断言写得比功能用例狠：
 * - 加密不可用时**一个字节都不许写**（宁可功能不可用，也不能明文落盘）；
 * - 密钥文件里不得出现明文（直接对字节做包含判断，不看"看起来加密了"）；
 * - 日志脱敏在**写盘前**完成，不是写完之后再补。
 */

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSecretStore,
  type EncryptionPort,
  type SecretAvailability
} from '../../apps/desktop/src/main/public/safe-secret-store'
import { redactSecrets } from '../../apps/desktop/src/main/public/logger'

const created: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fastlda-secret-'))
  created.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** 假加密后端：前缀 + 反转，故意"很弱"，只为验证流程与"不落明文" */
const availablePort: EncryptionPort = {
  isAvailable: async (): Promise<SecretAvailability> => ({ available: true, backend: 'fake:v1' }),
  // 假"加密"：前缀 + base64。**刻意不把明文原样写进文件**——否则下面
  // "落盘文件里不含明文"那条断言会自己打自己的脸：这个假后端一开始就是"加密后仍是明文"，
  // 导致用例必然失败（本轮自查发现，属于测试自身缺陷而不是实现缺陷）。
  encrypt: async (plain) => Buffer.from(`fake:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
  decrypt: async (cipher) => {
    const text = cipher.toString('utf8')
    if (!text.startsWith('fake:')) throw new Error('bad cipher')
    return Buffer.from(text.slice('fake:'.length), 'base64').toString('utf8')
  }
}

const unavailablePort: EncryptionPort = {
  isAvailable: async (): Promise<SecretAvailability> => ({ available: false, reason: 'not-ready' }),
  encrypt: async () => {
    throw new Error('E_ENCRYPT_UNAVAILABLE：不可用时不得被调用')
  },
  decrypt: async () => {
    throw new Error('E_DECRYPT_UNAVAILABLE')
  }
}

describe('密钥存储', () => {
  it('可用时能写入、读回、判断存在性并清除', async () => {
    const dir = await tempDir()
    const store = createSecretStore({ dir, port: availablePort })

    await expect(store.hasSecret('openai')).resolves.toBe(false)
    const written = await store.setSecret('openai', 'sk-test-do-not-leak-xxxx')
    expect(written.written).toBe(true)
    await expect(store.hasSecret('openai')).resolves.toBe(true)
    await expect(store.getSecret('openai')).resolves.toBe('sk-test-do-not-leak-xxxx')

    await store.clearSecret('openai')
    await expect(store.hasSecret('openai')).resolves.toBe(false)
    await expect(store.getSecret('openai')).resolves.toBeNull()
  })

  it('落盘文件里不含明文（A10：全盘检索不得命中密钥串）', async () => {
    const dir = await tempDir()
    const store = createSecretStore({ dir, port: availablePort })
    await store.setSecret('openai', 'sk-test-do-not-leak-xxxx')

    const files = await readdir(dir)
    expect(files).toEqual(['openai.secret'])
    const raw = await readFile(join(dir, 'openai.secret'), 'utf8')
    expect(raw).not.toContain('sk-test-do-not-leak-xxxx')
  })

  it('加密不可用时不写任何文件，且返回可读状态（绝不退化为明文）', async () => {
    const dir = await tempDir()
    const store = createSecretStore({ dir, port: unavailablePort })
    const result = await store.setSecret('openai', 'sk-test-do-not-leak-xxxx')
    expect(result.written).toBe(false)
    expect(result.availability.available).toBe(false)
    // 目录可能还没被创建；创建了也必须是空的
    const files = await readdir(dir).catch(() => [] as string[])
    expect(files).toEqual([])
    await expect(store.getSecret('openai')).resolves.toBeNull()
  })

  it('非法 secretId 抛错（id 会拼进文件名，必须挡住路径穿越）', async () => {
    const dir = await tempDir()
    const store = createSecretStore({ dir, port: availablePort })
    await expect(store.setSecret('../evil', 'x')).rejects.toThrow(/E_SECRET_ID_INVALID/)
    await expect(store.setSecret('', 'x')).rejects.toThrow()
  })

  it('换了加密后端后旧密文按"未配置"处理，且不删除用户文件', async () => {
    const dir = await tempDir()
    const writer = createSecretStore({ dir, port: availablePort })
    await writer.setSecret('openai', 'sk-old')

    const otherBackendPort: EncryptionPort = {
      isAvailable: async () => ({ available: true, backend: 'fake:v2' }),
      encrypt: async (plain) => Buffer.from(plain, 'utf8'),
      decrypt: async (cipher) => cipher.toString('utf8')
    }
    const reader = createSecretStore({ dir, port: otherBackendPort })
    await expect(reader.getSecret('openai')).resolves.toBeNull()
    await expect(reader.hasSecret('openai')).resolves.toBe(true) // 文件还在，语义是"解不开"
  })
})

describe('日志脱敏', () => {
  it('sk- 密钥串被替换', () => {
    expect(redactSecrets('key=sk-test-do-not-leak-xxxx end')).not.toContain('sk-test-do-not-leak-xxxx')
  })

  it('Bearer 令牌被替换', () => {
    expect(redactSecrets('Authorization: Bearer abcdef123456')).not.toContain('abcdef123456')
  })

  it('key: "值" 形式被替换，普通日志不被误伤', () => {
    const redacted = redactSecrets('apiKey: "topsecret" 其它字段 rotorCount: 4')
    expect(redacted).not.toContain('topsecret')
    expect(redacted).toContain('rotorCount: 4')
  })
})
