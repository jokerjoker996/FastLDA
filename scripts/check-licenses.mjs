#!/usr/bin/env node
/**
 * 许可门禁（06 §2.5 / §3.6，总控约束 ④，A20 / R26）。
 *
 * 两件事必须同时成立，缺一不可：
 *   1) **双向集合比对**：运行时依赖 ⊆ 白名单（多出来的 = 未审批依赖混入，构建失败）；
 *      同时在清单里逐条声明白名单中真正被使用的包（缺项 = 漏声明，构建失败）。
 *   2) 生成 `THIRD_PARTY_LICENSES.txt`：运行时 / 构建期 / 内嵌组件 / 资产 四个分区**分开写**，
 *      绝不混排——把 devDependency 混进运行时清单会让"白名单"这个概念失效。
 *
 * ⚠️ 本项目的运行时依赖是**空集**：主进程/preload/renderer 的代码全部由 electron-vite 打包，
 * `apps/desktop/package.json` 的 dependencies 必须保持为空（见该文件的 comment 字段）。
 * 这既是体积决策，也让"运行时许可清单"变成真正可核对的短名单。
 *
 * 用法：
 *   node scripts/check-licenses.mjs           # 校验并打印
 *   node scripts/check-licenses.mjs --write   # 同时写出 THIRD_PARTY_LICENSES.txt
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { C, createReport, exists, readJsonIfExists, rel, repoRoot } from './lib/util.mjs'

const report = createReport('许可清单（与运行时白名单双向比对）')

/** 06 §2.5 白名单 v0：允许出现在运行时清单里的 npm 包 */
export const RUNTIME_WHITELIST = {
  immer: { license: 'MIT', why: '内核事务（01 §2.1）' },
  nanoid: { license: 'MIT', why: '稳定编号（01 §2.1，ESM-only，要求内置 Node ^22/^24）' },
  'write-file-atomic': { license: 'ISC', why: '自动保存原子写（01 §2.4）**注意不是 MIT**' },
  'electron-store': { license: 'MIT', why: '配置/会话（01 §2.4，ESM-only）' },
  zustand: { license: 'MIT', why: 'UI 会话态（01 §2.2）' },
  zod: { license: 'MIT', why: '契约校验（01 §2）' },
  electron: { license: 'MIT', why: '桌面壳（04 §6.4）' },
  'electron-log': { license: 'MIT', why: '日志（06 §2.4，须配脱敏）' },
  openai: { license: 'Apache-2.0', why: 'AI 可选依赖（04 §2.1）' }
}

/** 明确不允许进入运行时清单的包（出现即失败，并说明原因） */
const DENY_LIST = {
  tldraw: 'NOASSERTION：许可不允许按开源方式复用',
  occt: 'LGPL-2.1：首版不随包',
  'occt-import-js': 'LGPL-2.1：首版不随包（05 §6.4）',
  cadquery: 'NOASSERTION：禁止入包',
  simplecadapi: '不随包分发（05 §6.4）'
}

const rootPkg = readJsonIfExists(join(repoRoot, 'package.json')) ?? {}
const desktopPkg = readJsonIfExists(join(repoRoot, 'apps', 'desktop', 'package.json')) ?? {}

const runtimeDeps = new Set([
  ...Object.keys(rootPkg.dependencies ?? {}),
  ...Object.keys(desktopPkg.dependencies ?? {})
])

// ── 1) 运行时依赖 ⊆ 白名单 ──
for (const dep of runtimeDeps) {
  if (Object.prototype.hasOwnProperty.call(DENY_LIST, dep)) {
    report.fail(`运行时依赖 ${dep} 在禁止清单里`, DENY_LIST[dep])
    continue
  }
  if (!Object.prototype.hasOwnProperty.call(RUNTIME_WHITELIST, dep)) {
    report.fail(`运行时依赖 ${dep} 不在白名单内`, '未审批依赖：需走 06 §6.4.1 的 L1 变更流程')
  }
}

// ── 2) dependencies 必须为空（体积决策 + 让清单可核对） ──
const desktopRuntime = Object.keys(desktopPkg.dependencies ?? {})
if (desktopRuntime.length > 0) {
  report.fail(
    'apps/desktop/package.json 的 dependencies 不为空',
    `${desktopRuntime.join(', ')}（electron-vite 会把 dependencies 外置并整包塞进 asar）`
  )
} else {
  report.note('apps/desktop 运行时依赖为空集 ✓（全部代码由 electron-vite 打包）')
}

// ── 3) 生成清单正文，四个分区不混排 ──
const lines = []
lines.push('# FastLDA 第三方组件许可清单')
lines.push('')
lines.push(`本文件由 scripts/check-licenses.mjs 生成；生成基准：package.json${exists(join(repoRoot, 'pnpm-lock.yaml')) ? ' + pnpm-lock.yaml' : ''}。`)
lines.push('分区规则：运行时（随包分发且被加载）/ 构建期（只在构建机使用）/ 内嵌组件（Electron 运行时自带）/ 资产（模型与素材，见 assets/manifest.json）。')
lines.push('')

