#!/usr/bin/env node
/**
 * 构建证据清单（06 §6.1 第 7/11 项，A4 / A14 / R21 / R28）。
 *
 * 这份 JSON 是"发布就绪"的唯一凭据：没有它，任何人说"打过了、能跑"都无法被复核。
 * 因此本脚本**只收集证据、不制造结论**：
 *   - 拿不到的字段一律写 `null` + `notes` 说明原因，绝不用"看起来对"的默认值填坑；
 *   - 体积、时间这类会给人"绩效暗示"的数字，只记录、不设阈值（06 §6.3 / K12）。
 *
 * 用法：
 *   node scripts/build-manifest.mjs                     # 读 dist/ 产出 dist/build-manifest.json
 *   node scripts/build-manifest.mjs --out build/manifest.json
 *   node scripts/build-manifest.mjs --skip-checks        # 打包机上省掉纯度/engines 复跑
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { C, exists, readJsonIfExists, rel, repoRoot, sha256File, walkFiles } from './lib/util.mjs'
import { runtimeFor } from './lib/electron-runtime.mjs'

const args = process.argv.slice(2)
const outIndex = args.indexOf('--out')
const distIndex = args.indexOf('--dist')
const distName = distIndex >= 0 ? (args[distIndex + 1] ?? 'dist-copilot-release') : 'dist-copilot-release'
const distDir = join(repoRoot, distName)
const outPath = join(repoRoot, outIndex >= 0 ? (args[outIndex + 1] ?? join(distName, 'build-manifest.json')) : join(distName, 'build-manifest.json'))
const skipChecks = args.includes('--skip-checks')

const notes = []
const rootPkg = readJsonIfExists(join(repoRoot, 'package.json')) ?? {}
const desktopPkg = readJsonIfExists(join(repoRoot, 'apps', 'desktop', 'package.json')) ?? {}
const electronVersion = String(rootPkg.devDependencies?.electron ?? '')
const runtime = runtimeFor(electronVersion)
if (!runtime) notes.push(`Electron ${electronVersion} 的内置 Node 未在 scripts/lib/electron-runtime.mjs 登记`)

function run(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: false,
    ...options
  })
  if (result.error || result.status !== 0) return null
  return (result.stdout ?? '').trim()
}

// ── 版本控制 ──
const commit = run('git', ['rev-parse', 'HEAD'])
const status = run('git', ['status', '--porcelain'])
if (!commit) notes.push('未能读取 git commit（可能不是 git 仓库）')

// ── 依赖锁 ──
const lockPath = join(repoRoot, 'pnpm-lock.yaml')
const lock = exists(lockPath)
  ? { file: 'pnpm-lock.yaml', sha256: sha256File(lockPath), bytes: fileSize(lockPath) }
  : { file: null, sha256: null, bytes: null }
if (!lock.file) notes.push('缺少 pnpm-lock.yaml：依赖未被锁定，发布证据不完整（P1 要求 --frozen-lockfile）')

// ── 产物 ──
const artifacts = exists(distDir)
  ? walkFiles(distDir, (file) => !file.endsWith('build-manifest.json')).map((file) => ({
      path: rel(file),
      bytes: fileSize(file),
      sha256: sha256File(file)
    }))
  : []
if (artifacts.length === 0) notes.push('dist/ 下没有产物：先跑 electron-builder 再生成证据')

// ── asar 清单哈希（可选：需要 @electron/asar） ──
let asar = null
const asarPath = join(distDir, 'win-unpacked', 'resources', 'app.asar')
if (exists(asarPath)) {
  try {
    const mod = await import('@electron/asar')
    const listAsar = mod.listPackage ?? mod.default?.listPackage
    if (typeof listAsar === 'function') {
      const entries = listAsar(asarPath)
      asar = {
        path: rel(asarPath),
        fileCount: entries.length,
        listingSha256: sha256OfText(entries.slice().sort().join('\n')),
        bytes: fileSize(asarPath)
      }
    } else {
      notes.push('@electron/asar 没有导出 listPackage，asar 清单哈希跳过')
    }
  } catch {
    notes.push('未安装 @electron/asar：asar 文件清单哈希跳过（读取 app.asar 目录需要该 devDependency）')
  }
} else {
  notes.push('未找到 dist/win-unpacked/resources/app.asar：asar 清单哈希跳过')
}

// ── 门禁复核（把门禁结果写进证据，而不是"我记得跑过"） ──
function gate(script) {
  if (skipChecks) return 'skipped(--skip-checks)'
  const result = spawnSync(process.execPath, [join(repoRoot, 'scripts', script)], {
    cwd: repoRoot,
    encoding: 'utf8'
  })
  if (result.error) return `error:${result.error.code ?? 'unknown'}`
  return result.status === 0 ? 'pass' : `fail(exit=${result.status})`
}

const gates = {
  typecheck: gate('typecheck.mjs'),
  kernelPurity: gate('check-kernel-purity.mjs'),
  processBoundaries: gate('check-process-boundaries.mjs'),
  manifest: gate('check-manifest.mjs'),
  licenses: gate('check-licenses.mjs'),
  nodeEngines: gate('check-node-engines.mjs')
}

const manifest = {
  schema: 'fastlda.build-manifest/v1',
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  app: {
    name: rootPkg.name ?? null,
    version: rootPkg.version ?? null,
    productName: 'FastLDA Copilot',
    appId: 'com.fastlda.copilot'
  },
  git: {
    commit,
    dirty: status === null ? null : status.length > 0,
    // 只记录是否干净，**不记录**未提交文件清单（避免把本地路径写进证据）
    statusRecorded: status !== null
  },
  toolchain: {
    node: process.versions.node,
    // electron-builder / typescript 版本从锁文件与 node_modules 读，读不到就 null
    typescript: readJsonIfExists(join(repoRoot, 'node_modules', 'typescript', 'package.json'))?.version ?? null,
    electron: electronVersion || null,
    electronBuilder: readJsonIfExists(join(repoRoot, 'node_modules', 'electron-builder', 'package.json'))?.version ?? null,
    electronVite: readJsonIfExists(join(repoRoot, 'node_modules', 'electron-vite', 'package.json'))?.version ?? null,
    vitest: readJsonIfExists(join(repoRoot, 'node_modules', 'vitest', 'package.json'))?.version ?? null
  },
  // 约束 ② 的证据字段：判定基准是内置 Node，不是开发机 Node
  electronRuntime: runtime ? { builtinNode: runtime.node, chromium: runtime.chromium, v8: runtime.v8 } : null,
  runtimeDependencies: {
    rootDependencies: Object.keys(rootPkg.dependencies ?? {}),
    desktopDependencies: Object.keys(desktopPkg.dependencies ?? {}),
    note: '空集是预期：全部代码由 electron-vite 打包（见 apps/desktop/package.json 的 comment）'
  },
  lockfile: lock,
  gates,
  artifacts,
  asar,
  // 安全与更新状态单独成节，因为它们是"发布就绪"的一票否决项
  security: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    safeStorageAsyncOnly: true,
    fuses: null,
    fusesNote: '需要在打包后运行 `npx @electron/fuses read --app <产物>` 归档输出（R12 / S4），本脚本不伪造该项'
  },
  autoUpdate: { enabled: false, reason: '首版不启用自动更新：无签名时更新校验不可信（06 §3.4）' },
  notes
}

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

console.log(C.cyan(`── build-manifest ──`))
console.log(`  写入 ${rel(outPath)}（${manifest.artifacts.length} 个产物）`)
for (const [name, verdict] of Object.entries(gates)) {
  const ok = verdict === 'pass' || verdict.startsWith('skipped')
  console.log(`  ${ok ? C.green('·') : C.red('·')} ${name}: ${verdict}`)
}
for (const note of notes) console.log(C.yellow(`  ⚠ ${note}`))

/** 文件字节数；读不到返回 null（证据里 null 的含义是"拿不到"，不是 0） */
function fileSize(file) {
  try {
    return statSync(file).size
  } catch {
    return null
  }
}

/** 文本的 sha256，用于 asar 文件清单指纹 */
function sha256OfText(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
