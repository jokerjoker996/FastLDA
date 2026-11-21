/**
 * 工程脚本共用小工具。**零第三方依赖**：脚本本身不能成为"装不上就跑不了"的瓶颈。
 *
 * 约定：所有脚本都用 `process.exitCode` 而不是 `process.exit()`，让 stdout 写完之后再退出
 * （Windows 管线下 `process.exit()` 偶尔会截断输出，导致证据缺失）。
 */

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 仓库根（scripts/ 的上一级） */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export const C = {
  red: (s) => `\u001b[31m${s}\u001b[0m`,
  green: (s) => `\u001b[32m${s}\u001b[0m`,
  yellow: (s) => `\u001b[33m${s}\u001b[0m`,
  cyan: (s) => `\u001b[36m${s}\u001b[0m`,
  dim: (s) => `\u001b[2m${s}\u001b[0m`
}

export function rel(p) {
  return relative(repoRoot, p).replace(/\\/g, '/')
}

export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

/** 读 JSON；不存在返回 null（门禁脚本必须能在"还没生成产物"的干净仓库里跑） */
export function readJsonIfExists(filePath) {
  try {
    return readJson(filePath)
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
}

export function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export function exists(p) {
  try {
    statSync(p)
    return true
  } catch {
    return false
  }
}

export function isDir(p) {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * 递归遍历文件（跳过 node_modules / 构建产物 / .git）。
 * @param {string} root
 * @param {(absPath: string) => boolean} [filter]
 * @returns {string[]} 绝对路径
 */
export function walkFiles(root, filter) {
  /** @type {string[]} */
  const out = []
  const skip = new Set(['node_modules', '.git', 'out', 'dist', 'dist-test', 'coverage'])
  const visit = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.keep') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue
        visit(full)
      } else if (entry.isFile()) {
        if (!filter || filter(full)) out.push(full)
      }
    }
  }
  visit(root)
  return out
}

/** @param {string} root @param {RegExp} re */
export function walkFilesMatching(root, re) {
  return walkFiles(root, (file) => re.test(file))
}

/**
 * 去掉行尾注释（保守版）。
 *
 * 为什么需要：本仓各领域注释写得很密，常见 `applyCommands({ now }) // 不用 Date.now()` 这种
 * "把禁用符号当反例写进注释"的写法。若不剔除行尾注释，门禁会把注释里的示例当成真违规——
 * 这是**误报**，会让 `pnpm verify` 因为一句解释而变红。
 *
 * 保守规则：只有 `//` 之前**没有引号**且前面不是 `:` 时才截断。
 * 宁可漏掉（注释里藏真代码是不可能的）也不要把 `'https://…'` 这类字符串当成注释起点。
 */
function stripTrailingComment(line) {
  const idx = line.indexOf('//')
  if (idx < 0) return line
  const before = line.slice(0, idx)
  if (/['"`]/.test(before)) return line
  if (before.endsWith(':')) return line
  return before
}

/**
 * 极简源文件扫描：逐行返回 `{ file, line, text }`。
 * 不做正则转义拼装，避免"看起来能扫"却漏掉多行 import。
 * 判定用的是**剔除行尾注释后的代码片段**（见 stripTrailingComment），报告里回显原始行便于人看。
 */
export function grepSource(files, patterns) {
  /** @type {{file:string,line:number,text:string,rule:string}[]} */
  const hits = []
  for (const file of files) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (line === undefined) continue
      // 跳过整行注释，减少假阳性
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue
      // 再剔除**行尾注释**后判定：见 stripTrailingComment 的说明（本轮修掉的误报源）
      const code = stripTrailingComment(line)
      for (const rule of patterns) {
        if (rule.re.test(code)) hits.push({ file, line: i + 1, text: trimmed, rule: rule.id })
      }
    }
  }
  return hits
}

/** 一个轻量结果收集器：所有门禁脚本共用同一份输出格式，便于 grep 证据 */
export function createReport(title) {
  const failures = []
  const warnings = []
  const notes = []
  return {
    fail(msg, detail) {
      failures.push(detail ? `${msg} — ${detail}` : msg)
    },
    warn(msg) {
      warnings.push(msg)
    },
    note(msg) {
      notes.push(msg)
    },
    get failed() {
      return failures.length > 0
    },
    /** @param {string} [extra] 额外收尾说明（如跳过清单） */
    summarize(extra) {
      console.log('')
      console.log(C.cyan(`── ${title} ──`))
      for (const note of notes) console.log(C.dim(`  · ${note}`))
      for (const warning of warnings) console.log(C.yellow(`  ⚠ ${warning}`))
      for (const failure of failures) console.log(C.red(`  ✗ ${failure}`))
      if (extra) console.log(C.dim(`  ${extra}`))
      if (failures.length === 0) {
        console.log(C.green(`  ✓ 通过${warnings.length > 0 ? `（${warnings.length} 条警告）` : ''}`))
      } else {
        console.log(C.red(`  ✗ 失败：${failures.length} 项`))
      }
      return failures.length === 0
    }
  }
}
