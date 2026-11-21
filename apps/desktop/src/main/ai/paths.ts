/**
 * AI 配置与密钥在本机的落位（主进程）
 *
 * ```
 * <appData>/FastLDA/
 * ├─ ai-providers.json        # ProviderProfile[]（无密钥，可读、可备份）
 * ├─ secrets/<id>.key.enc     # safeStorage 加密后的密文（base64 单行）
 * └─ logs/ai-YYYYMMDD.jsonl   # 脱敏后的运行记录
 * ```
 * 三条约束：① 配置存**应用级**目录、**不进项目包**；② 密文与配置**分文件**；
 * ③ 本模块只算路径，不做任何 I/O（I/O 在 `json-config-file` / `secret-files`）。
 */

import { join } from 'node:path'

export interface AiPaths {
  /** `<appData>/FastLDA` */
  root: string
  /** 服务配置文件 */
  providersFile: string
  /** 密钥目录 */
  secretsDir: string
  /** 单个服务的密文文件 */
  secretFile(providerId: string): string
  /** 日志目录 */
  logsDir: string
  /** 某天的日志文件（`YYYYMMDD`） */
  logFile(dayStamp: string): string
}

/** 只允许 `[A-Za-z0-9_-]` 的 id 才能拼进文件名（防路径穿越） */
export function assertSafeProviderId(providerId: string): string {
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(providerId)) {
    throw new Error(`非法的 providerId：${providerId}`)
  }
  return providerId
}

export function createAiPaths(appDataDir: string): AiPaths {
  const root = join(appDataDir, 'FastLDA')
  const secretsDir = join(root, 'secrets')
  const logsDir = join(root, 'logs')
  return {
    root,
    providersFile: join(root, 'ai-providers.json'),
    secretsDir,
    logsDir,
    secretFile: (providerId) => join(secretsDir, `${assertSafeProviderId(providerId)}.key.enc`),
    logFile: (dayStamp) => join(logsDir, `ai-${dayStamp}.jsonl`),
  }
}

/** `YYYYMMDD`（本地时间；日志按天轮转） */
export function dayStampOf(timestampMs: number): string {
  const date = new Date(timestampMs)
  const year = date.getFullYear().toString().padStart(4, '0')
  const month = (date.getMonth() + 1).toString().padStart(2, '0')
  const day = date.getDate().toString().padStart(2, '0')
  return `${year}${month}${day}`
}