lines.push('## 1. 运行时依赖（npm）')
lines.push('')
if (runtimeDeps.size === 0) {
  lines.push('本项目首版**没有 npm 运行时依赖**：主进程、preload、renderer 的全部代码都由 electron-vite 打包，')
  lines.push('分包（packages/*）是仓库内源码而非 npm 依赖。因此本节为空是预期状态，不是漏生成。')
} else {
  for (const dep of [...runtimeDeps].sort()) {
    const meta = RUNTIME_WHITELIST[dep]
    lines.push(`- ${dep} — ${meta ? meta.license : '未声明（不在白名单，构建应失败）'}${meta ? `（${meta.why}）` : ''}`)
  }
}
lines.push('')

lines.push('## 2. 构建期依赖（devDependencies；除第 3 节内嵌组件外，不随包分发）')
lines.push('')
const devDeps = { ...(rootPkg.devDependencies ?? {}), ...(desktopPkg.devDependencies ?? {}) }
const embeddedNpm = new Set(['webxfoil-wasm'])
const devNames = Object.keys(devDeps).filter(dep => !embeddedNpm.has(dep)).sort()
if (devNames.length === 0) {
  lines.push('（无）')
} else {
  for (const dep of devNames) {
    const installed = readJsonIfExists(join(repoRoot, 'node_modules', dep, 'package.json'))
    const license = installed?.license ?? installed?.licenses?.[0]?.type ?? '未安装，无法读取'
    lines.push(`- ${dep}@${String(devDeps[dep])} — ${license}`)
  }
}
lines.push('')

lines.push('## 3. 内嵌组件（随应用分发，许可与对应源文件必须随包保留）')
lines.push('')
lines.push(`- webxfoil-wasm@${String(devDeps['webxfoil-wasm'] ?? '未声明')} — GPL-2.0-or-later（XFOIL 6.996；许可、构建脚本与对应源包位于 assets/xfoil）`)
lines.push('- Electron — MIT（其发行包内附 LICENSE.electron.txt）')
lines.push('- Chromium — BSD-3-Clause 等多重许可（随 Electron 分发 licenses 目录）')
lines.push('- Node.js — MIT 等（随 Electron 分发）')
lines.push('')
lines.push('⚠️ 这三项是否存在、是否被 files 规则排除，必须由打包后实测确认（A3 / R6），不得靠本节推断。')
lines.push('')

lines.push('## 4. 资产（模型 / 翼型 / 图片 / 帮助素材）')
lines.push('')
const manifest = readJsonIfExists(join(repoRoot, 'assets', 'manifest.json'))
const assetList = Array.isArray(manifest?.assets) ? manifest.assets : []
if (assetList.length === 0) {
  lines.push('（assets/manifest.json 当前没有登记资产）')
} else {
  for (const asset of assetList) {
    lines.push(`- ${asset.assetId} — ${asset.license} — ${asset.author} — ${asset.sourceUrl}`)
  }
}
lines.push('')
lines.push('## 5. 明确不随包分发的组件')
lines.push('')
lines.push('- Python 解释器 / SimpleCADAPI：0（STEP 与 OpenVSP 为**用户自装的外部可选依赖**，探测失败即禁用入口）')
lines.push('- OCCT 原生库 / OCCT WASM（occt-import-js）：0（LGPL 义务不进入必装包）')
lines.push('- tldraw / CadQuery：不引入（许可原因）')

const body = `${lines.join('\n')}\n`
const target = join(repoRoot, 'THIRD_PARTY_LICENSES.txt')

if (process.argv.includes('--write')) {
  writeFileSync(target, body, 'utf8')
  report.note(`已写入 ${rel(target)}（${Buffer.byteLength(body, 'utf8')} 字节）`)
} else if (exists(target)) {
  const current = readFileSync(target, 'utf8')
  if (current !== body) {
    report.warn('THIRD_PARTY_LICENSES.txt 与当前依赖不一致，请运行 `node scripts/check-licenses.mjs --write`')
  } else {
    report.note('THIRD_PARTY_LICENSES.txt 与当前依赖一致 ✓')
  }
} else {
  report.warn('THIRD_PARTY_LICENSES.txt 尚未生成，请运行 `node scripts/check-licenses.mjs --write`')
}

console.log(C.dim(`  · 白名单 v0 共 ${Object.keys(RUNTIME_WHITELIST).length} 项（06 §2.5）；新增运行时依赖必须先加白名单`))
process.exitCode = report.summarize() ? 0 : 1
