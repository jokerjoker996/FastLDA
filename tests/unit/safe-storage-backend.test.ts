import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: {} }))

import { createSafeStorageBackend } from '../../apps/desktop/src/main/ai/safe-storage-backend'

const ciphertext = Buffer.from('encrypted-test-value').toString('base64')

describe('AI 密钥的系统安全存储适配', () => {
  it('读取 Electron 45 的 result 字段', async () => {
    const backend = createSafeStorageBackend({
      api: {
        decryptStringAsync: async () => ({ result: 'test-secret', shouldReEncrypt: false }),
      },
    })
    await expect(backend.decrypt(ciphertext)).resolves.toBe('test-secret')
  })

  it('兼容旧测试桩的 plainText 字段', async () => {
    const backend = createSafeStorageBackend({
      api: { decryptStringAsync: async () => ({ plainText: 'test-secret' }) },
    })
    await expect(backend.decrypt(ciphertext)).resolves.toBe('test-secret')
  })

  it('空结果明确失败，不继续发送无认证请求', async () => {
    const backend = createSafeStorageBackend({
      api: { decryptStringAsync: async () => ({ shouldReEncrypt: false }) },
    })
    await expect(backend.decrypt(ciphertext)).rejects.toThrow('E_DECRYPT_EMPTY')
  })
})
