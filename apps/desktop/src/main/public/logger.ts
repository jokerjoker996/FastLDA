/**
 * 主进程日志（脱敏）。
 *
 * 为什么自己写而不是引 electron-log：首版主进程刻意保持**零外置运行时依赖**
 * （见 electron.vite.config.ts 注释），少一个依赖就少一处 engines/ESM 互操作风险
 * （06 §9.1 K15/K16）。日志需求只有两条：落盘可排查 + 绝不泄露密钥。
 *
 * 脱敏规则（对应 06 §5.4 密钥边界、A10 用例）：
 * 任何形如 `sk-...`、`Bearer ...`、`"apiKey": "..."` 的片段在**写盘前**被替换。
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

/** 密钥类文本的替换表；顺序有意义（长的先替换） */
const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{6,}\b/g, 'sk-***REDACTED***'],
  [/\b(sk|pk|api[_-]?key|token|secret)[-_A-Za-z0-9]*\s*[:=]\s*"[^"]*"/gi, '$1:"***REDACTED***"'],
  [/\bBearer\s+[A-Za-z0-9._-]{6,}/gi, 'Bearer ***REDACTED***']
]

/** 去掉所有可能泄露密钥的片段。导出给测试直接断言。 */
export function redactSecrets(input: string): string {
  let out = input
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement)
  return out
}

export interface Logger {
  debug(msg: string, detail?: unknown): void
  info(msg: string, detail?: unknown): void
  warn(msg: string, detail?: unknown): void
  error(msg: string, detail?: unknown): void
  /** 日志文件路径（未落盘时为 null） */
  readonly filePath: string | null
}

export interface LoggerOptions {
  /** 日志文件绝对路径；省略则只写 stderr（测试与纯 node 场景） */
  filePath?: string
  level?: LogLevel
  /** 供测试断言用的内存镜像（可选） */
  sink?: string[]
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? 'info'
  const threshold = LEVEL_ORDER[level]
  let fileReady = false

  const write = (lvl: LogLevel, msg: string, detail?: unknown): void => {
    if (LEVEL_ORDER[lvl] < threshold) return
    const stamp = new Date().toISOString()
    let line = `[${stamp}] ${lvl.toUpperCase()} ${msg}`
    if (detail !== undefined) {
      try {
        line += ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`
      } catch {
        line += ' [unserializable detail]'
      }
    }
    line = redactSecrets(line)

    options.sink?.push(line)
    // eslint-disable-next-line no-console -- 主进程日志的唯一出口
    console[lvl === 'debug' ? 'log' : lvl](line)

    if (options.filePath) {
      try {
        if (!fileReady) {
          mkdirSync(dirname(options.filePath), { recursive: true })
          fileReady = true
        }
        appendFileSync(options.filePath, `${line}\n`, 'utf8')
      } catch {
        // 日志写盘失败不得影响主流程（也不得把密钥打到 stderr 之外的地方）
        fileReady = false
      }
    }
  }

  return {
    debug: (m, d) => write('debug', m, d),
    info: (m, d) => write('info', m, d),
    warn: (m, d) => write('warn', m, d),
    error: (m, d) => write('error', m, d),
    filePath: options.filePath ?? null
  }
}
