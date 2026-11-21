/**
 * 主进程写盘协议（**唯一写盘者**：06 §4.1 R-F / 05 §5.7 A）。
 *
 * 与 `public/atomic-file.ts` 的关系：那个模块提供"临时文件 → fsync → rename"的通用原子写；
 * 本文件在它之上加**回读校验**（05 §5.7 A 第 5 条）：写完临时文件后先读回来验一遍，
 * 验不过就删临时文件并报错，**目标文件连碰都没碰过**。
 *
 * 这就是"失败不得破坏最后有效设计 / 上次成功导出物"的落地点。
 */

import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { sha256Digest } from '@fastlda/io'
import { toIoError, type IoError } from '@fastlda/io'
import { ensureDir, sha256Hex } from '../public/atomic-file'

export interface VerifyOutcomeLike {
  ok: boolean
  issues: { message: string }[]
}

export interface VerifiedWriteResult {
  path: string
  bytes: number
  /** `sha256:<hex>`（与项目包清单、导出清单同一口径） */
  sha256: string
}

/**
 * 写文件并**先回读校验再提交**。
 *
 * @param targetPath 最终目标（可含中文/空格）
 * @param data 待写字节
 * @param verify 回读校验器（格式级 + 语义级）；返回 `ok:false` 即中止
 * @param tmpDir 临时目录（必须与目标同卷）；省略用目标目录下的 `tmp/`
 */
export async function writeFileVerified(
  targetPath: string,
  data: Uint8Array,
  verify: (readback: Uint8Array) => VerifyOutcomeLike,
  tmpDir?: string
): Promise<VerifiedWriteResult> {
  const dir = dirname(targetPath)
  await ensureDir(dir)
  const scratch = tmpDir ?? join(dir, 'tmp')
  await ensureDir(scratch)

  const suffix = `${process.pid}.${Math.random().toString(16).slice(2, 10)}.tmp`
  const tmpPath = join(scratch, `${basename(targetPath)}.${suffix}`)

  let handle: import('node:fs/promises').FileHandle | undefined
  try {
    handle = await fs.open(tmpPath, 'w')
    await handle.writeFile(Buffer.from(data))
    await handle.sync()
    await handle.close()
    handle = undefined

    // 回读校验（关键）：写出去的东西必须能按同一套规则读回来，否则不算写完
    const readback = new Uint8Array(await fs.readFile(tmpPath))
    if (readback.byteLength !== data.byteLength) {
      throw new Error(
        `E_IO_READBACK_FAILED: 临时文件字节数不符（写入 ${data.byteLength}，回读 ${readback.byteLength}）`
      )
    }
    const outcome = verify(readback)
    if (!outcome.ok) {
      const first = outcome.issues[0]?.message ?? '未知原因'
      throw new Error(`E_VALIDATE_FAILED: 导出的文件未通过回读校验：${first}`)
    }

    await fs.rename(tmpPath, targetPath)
    return { path: targetPath, bytes: data.byteLength, sha256: sha256Digest(data) }
  } catch (err) {
    if (handle) {
      try {
        await handle.close()
      } catch {
        /* 关闭失败不改变主错误 */
      }
    }
    try {
      await fs.unlink(tmpPath)
    } catch {
      /* 临时文件可能本来没建成 */
    }
    throw err
  }
}

/** 读文件并限制大小（防止"选中一个 2 GB 的 STL 把主进程拖死"）。 */
export async function readFileLimited(filePath: string, maxBytes: number): Promise<Uint8Array> {
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) throw new Error(`E_IO_BAD_REQUEST: 不是普通文件：${filePath}`)
  if (stat.size === 0) throw new Error('E_IO_FILE_EMPTY: 文件为空')
  if (stat.size > maxBytes) {
    throw new Error(`E_IO_FILE_TOO_LARGE: 文件 ${stat.size} 字节超过上限 ${maxBytes}`)
  }
  const buffer = await fs.readFile(filePath)
  return new Uint8Array(buffer)
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}

export async function listDirectory(dir: string): Promise<{ name: string; isFile: boolean; mtimeMs: number; size: number }[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    const out: { name: string; isFile: boolean; mtimeMs: number; size: number }[] = []
    for (const entry of entries) {
      const full = join(dir, entry.name)
      try {
        const stat = await fs.stat(full)
        out.push({ name: entry.name, isFile: stat.isFile(), mtimeMs: stat.mtimeMs, size: stat.size })
      } catch {
        /* 竞态删除的文件直接跳过 */
      }
    }
    return out
  } catch {
    return []
  }
}

export async function removeFileIfExists(target: string): Promise<boolean> {
  try {
    await fs.unlink(target)
    return true
  } catch {
    return false
  }
}

export async function readJsonFile<T>(target: string): Promise<T | null> {
  try {
    const text = await fs.readFile(target, 'utf8')
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

/**
 * 把任意异常收敛成 `IoResult` 需要的错误形态。
 * 业务码（`E_XXX:` 前缀）原样透传，文件系统错误映射成 `E_DISK_FULL` 等稳定码。
 */
export function describeError(err: unknown): IoError {
  return toIoError(err)
}

/** 校验器便捷包装：把 `Issues[]` 变成 `VerifyOutcomeLike`。 */
export function verifyFromIssues(issues: readonly { message: string }[]): VerifyOutcomeLike {
  return { ok: issues.length === 0, issues: [...issues] }
}

export { sha256Hex }
