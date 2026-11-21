/**
 * 原子写盘协议（**主进程是唯一写盘者**：06 §4.1 R-F / 05 §6.4）。
 *
 * 协议固定：`tmp/<target>.<pid>.<rand>.tmp` → 写 → `fsync` → `rename` 覆盖目标。
 * 任何一步失败都保留目标文件原状（rename 之前目标从未被触碰）。
 *
 * 这里刻意不引 `write-file-atomic`：首版主进程保持零外置运行时依赖，
 * 而这套协议本身就是 06 §5.4 要求实现的东西，几十行、可单测、无 engines 版本约束。
 */

import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export interface AtomicWriteResult {
  /** 最终目标文件绝对路径 */
  path: string
  /** 写入字节数 */
  bytes: number
  /** 写入内容的 sha256（十六进制，无前缀） */
  sha256: string
}

/** 计算 sha256；导出给"旁车清单"与 golden 指纹复用 */
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** 递归建目录；已存在不报错 */
export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
}

/**
 * 原子写一个文件。
 *
 * @param targetPath 最终目标路径（可含中文/空格，不做任何编码假设）
 * @param data 字符串按 UTF-8 写入；Uint8Array 原样写入
 * @param tmpDir 指定临时目录（必须与目标同卷才能保证 rename 原子性）；
 *               省略时用目标文件所在目录下的 `tmp/`
 */
export async function writeFileAtomic(
  targetPath: string,
  data: Uint8Array | string,
  tmpDir?: string
): Promise<AtomicWriteResult> {
  const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  const dir = dirname(targetPath)
  await ensureDir(dir)

  const scratch = tmpDir ?? join(dir, 'tmp')
  await ensureDir(scratch)

  const suffix = `${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  const tmpPath = join(scratch, `${basename(targetPath)}.${suffix}`)

  let handle: import('node:fs/promises').FileHandle | undefined
  try {
    handle = await fs.open(tmpPath, 'w')
    await handle.writeFile(payload)
    // fsync 是"原子写"和"看起来写完了"的分界线：不做 fsync 的话断电后可能留空文件。
    await handle.sync()
    await handle.close()
    handle = undefined
    await fs.rename(tmpPath, targetPath)
  } catch (err) {
    if (handle) {
      try {
        await handle.close()
      } catch {
        /* 关闭失败不改变主错误 */
      }
    }
    // 清掉半成品，避免 tmp/ 里留垃圾（06 §6.6.1 的残留清理是第二道防线）
    try {
      await fs.unlink(tmpPath)
    } catch {
      /* 临时文件可能本来就没建成 */
    }
    throw err
  }

  return { path: targetPath, bytes: payload.byteLength, sha256: sha256Hex(payload) }
}

/** 原子写 JSON（2 空格缩进 + 结尾换行：让 diff 可读、让 golden 比对稳定） */
export async function writeJsonAtomic(
  targetPath: string,
  value: unknown,
  tmpDir?: string
): Promise<AtomicWriteResult> {
  return writeFileAtomic(targetPath, `${JSON.stringify(value, null, 2)}\n`, tmpDir)
}

/** 读 JSON；文件不存在返回 null（调用方自行决定是"首次启动"还是"损坏"） */
export async function readJsonIfExists<T>(filePath: string): Promise<T | null> {
  try {
    const text = await fs.readFile(filePath, 'utf8')
    return JSON.parse(text) as T
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

export function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  )
}

/**
 * 清理临时目录里的残留文件（06 §6.6.1：启动时删除 mtime 超过 24h 的，**不删快照**）。
 * @returns 被删除的文件数
 */
export async function cleanupStaleTemp(
  tmpDir: string,
  olderThanMs = 24 * 60 * 60 * 1000,
  nowMs = Date.now()
): Promise<number> {
  let names: string[]
  try {
    names = await fs.readdir(tmpDir)
  } catch (err) {
    if (isNotFound(err)) return 0
    throw err
  }

  let removed = 0
  for (const name of names) {
    const full = join(tmpDir, name)
    try {
      const stat = await fs.stat(full)
      if (!stat.isFile()) continue
      if (nowMs - stat.mtimeMs > olderThanMs) {
        await fs.unlink(full)
        removed += 1
      }
    } catch {
      /* 单个文件失败不影响其它文件清理 */
    }
  }
  return removed
}
