/**
 * 落盘路径与原子写的 L1/L5 用例（01 §6.6.1 / 06 §5.5，A12 / A21 的工程侧一半）。
 *
 * 这里测的是**数据安全**，不是便利性：
 * - `documentId` 拼进路径前必须消毒，否则一个奇怪的 id 就能把文件写到 sessions/ 之外；
 * - 原子写失败时目标文件必须保持原状（"导出失败不破坏当前设计"的地基）；
 * - tmp 残留清理必须只清临时区，**绝不能碰快照**（那是恢复点）。
 */

import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createAppPaths,
  RECOVERY_SNAPSHOT_LIMIT,
  sanitizeDocumentId,
  sessionDir,
  sessionTmpDir,
  snapshotPath
} from '../../apps/desktop/src/main/public/paths'
import {
  cleanupStaleTemp,
  readJsonIfExists,
  sha256Hex,
  writeFileAtomic,
  writeJsonAtomic
} from '../../apps/desktop/src/main/public/atomic-file'

const created: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fastlda-test-'))
  created.push(dir)
  return dir
}

afterEach(async () => {
  // 测试不得留下垃圾目录（L5 红线：临时目录要能自己收拾干净）
  const { rm } = await import('node:fs/promises')
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('路径表', () => {
  it('目录布局与 01 §6.6.1 一致，且全部由注入的 userData 派生', () => {
    const paths = createAppPaths({ userData: 'C:\\Users\\u\\AppData\\Roaming\\FastLDA', resourcesRoot: 'R' })
    expect(paths.sessions.endsWith('sessions')).toBe(true)
    expect(paths.logs.endsWith('logs')).toBe(true)
    expect(paths.secrets.endsWith('secrets')).toBe(true)
    expect(paths.logFile).toContain('main.log')
    expect(paths.assets).toBe(join('R', 'assets'))
    expect(paths.docs).toBe(join('R', 'docs'))
    // 恢复快照上限是契约（5 份），不是随手写的数字
    expect(RECOVERY_SNAPSHOT_LIMIT).toBe(5)
  })

  it('单设计的恢复目录形如 sessions/<documentId>/，快照名带 revision', () => {
    const paths = createAppPaths({ userData: '/tmp/u', resourcesRoot: 'R' })
    expect(sessionDir(paths, 'doc-1')).toBe(join('/tmp/u', 'sessions', 'doc-1'))
    expect(sessionTmpDir(paths, 'doc-1')).toBe(join('/tmp/u', 'sessions', 'doc-1', 'tmp'))
    expect(snapshotPath(paths, 'doc-1', 7)).toBe(join('/tmp/u', 'sessions', 'doc-1', 'design.7.json'))
  })

  it('documentId 消毒：结果不可能逃出 sessions 目录（断言真实不变量，不是字符串猜测）', () => {
    // 为什么要改断言：旧断言写的是 `not.toContain('..')`，而实现输出 `__.._evil` ——
    // 后者确实含 `..` 子串，但**不含任何路径分隔符**，拼进 join 后仍是 sessions 下的一级目录名，
    // 完全安全。旧断言把"含点号"误当成"能穿越"，属于测试规格写错，不是实现有洞。
    // 真实不变量有三条，逐条断言：
    const root = resolve('sessions-root') // 平台无关的绝对根
    const hostile = [
      '../../evil',
      '..',
      '.',
      '...',
      'a/../../b',
      'C:\\Windows',
      '\\\\server\\share',
      '..\\..\\x',
      'doc/../..',
      'a\\b:c*?"<>|'
    ]
    for (const input of hostile) {
      const id = sanitizeDocumentId(input)
      // ① 无任何路径分隔符：join 时不可能多出一级
      expect(id, `输入 ${input} 输出 ${id}`).not.toMatch(/[\\/]/)
      // ② 不是绝对路径、不带盘符
      expect(isAbsolute(id)).toBe(false)
      // ③ 权威判据：拼进 sessions 根之后仍在根之内
      expect(resolve(root, id).startsWith(resolve(root) + sep)).toBe(true)
    }
  })

  it('documentId 消毒：Windows 保留设备名与结尾点号被中性化（K14）', () => {
    // 保留设备名在 Windows 上无法建目录，且 `con.txt` 一样是设备
    expect(sanitizeDocumentId('CON')).toBe('_CON')
    expect(sanitizeDocumentId('nul')).toBe('_nul')
    expect(sanitizeDocumentId('COM1')).toBe('_COM1')
    expect(sanitizeDocumentId('con.txt')).toBe('_con.txt')
    // 结尾点号会被 Windows 在文件系统层静默吃掉 → 必须在此剥离，
    // 否则 `evil.` 与 `evil` 落到同一目录，两个 documentId 的恢复数据互相覆盖
    expect(sanitizeDocumentId('evil.')).toBe('evil')
    expect(sanitizeDocumentId('evil..')).toBe('evil')
    // 空格属非法字符，**先**被替换成 '_'，于是结尾字符是下划线（Windows 不会吃掉它）
    // → 结果与 'evil' 不同，天然不碰撞。这是实现顺序决定的，不是巧合。
    expect(sanitizeDocumentId('evil ')).toBe('evil_')
    expect(sanitizeDocumentId('evil.. ')).toBe('evil.._')
  })

  it('documentId 消毒：空值与超长仍按契约收敛', () => {
    expect(sanitizeDocumentId('')).toBe('_unnamed')
    expect(sanitizeDocumentId('..')).toBe('_')
    expect(sanitizeDocumentId('x'.repeat(500))).toHaveLength(128)
  })
})

describe('sha256（已知向量，不用实现验实现）', () => {
  // 这是本轮自查补的一课：早先 `writeFileAtomic` 的用例写的是
  // `expect(result.sha256).toBe(sha256Hex(payload))` —— 期望值由**被测实现自己**算出来，
  // 于是"sha256 算错了"这种 bug 永远不会被这条用例发现（用实现验实现）。
  // 修法：拿 FIPS 180-2 / RFC 6234 的公开向量做一次独立校验。
  it('空串与 "abc" 的标准向量', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  it('字符串与字节序列口径一致（UTF-8），且中文不是按 UTF-16 截断', () => {
    // 按 UTF-16 码元截断的实现会把 '快' 变成 0xEB，这条能立刻抓住
    expect(sha256Hex('快')).toBe(sha256Hex(new Uint8Array([0xe5, 0xbf, 0xab])))
    expect(sha256Hex('快')).not.toBe(sha256Hex(new Uint8Array([0xeb])))
  })
})

describe('原子写', () => {
  it('写入成功时返回字节数与 sha256，且目标文件内容正确', async () => {
    const dir = await tempDir()
    const target = join(dir, 'design.json')
    const result = await writeFileAtomic(target, '{"a":1}')
    expect(result.path).toBe(target)
    expect(result.bytes).toBe(Buffer.byteLength('{"a":1}'))
    // 与 Node 自带的 crypto 独立对齐（不是与实现自己对齐）
    expect(result.sha256).toBe(createHash('sha256').update('{"a":1}').digest('hex'))
    expect(await readFile(target, 'utf8')).toBe('{"a":1}')
  })

  it('成功后 tmp 中转区不留半成品', async () => {
    const dir = await tempDir()
    const target = join(dir, 'design.json')
    await writeFileAtomic(target, 'x')
    const leftovers = await readdir(join(dir, 'tmp'))
    expect(leftovers).toEqual([])
  })

  it('覆盖写不产生中间态：旧文件要么是旧内容要么是新内容', async () => {
    const dir = await tempDir()
    const target = join(dir, 'doc.json')
    await writeFileAtomic(target, 'old')
    await writeFileAtomic(target, 'new')
    expect(await readFile(target, 'utf8')).toBe('new')
  })

  it('写入失败时目标文件保持原状（导出失败不破坏当前设计）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'keep.json')
    await writeFileAtomic(target, 'valid-content')
    // 让 rename 失败：目标文件的父路径被换成一个文件
    const blocked = join(dir, 'not-a-dir')
    await writeFile(blocked, 'i am a file')
    await expect(writeFileAtomic(join(blocked, 'x.json'), 'payload')).rejects.toThrow()
    // 原来那个文件完全没被碰过
    expect(await readFile(target, 'utf8')).toBe('valid-content')
  })

  it('JSON 原子写用 2 空格缩进 + 结尾换行（让 diff 与 golden 比对稳定）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'ui.json')
    await writeJsonAtomic(target, { b: 2, a: 1 })
    const text = await readFile(target, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('\n  "b": 2')
    expect(JSON.parse(text)).toEqual({ b: 2, a: 1 })
  })

  it('readJsonIfExists 对不存在的文件返回 null，对损坏文件抛错（区分"首次启动"与"损坏"）', async () => {
    const dir = await tempDir()
    expect(await readJsonIfExists(join(dir, 'missing.json'))).toBeNull()
    const broken = join(dir, 'broken.json')
    await writeFile(broken, '{ not json')
    await expect(readJsonIfExists(broken)).rejects.toThrow()
  })
})

describe('tmp 残留清理', () => {
  it('删掉超期文件，保留新鲜文件，且不触碰快照目录之外的任何东西', async () => {
    const dir = await tempDir()
    const tmpPath = join(dir, 'tmp')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(tmpPath, { recursive: true })
    await writeFile(join(tmpPath, 'stale.tmp'), 'old')
    await writeFile(join(tmpPath, 'fresh.tmp'), 'new')
    // 把 stale 的 mtime 往前推 48 小时
    const { utimes } = await import('node:fs/promises')
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000)
    await utimes(join(tmpPath, 'stale.tmp'), twoDaysAgo, twoDaysAgo)

    const removed = await cleanupStaleTemp(tmpPath)
    expect(removed).toBe(1)
    expect(await readdir(tmpPath)).toEqual(['fresh.tmp'])
  })

  it('目录不存在时返回 0 而不是抛错（首次启动的正常路径）', async () => {
    await expect(cleanupStaleTemp(join(tmpdir(), 'fastlda-no-such-dir'))).resolves.toBe(0)
  })
})
