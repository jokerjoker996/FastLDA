/**
 * 密钥存储（**只用 safeStorage 异步 API**，总控约束 ③ / 06 §6.1 第 12 项 / A19）。
 *
 * 为什么写成 port + 默认实现的形状：
 * - 内核与纯逻辑包不允许碰 Electron（06 §4.1 R-A），AI 包也只能拿到一个"密钥端口"；
 * - 单测可以在**没有 Electron** 的纯 node 下跑（用一个假 port），
 *   这样"不可用时不写明文"这条最关键的断言才有地方验证。
 *
 * 三条硬规则（违反即门禁失败）：
 * 1) 只用 `isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`，
 *    禁止同步版本（Electron ≥46 已移除，06 §9.1 K17）；
 * 2) 必须在 `app.whenReady()` 之后才能调用；
 * 3) 加密不可用时**绝不落明文**，只返回 `unavailable` 状态给界面显示。
 */

import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { ensureDir, isNotFound } from './atomic-file'

export type SecretAvailability =
  | { available: true; backend: string }
  | { available: false; reason: 'not-ready' | 'no-os-keyring' | 'unsupported-platform' }

/** 加密后端端口：只有主进程提供实现，AI 包只依赖这个接口 */
export interface EncryptionPort {
  isAvailable(): Promise<SecretAvailability>
  encrypt(plain: string): Promise<Buffer>
  decrypt(cipher: Buffer): Promise<string>
}

export interface SecretStore {
  availability(): Promise<SecretAvailability>
  /** 写密钥；不可用时返回 `{ written: false }`，**不写任何东西** */
  setSecret(id: string, plain: string): Promise<{ written: boolean; availability: SecretAvailability }>
  /** 读密钥；不存在或不可用返回 null（调用方按"未配置"处理） */
  getSecret(id: string): Promise<string | null>
  clearSecret(id: string): Promise<void>
  /** 只回布尔，供渲染进程显示"已配置/未配置"（A10：密钥不出主进程） */
  hasSecret(id: string): Promise<boolean>
}

export interface SecretStoreOptions {
  /** 密钥目录（<userData>/secrets），与项目目录、日志目录分离 */
  dir: string
  port: EncryptionPort
}

const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

function assertValidId(id: string): void {
  if (!ID_PATTERN.test(id)) throw new Error(`E_SECRET_ID_INVALID: ${id}`)
}

/**
 * 文件内容 = 加密后的二进制 + 一行 JSON 头（后端名 + 版本），
 * 便于将来换后端时明确拒绝旧格式，而不是静默解不开。
 */
interface SecretFileHeader {
  schema: 'fastlda.secret/v1'
  backend: string
  createdAtMs: number
}

