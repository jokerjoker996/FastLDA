#!/usr/bin/env node
/**
 * 内置 Node 与依赖 `engines` 对齐门禁（06 §2.5，总控约束 ②，A18 / P12 / R28）。
 *
 * 关键口径（写死在代码里，避免执行阶段用开发机 Node 冒充判定基准）：
 *   判定基准是 **Electron 内置的 Node**，不是 `node -v` 的输出。
 *   开发机 Node 24 满足 `engines`，不代表 Electron 里的 Node 也满足——后者是 24.x 但可能更旧。
 *
 * 输出三列：包名 / `engines.node` / 模块格式（ESM-only 的包在 CJS 主进程里 `require` 会崩，
 * 这是 K16 的实测点，所以格式必须一起记录进 build-manifest）。
 *
 * 用法：
 *   node scripts/check-node-engines.mjs
 *   node scripts/check-node-engines.mjs --json   # 机器可读，供 build-manifest 汇总
 */

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { C, createReport, exists, readJsonIfExists, repoRoot } from './lib/util.mjs'
import { ELECTRON_RUNTIME } from './lib/electron-runtime.mjs'

// 运行时版本表的唯一副本在 scripts/lib/electron-runtime.mjs（build-manifest 也用它）

/** 解析 `major.minor.patch`；缺省段按 0 处理 */
function parseVersion(text) {
  const m = String(text).trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2] ?? 0), patch: Number(m[3] ?? 0) }
}

function compare(a, b) {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  return a.patch - b.patch
}

/**
 * 极简 semver 范围判定：支持 `||` 分组与 `>=` `>` `<=` `<` `^` `~` 精确版本。
 * 刻意不引 semver 包：门禁脚本必须零依赖（否则"装不上就查不了"）。
 */
export function satisfies(version, range) {
  if (!range || typeof range !== 'string' || range.trim() === '' || range === '*') return true
  const target = parseVersion(version)
  if (!target) return false

  return range.split('||').some((group) => {
    // npm 的 engines 常写为 `>= 22.12.0`，运算符与版本之间的空格不代表两个条件。
    const comparators = group.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/).filter(Boolean)
    if (comparators.length === 0) return true
    return comparators.every((raw) => {
      const token = raw.trim()
      if (token === '' || token === '*') return true
      const m = token.match(/^(\^|~|>=|<=|>|<|=)?\s*(.+)$/)
      if (!m) return false
      const op = m[1] ?? '='
      const base = parseVersion(m[2])
      if (!base) return false

      if (op === '=') return compare(target, base) === 0
      if (op === '>=') return compare(target, base) >= 0
      if (op === '>') return compare(target, base) > 0
      if (op === '<=') return compare(target, base) <= 0
      if (op === '<') return compare(target, base) < 0
      if (op === '^') {
        const upper = base.major > 0 ? { major: base.major + 1, minor: 0, patch: 0 } : { major: 1, minor: 0, patch: 0 }
        return compare(target, base) >= 0 && compare(target, upper) < 0
      }
      // ~
      const upper = { major: base.major, minor: base.minor + 1, patch: 0 }
      return compare(target, base) >= 0 && compare(target, upper) < 0
    })
  })
}

const jsonMode = process.argv.includes('--json')
const report = createReport('内置 Node / engines 对齐')

const rootPkg = readJsonIfExists(join(repoRoot, 'package.json')) ?? {}
const electronVersion = String(rootPkg.devDependencies?.electron ?? '').replace(/^[^\d]*/, '')
const electronMajor = Number(electronVersion.split('.')[0])

const runtime = ELECTRON_RUNTIME[electronMajor]
if (!runtime) {
  report.warn(
    `Electron ${electronVersion || '（未声明）'} 的运行时表未登记`,
    '换大版本后必须在 06 §2.5 实测内置 Node/Chromium 并补 ELECTRON_RUNTIME，禁止沿用旧结论'
  )
}

/**
 * 参与判定的包。
 *
 * **关键区分（本轮自查修正的误报源）**：只有 **运行时依赖** 会被 Electron 内置的 Node 加载，
 * `devDependencies`（vite / typescript / electron-builder / vitest…）跑在**构建机的 Node** 上，
 * 它们的 `engines` 与内置 Node 毫无关系。早先的实现对所有 devDependency 一视同仁地判"不满足即失败"，
 * 会让 `pnpm verify` 因为一个构建工具的 `engines` 变红——那是错的门禁，不是错的依赖。
 * 因此：运行时依赖不满足 → 失败；devDependency 不满足 → 仅告警并列表。
 */
