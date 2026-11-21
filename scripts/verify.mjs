#!/usr/bin/env node
/**
 * 一键本地校验（06 §6.1 第 6 项）：**离线、可重复、不依赖公网**。
 *
 * 顺序不是随意的：先静态（最便宜，失败最快）→ 再测试（最能反映行为）→ 最后门禁（最慢、最挑剔）。
 * 任何一步失败都**继续跑完**，因为"一次看到全部失败项"比"修一个跑一次"快得多；但最终退出码非 0。
 *
 * 这不等于发布就绪：
 *   - L4 交互 E2E 需要真实 Electron + Playwright，不在本脚本内（见 tests/e2e/README.md）；
 *   - L6 打包冒烟需要对已打包产物运行（scripts/build-manifest.mjs + tests/package-smoke）；
 *   - fuses 状态、体积记录属于打包后证据（R21/R22）。
 *
 * 用法：
 *   node scripts/verify.mjs             # 全量
 *   node scripts/verify.mjs --no-tests  # 只跑静态与门禁（改根配置时用）
 *   node scripts/verify.mjs --bail      # 遇错即停（CI 风格）
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { C, rel, repoRoot } from './lib/util.mjs'

const argv = process.argv.slice(2)
const noTests = argv.includes('--no-tests')
const bail = argv.includes('--bail')

/** @type {{name:string, argv:string[], optional?:boolean, skipReason?:string}[]} */
const steps = []

steps.push({ name: 'L0 类型检查', argv: [join(repoRoot, 'scripts', 'typecheck.mjs')] })

const vitestBin = join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs')
if (noTests) {
  steps.push({ name: 'L1–L5 测试', argv: [], optional: true, skipReason: '--no-tests' })
} else if (!existsSync(vitestBin)) {
  steps.push({
    name: 'L1–L5 测试',
    argv: [],
    optional: false,
    skipReason: '未安装 vitest（先 pnpm install）'
  })
} else {
  steps.push({ name: 'L1–L5 测试', argv: [vitestBin, 'run'] })
}

steps.push({ name: '内核纯度', argv: [join(repoRoot, 'scripts', 'check-kernel-purity.mjs')] })
steps.push({ name: '进程边界', argv: [join(repoRoot, 'scripts', 'check-process-boundaries.mjs')] })
steps.push({ name: '资产清单', argv: [join(repoRoot, 'scripts', 'check-manifest.mjs')] })
steps.push({ name: '许可清单', argv: [join(repoRoot, 'scripts', 'check-licenses.mjs')] })
steps.push({ name: '内置 Node 对齐', argv: [join(repoRoot, 'scripts', 'check-node-engines.mjs')] })

const results = []
let hardFailure = false

for (const step of steps) {
  if (step.skipReason && step.argv.length === 0) {
    const mark = step.optional ? C.yellow('SKIP') : C.red('FAIL')
    console.log(`\n${mark} ${step.name}：${step.skipReason}`)
    // 显式跳过必须留痕（06 §6.2 红线：静默通过视为失败）
    results.push({ name: step.name, status: step.optional ? 'skip' : 'fail', detail: step.skipReason })
    if (!step.optional) hardFailure = true
    continue
  }
  console.log(`\n${C.cyan('▶')} ${step.name}  ${C.dim(rel(step.argv[0] ?? '') + ' ' + step.argv.slice(1).join(' '))}`)
  const result = spawnSync(process.execPath, step.argv, { cwd: repoRoot, stdio: 'inherit' })
  const ok = result.status === 0
  results.push({ name: step.name, status: ok ? 'pass' : `fail(exit=${result.status ?? 'null'})` })
  if (!ok) {
    hardFailure = true
    if (bail) break
  }
}

console.log('')
console.log(C.cyan('══ verify 汇总 ══'))
for (const entry of results) {
  const icon = entry.status === 'pass' ? C.green('✓') : entry.status === 'skip' ? C.yellow('⤼') : C.red('✗')
  console.log(`  ${icon} ${entry.name}${entry.detail ? C.dim(` — ${entry.detail}`) : ''}`)
}

const skipped = results.filter((r) => r.status === 'skip')
if (skipped.length > 0) {
  console.log('')
  console.log(C.yellow('  跳过清单（必须出现在测试报告中，不允许静默通过）：'))
  for (const entry of skipped) console.log(`    - ${entry.name}：${entry.detail}`)
}

console.log('')
// 贴在输出里而不是只写在文档里：跑 verify 的人一定会看到这几行。
// 本会话真实修过的三种"看起来通过"的伪装——都不是逻辑写错，而是**判据本身不成立**。
console.log(
  C.dim(
    '  · 绿 ≠ 对（判据见 docs/ENGINEERING.md §9.1）：① 断言抓错指标（例如用 substring 猜路径安全）' +
      ' ② 门禁把注释当代码 ③ 门禁扫到 0 个文件仍判通过'
  )
)
if (hardFailure) {
  console.log(C.red('  ✗ verify 未通过——不得宣称集成完成（06 §6.4.4）'))
  process.exitCode = 1
} else {
  console.log(C.green('  ✓ verify 通过（L0–L3 + L5 + 门禁）'))
  console.log(C.dim('  仍未覆盖：L4 交互 E2E、L6 打包冒烟、fuses 状态、安装包体积——见发布检查清单 6.4.5'))
  process.exitCode = 0
}
