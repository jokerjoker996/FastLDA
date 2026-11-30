/**
 * Electron `safeStorage` 适配（**唯一** import `electron` 的 AI 文件）
 *
 * 硬约束（06 §5.4 / §6.4.3 P14 / 04 §2.2b）：
 * 1. **只用异步 API** `isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`；
 *    同步 API 已废弃并将在 Electron 46 移除，本仓脚本门禁禁止其符号出现；
 * 2. 必须在 `app.whenReady()` 之后调用（本模块不做时序判断，由组合根保证）；
 * 3. Linux 无密钥环时后端会回落到 `basic_text`（≈ 硬编码口令加密）→ **拒绝落盘**；
 * 4. `shouldReEncrypt`（密钥轮换 / 后端迁移）交给 `SecretManager` 处理。
 *
 * 安全语义必须如实告知用户（04 §2.2b）：Windows 的 DPAPI 只防**其他用户**，
 * **不防同一用户空间的其他程序**；界面文案不得用"已加密"暗示绝对安全。
 */

import { safeStorage } from 'electron'
import type { SecretBackendKind, SecretBackendPort, SecretBackendStatus } from '@fastlda/ai'

/**
 * 只声明用到的异步方法，并按可选处理：这样 Electron 大版本差异不会在编译期炸掉，
 * 运行时通过能力检测决定可用性（缺失即"不可安全保存"）。
 */
interface SafeStorageAsyncLike {
  isAsyncEncryptionAvailable?: () => Promise<boolean>
  encryptStringAsync?: (plainText: string) => Promise<Buffer>
  decryptStringAsync?: (encrypted: Buffer) => Promise<
    | string
    | { result?: string; plainText?: string; shouldReEncrypt?: boolean }
  >
  getSelectedStorageBackend?: () => string
}

const BACKEND_MAP: Record<string, SecretBackendKind> = {
  basic_text: 'basic_text',
  gnome_libsecret: 'gnome-libsecret',
  kwallet: 'kwallet',
  kwallet5: 'kwallet',
  kwallet6: 'kwallet',
  keychain: 'keychain',
  dpapi: 'dpapi',
  unknown: 'unknown',
}

function mapBackend(raw: string | undefined): SecretBackendKind {
  if (raw === undefined) return process.platform === 'win32' ? 'dpapi' : process.platform === 'darwin' ? 'keychain' : 'unknown'
  return BACKEND_MAP[raw] ?? 'unknown'
}

export interface SafeStorageBackendOptions {
  /** 测试或特殊宿主可注入替身；默认使用 Electron 的 `safeStorage` */
  api?: SafeStorageAsyncLike
}

export function createSafeStorageBackend(options: SafeStorageBackendOptions = {}): SecretBackendPort {
  const api = (options.api ?? (safeStorage as unknown as SafeStorageAsyncLike))

  function selectedBackend(): SecretBackendKind {
    try {
      return mapBackend(api.getSelectedStorageBackend?.())
    } catch {
      return 'unknown'
    }
  }

  return {
    async status(): Promise<SecretBackendStatus> {
      const backend = selectedBackend()

      if (typeof api.isAsyncEncryptionAvailable !== 'function') {
        return {
          canPersist: false,
          backend,
          message: '当前 Electron 版本没有异步 safeStorage 接口：密钥只在本次运行有效',
        }
      }

      let available = false
      try {
        available = await api.isAsyncEncryptionAvailable()
      } catch {
        available = false
      }

      if (!available) {
        return {
          canPersist: false,
          backend,
          message: '本机无法使用系统密钥服务：密钥只在本次运行有效（不会以明文落盘）',
        }
      }

      if (backend === 'basic_text') {
        return {
          canPersist: false,
          backend,
          message: '系统没有可用的密钥环（回落到 basic_text）：密钥只在本次运行有效',
        }
      }

      return {
        canPersist: true,
        backend,
        message:
          backend === 'dpapi'
            ? '密钥由 Windows DPAPI 保护（仅本机本用户可解密，不防同一用户下的其他程序）'
            : '密钥由系统密钥服务保护',
      }
    },

    async encrypt(plaintext: string): Promise<string> {
      if (typeof api.encryptStringAsync !== 'function') {
        throw new Error('异步加密接口不可用')
      }
      const encrypted = await api.encryptStringAsync(plaintext)
      return Buffer.from(encrypted).toString('base64')
    },

    async decrypt(ciphertextBase64: string): Promise<string> {
      if (typeof api.decryptStringAsync !== 'function') {
        throw new Error('异步解密接口不可用')
      }
      const buffer = Buffer.from(ciphertextBase64, 'base64')
      const response = await api.decryptStringAsync(buffer)
      const plaintext = typeof response === 'string'
        ? response
        : response.result ?? response.plainText ?? ''
      if (!plaintext) throw new Error('E_DECRYPT_EMPTY：系统密钥服务返回了空密钥')
      return plaintext
    },
  }
}

/** 供组合根在 `app.whenReady()` 之后记录一次后端状态（不含任何密文） */
export async function describeSafeStorage(backend: SecretBackendPort): Promise<string> {
  const status = await backend.status()
  return `${status.backend}/${status.canPersist ? 'persist' : 'memory-only'}`
}
