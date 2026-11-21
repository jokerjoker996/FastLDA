/**
 * 主进程的文件端口实现：配置 JSON 与密钥密文
 *
 * 只做三件事：原子写（临时文件 + rename）、目录按需创建、路径穿越防护。
 * 密钥**明文永不经过这里**：`writeSecret` 收到的已经是 `SecretBackendPort.encrypt` 的输出。
 */

import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ConfigFilePort, SecretFilePort } from '@fastlda/ai'
import { assertSafeProviderId } from './paths'

/** 配置读取上限（防止被塞进一个巨大文件/设备文件） */
const CONFIG_MAX_BYTES = 4 * 1024 * 1024

export interface AtomicWriteOptions {
  /** 同目录临时文件名后缀 */
  tempSuffix?: string
}

export async function atomicWriteFile(
  filePath: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const suffix = options.tempSuffix ?? '.tmp'
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}${suffix}`
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, filePath)
  } catch (error) {
    // 失败时清掉临时文件，不留半成品（与 01 §6.6 的原子写语义一致）
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export function createJsonConfigFile(filePath: string): ConfigFilePort {
  return {
    async read() {
      try {
        const handle = await open(filePath, 'r')
        try {
          const stat = await handle.stat()
          if (stat.size > CONFIG_MAX_BYTES) {
            throw new Error(`配置文件过大（${stat.size} 字节），拒绝读取`)
          }
          return await handle.readFile({ encoding: 'utf8' })
        } finally {
          await handle.close()
        }
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async write(content) {
      await atomicWriteFile(filePath, content)
    },
  }
}

export function createEncryptedSecretFiles(options: {
  secretsDir: string
  secretFileOf: (providerId: string) => string
}): SecretFilePort {
  return {
    async read(providerId) {
      const filePath = options.secretFileOf(assertSafeProviderId(providerId))
      try {
        const content = await readFile(filePath, { encoding: 'utf8', flag: 'r' })
        const trimmed = content.trim()
        return trimmed.length === 0 ? null : trimmed
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async write(providerId, ciphertextBase64) {
      const filePath = options.secretFileOf(assertSafeProviderId(providerId))
      // 权限 0600：只有当前用户可读写（Windows 上由 DPAPI 提供实际保护）
      await atomicWriteFile(filePath, `${ciphertextBase64}\n`)
    },
    async remove(providerId) {
      const filePath = options.secretFileOf(assertSafeProviderId(providerId))
      await rm(filePath, { force: true })
    },
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

/** 目录可写自检（启动时调用一次；失败只降级，不阻塞设计功能） */
export async function ensureDirectory(dirPath: string): Promise<boolean> {
  try {
    await mkdir(dirPath, { recursive: true })
    await open(dirPath, constants.W_OK)
      .then((handle) => handle.close())
      .catch(() => undefined)
    return true
  } catch {
    return false
  }
}
