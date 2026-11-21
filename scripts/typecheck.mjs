#!/usr/bin/env node
/**
 * L0 静态门禁：整仓类型检查。
 *
 * 分两遍跑，原因不是"多跑一遍更保险"，而是两层关注的错误不同：
 *   1) 根 `tsconfig.json`：packages/* 与 tests/* 的源码 + 跨包类型契约；
 *   2) `apps/desktop/tsconfig.json`：主进程/preload/renderer 的 Electron 与 DOM 环境。
 * 只跑其中一遍都会漏：根检查不含 `apps/**` 的 DOM 环境细节，apps 检查不含分包测试。
 *
 * 用法：
 *   node scripts/typecheck.mjs            # 两遍都跑
 *   node scripts/typecheck.mjs --fast     # 只跑根 tsconfig
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { C, createReport, rel, repoRoot } from './lib/util.mjs'

const report = createReport('L0 typecheck')
const fast = process.argv.includes('--fast')

const tscBin = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc')
if (!existsSync(tscBin)) {
  // 用 report.fail 而不是直接设 exitCode：否则结尾的 summarize 会把退出码覆写成 0（假通过）
  report.fail(
    `找不到 typescript：${rel(tscBin)}`,
    '依赖尚未安装。请先在仓库根执行 `pnpm install`（06 §9.1 K13：离线环境需预备镜像或离线包）'
  )
} else {
  const projects = fast ? ['tsconfig.json'] : ['tsconfig.json', 'apps/desktop/tsconfig.json']

  for (const project of projects) {
    const projectPath = join(repoRoot, project)
    if (!existsSync(projectPath)) {
      report.fail(`缺少 tsconfig：${project}`)
      continue
    }
    console.log(C.dim(`\n$ tsc --noEmit -p ${project}`))
    const result = spawnSync(process.execPath, [tscBin, '--noEmit', '-p', projectPath], {
      cwd: repoRoot,
      stdio: 'inherit'
    })
    if (result.status !== 0) {
      report.fail(`tsc 未通过：${project}`, `exit=${result.status ?? 'null'}`)
      // 类型错误一次性看完比"修一个跑一次"快：继续跑下一个工程
    } else {
      report.note(`tsc 通过：${project}`)
    }
  }
}

process.exitCode = report.summarize() ? 0 : 1