const runtimeNames = new Set()
const desktopPkg = readJsonIfExists(join(repoRoot, 'apps', 'desktop', 'package.json')) ?? {}
for (const dep of Object.keys(rootPkg.dependencies ?? {})) runtimeNames.add(dep)
for (const dep of Object.keys(desktopPkg.dependencies ?? {})) runtimeNames.add(dep)
// workspace 包自身声明的外部运行时依赖（例如 packages/ai 的 openai）
const packagesRoot = join(repoRoot, 'packages')
const packageDirs = exists(packagesRoot) ? readdirSync(packagesRoot, { withFileTypes: true }) : []
for (const pkgDir of packageDirs) {
  if (!pkgDir.isDirectory()) continue
  const meta = readJsonIfExists(join(packagesRoot, pkgDir.name, 'package.json'))
  for (const [dep, range] of Object.entries(meta?.dependencies ?? {})) {
    if (dep.startsWith('@fastlda/') || String(range).startsWith('workspace:')) continue
    runtimeNames.add(dep)
  }
}

const candidates = new Set(runtimeNames)
for (const dep of Object.keys(rootPkg.devDependencies ?? {})) candidates.add(dep)
for (const dep of Object.keys(desktopPkg.devDependencies ?? {})) candidates.add(dep)

const rows = []
let installedCount = 0

for (const dep of [...candidates].sort()) {
  const isRuntime = runtimeNames.has(dep)
  const meta = readJsonIfExists(join(repoRoot, 'node_modules', dep, 'package.json'))
  if (!meta) {
    rows.push({ name: dep, isRuntime, installed: false, engines: null, format: null, verdict: 'unknown' })
    continue
  }
  installedCount += 1
  const engines = typeof meta.engines?.node === 'string' ? meta.engines.node : null
  const format = meta.type === 'module' ? 'ESM-only' : meta.exports || meta.main ? 'dual/CJS' : 'CJS'
  const verdict = runtime && engines ? (satisfies(runtime.node, engines) ? 'ok' : 'fail') : 'unknown'
  rows.push({ name: dep, isRuntime, installed: true, version: meta.version, engines, format, verdict })
}

if (runtime) {
  report.note(`Electron ${electronVersion} 内置 Node ${runtime.node} / Chromium ${runtime.chromium}（判定基准）`)
} else {
  report.note(`Electron ${electronVersion}：内置 Node 未知，本轮只输出各包 engines，不做判定`)
}
report.note(`开发机 Node ${process.versions.node}（**不作为判定基准**，只作对照）`)

if (!jsonMode) {
  const pad = (s, n) => String(s ?? '').padEnd(n)
  console.log('')
  console.log(C.dim(`  ${pad('包', 24)}${pad('engines.node', 34)}${pad('格式', 12)}判定`))
  for (const row of rows) {
    const verdict =
      row.verdict === 'ok'
        ? C.green('满足')
        : row.verdict === 'fail'
          ? C.red('不满足')
          : C.dim('未安装/不适用')
    console.log(`  ${pad(row.name, 24)}${pad(row.engines ?? '—', 34)}${pad(row.format ?? '—', 12)}${verdict}`)
  }
}

for (const row of rows) {
  if (row.verdict === 'fail' && row.isRuntime) {
    // 只有运行时依赖会被 Electron 内置的 Node 加载 → 不满足即失败（约束 ② 的正题）
    report.fail(
      `${row.name} 的 engines.node=${row.engines} 不满足内置 Node ${runtime?.node}`,
      '整族降级并重新核查降级版本的许可（06 §2.5 降级触发条件）'
    )
  } else if (row.verdict === 'fail') {
    // 构建工具（vite/typescript/vitest…）跑在构建机 Node 上，与内置 Node 无关 → 只告警
    report.warn(
      `${row.name}（devDependency）的 engines.node=${row.engines} 不满足内置 Node ${runtime?.node}；构建期依赖不参与运行期判定`
    )
  }
  if (row.format === 'ESM-only' && row.verdict === 'ok') {
    report.warn(`${row.name} 是 ESM-only：主进程若为 CJS 且外置该依赖会 require 失败（K16），本项目已选择"打进 bundle"`)
  }
}

if (installedCount === 0) {
  report.note('node_modules 里没有任何候选包：依赖尚未安装，本轮只验证运行时表与判定逻辑')
}

if (jsonMode) {
  console.log(
    JSON.stringify(
      { electron: electronVersion, runtime: runtime ?? null, declaredNode: process.versions.node, packages: rows },
      null,
      2
    )
  )
}

process.exitCode = report.summarize() ? 0 : 1