export function createSecretStore(options: SecretStoreOptions): SecretStore {
  const { dir, port } = options

  const fileFor = (id: string): string => join(dir, `${id}.secret`)

  return {
    availability: () => port.isAvailable(),

    async setSecret(id, plain) {
      assertValidId(id)
      const availability = await port.isAvailable()
      if (!availability.available) {
        // 关键：不可用时什么都不写。宁可功能不可用，也不能把明文落到磁盘。
        return { written: false, availability }
      }
      const cipher = await port.encrypt(plain)
      const header: SecretFileHeader = {
        schema: 'fastlda.secret/v1',
        backend: availability.backend,
        createdAtMs: Date.now()
      }
      await ensureDir(dir)
      // 密钥不参与原子写协议以外的任何流程，但仍走 tmp + rename，避免半截文件
      const target = fileFor(id)
      const tmp = `${target}.tmp`
      await fs.writeFile(tmp, Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`, 'utf8'), cipher]))
      await fs.rename(tmp, target)
      return { written: true, availability }
    },

    async getSecret(id) {
      assertValidId(id)
      const availability = await port.isAvailable()
      if (!availability.available) return null
      let raw: Buffer
      try {
        raw = await fs.readFile(fileFor(id))
      } catch (err) {
        if (isNotFound(err)) return null
        throw err
      }
      const newlineAt = raw.indexOf(0x0a)
      if (newlineAt < 0) return null
      try {
        const header = JSON.parse(raw.subarray(0, newlineAt).toString('utf8')) as SecretFileHeader
        if (header.schema !== 'fastlda.secret/v1') return null
        if (header.backend !== availability.backend) {
          // 换了 OS 后端的旧密文解不开，按"未配置"处理，且不删除用户文件
          return null
        }
      } catch {
        return null
      }
      try {
        return await port.decrypt(raw.subarray(newlineAt + 1))
      } catch {
        return null
      }
    },

    async clearSecret(id) {
      assertValidId(id)
      try {
        await fs.unlink(fileFor(id))
      } catch (err) {
        if (!isNotFound(err)) throw err
      }
    },

    async hasSecret(id) {
      assertValidId(id)
      try {
        const stat = await fs.stat(fileFor(id))
        return stat.isFile() && stat.size > 0
      } catch (err) {
        if (isNotFound(err)) return false
        throw err
      }
    }
  }
}

/**
 * Electron 真实实现。**必须在 app.whenReady() 之后构造调用**。
 * 用动态 import 而不是顶层 import，让本文件在纯 node 测试里也能被加载。
 */
export function createElectronEncryptionPort(): EncryptionPort {
  const load = async (): Promise<typeof import('electron').safeStorage> => {
    const electron = await import('electron')
    return electron.safeStorage
  }

  return {
    async isAvailable() {
      const safeStorage = await load()
      // 只认可异步能力查询：同步 isEncryptionAvailable() 在 Electron 46 已移除
      if (typeof safeStorage.isAsyncEncryptionAvailable !== 'function') {
        return { available: false, reason: 'unsupported-platform' }
      }
      const ok = await safeStorage.isAsyncEncryptionAvailable()
      if (!ok) {
        return {
          available: false,
          reason: process.platform === 'linux' ? 'no-os-keyring' : 'unsupported-platform'
        }
      }
      return { available: true, backend: `electron-safeStorage:${process.platform}` }
    },

    async encrypt(plain) {
      const safeStorage = await load()
      const buf = await safeStorage.encryptStringAsync(plain)
      return Buffer.from(buf)
    },

    async decrypt(cipher) {
      const safeStorage = await load()
      // Electron 45 起，`safeStorage.decryptStringAsync()` 返回的是**对象**
      // `{ result: string, shouldReEncrypt: boolean }`，而不是裸字符串
      // （返回 string 的是已废弃的同步 API `decryptString`）。
      // 直接把返回值当 string 交给上层，等于把对象当成"解密后的密钥"往外传：
      // 这不会在编译期以外的任何地方报错，只会在运行期让 AI 认证莫名其妙失败。
      //
      // 类型注记：.d.ts 把该返回值标成 `DecryptStringAsyncReturnValue`（品牌类型，不等于 string），
      // 这里用 `as unknown` 过渡并做运行时校验，避免把 Electron 的类型细节渗进
      // `EncryptionPort` 的公共签名（AI 包只应看到 Promise<string>）。
      const response = (await safeStorage.decryptStringAsync(cipher)) as unknown as
        | { result?: unknown; shouldReEncrypt?: unknown }
        | null
      // 先落到局部变量再判 typeof：对局部 const 的收窄是确定成立的；
      // 而 `typeof a?.b` 之后 `a.b` 是否被收窄依赖控制流分析细节，不值得拿一次全仓复检去赌。
      const plaintext: unknown = response?.result
      if (typeof plaintext !== 'string') {
        throw new Error('E_DECRYPT_INVALID: safeStorage 解密结果不是字符串')
      }
      // TODO(密钥轮换)：`response.shouldReEncrypt === true` 表示密钥已轮换、官方要求
      // "立刻用新密钥重新加密"。重写密文需要 SecretStore 提供 id 与文件路径，
      // 属独立改动，本轮不改公共接口；当前行为：解密结果照常返回，
      // 用户下次保存密钥（setSecret）时自然用新密钥写入。
      return plaintext
    }
  }
}
