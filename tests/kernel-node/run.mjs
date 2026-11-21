#!/usr/bin/env node
/**
 * L1b 内核可移植性运行器（06 §6.2 与总控约束 ①，A17）。
 *
 * 目的：证明"内核零 Electron / 零 DOM"不只是口号——用**纯 node**（不经 Vitest、不经 Electron）
 * 导入内核构建产物并跑一遍命令序列。这条路径一旦坏了，黄金回归就再也不可能跑得快。
 *
 * 本文件是**骨架 + 判定器**，不是内核实现：具体的 20 条命令序列属于核心契约领域，
 * 这里负责"能不能在纯 node 下导入并跑起来"这件事，并把结论写成可归档的输出。
 *
 * 跳过语义（06 §6.2 红线，必须显式）：
 *   - 没有内核构建产物          → `skip@env`（构建产物缺失），允许合入但必须出现在跳过清单；
 *   - 产物存在但没有约定导出     → `skip@todo`（内核尚未导出 applyCommands/createCommandBus），
 *                                 宣称完成时不得残留；
 *   - 导入时抛错（因为缺 Electron/DOM） → **失败**，这是真 bug，不是环境问题。
 *
 * 用法：
 *   node tests/kernel-node/run.mjs            # 有产物就跑，没有就显式跳过（退出码 0）
 *   node tests/kernel-node/run.mjs --require   # 发布门禁用：跳过即失败（退出码 1）
 */

import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const requireKernel = process.argv.includes('--require')

/** 内核包的构建产物入口（按依赖顺序） */
const KERNEL_ENTRIES = [
  { name: 'contracts', entry: join(repoRoot, 'packages', 'contracts', 'dist', 'index.js') },
  { name: 'core', entry: join(repoRoot, 'packages', 'core', 'dist', 'index.js') },
  { name: 'geometry', entry: join(repoRoot, 'packages', 'geometry', 'dist', 'index.js') },
  { name: 'io', entry: join(repoRoot, 'packages', 'io', 'dist', 'index.js') }
]

const skips = []
const failures = []
const passed = []

function report() {
  console.log('\n── L1b 内核纯 node 直跑 ──')
  for (const line of passed) console.log(`  ✓ ${line}`)
  for (const line of skips) console.log(`  ⤼ skip: ${line}`)
  for (const line of failures) console.log(`  ✗ ${line}`)
  if (skips.length > 0) {
    console.log('\n  跳过清单（必须出现在测试报告中，不允许静默通过）：')
    for (const line of skips) console.log(`    - ${line}`)
  }
  console.log('')
}

/** 检查进程环境里绝不应该出现的东西（如果出现，说明本运行器自己就被污染了） */
function assertCleanProcess(label) {
  const forbidden = ['electron', 'window', 'document']
  for (const name of forbidden) {
    if (name in globalThis) failures.push(`${label}：纯 node 环境里出现了全局 ${name}（运行器被污染）`)
  }
}

assertCleanProcess('启动')

const present = KERNEL_ENTRIES.filter((item) => existsSync(item.entry))
const missing = KERNEL_ENTRIES.filter((item) => !existsSync(item.entry))

for (const item of missing) {
  // 缺产物是环境问题：明确记进跳过清单，而不是"没跑就是通过"
  skips.push(`skip@env packages/${item.name}/dist/index.js 不存在（内核尚未产出 ESM 构建）`)
}

const loaded = new Map()
for (const item of present) {
  try {
    const mod = await import(pathToFileURL(item.entry).href)
    loaded.set(item.name, mod)
    passed.push(`纯 node 导入成功：packages/${item.name}`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 典型的"内核被污染"症状：缺 electron / 缺 DOM
    if (/electron|document is not defined|window is not defined/i.test(message)) {
      failures.push(`packages/${item.name} 在纯 node 下无法导入（内核被 Electron/DOM 污染）：${message}`)
    } else {
      failures.push(`packages/${item.name} 导入失败：${message}`)
    }
  }
}

// ── 内核能力探测：不假设具体命令 schema，只要求"可确定性重放"的入口存在 ──
const core = loaded.get('core')
if (core) {
  const hasApply = typeof core.applyCommands === 'function'
  const hasBus = typeof core.createCommandBus === 'function'
  if (!hasApply && !hasBus) {
    skips.push('skip@todo core 尚未导出 applyCommands / createCommandBus（01 §6.9 的确定性入口）')
  } else {
    passed.push(`core 暴露确定性入口：${[hasApply && 'applyCommands', hasBus && 'createCommandBus'].filter(Boolean).join(', ')}`)
  }

  // DT1/DT2 的最小可执行断言：如果真的能拿到"空文档"，就用空命令序列跑两次并比对
  if (hasApply) {
    const emptyFactory =
      core.createEmptyDocument ?? core.createDocument ?? core.emptyDesignDocument ?? null
    if (typeof emptyFactory !== 'function') {
      skips.push('skip@todo 找不到 createEmptyDocument，无法在纯 node 下构造初始文档（DT1/DT2 由 L1 用例覆盖）')
    } else {
      try {
        const doc = emptyFactory()
        const first = core.applyCommands(doc, [], {})
        const second = core.applyCommands(doc, [], {})
        if (JSON.stringify(first) !== JSON.stringify(second)) {
          failures.push('DT2 不成立：同一输入两次调用结果不同')
        } else {
          passed.push('DT2 同一输入两次调用结果深等（纯 node 下成立）')
        }
        if (doc !== first?.document) {
          // 不修改入参是 DT1；这里只做一个弱断言，完整 DT1 由 L1 用例承担
          passed.push('applyCommands 未返回同一引用（未就地修改入参）')
        }
      } catch (err) {
        failures.push(`空命令序列执行失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
}

// 关键：**不允许**在纯 node 下出现 node_modules 里的 electron 被真实加载
try {
  const electronDir = join(repoRoot, 'node_modules', 'electron')
  if (existsSync(electronDir) && readdirSync(electronDir).length === 0) {
    skips.push('skip@env node_modules/electron 为空目录（依赖未完整安装）')
  }
} catch {
  /* 目录不可读不影响判定 */
}

report()

if (failures.length > 0) {
  console.error('✗ L1b 失败：内核在纯 node 下不可用（A17 不通过）')
  process.exitCode = 1
} else if (skips.length > 0 && requireKernel) {
  console.error('✗ L1b 被跳过，但本次运行要求必须有内核产物（--require）')
  process.exitCode = 1
} else if (skips.length > 0) {
  console.log('⤼ L1b 部分跳过（已列入跳过清单）。发布前必须用 --require 复查。')
  process.exitCode = 0
} else {
  console.log('✓ L1b 全绿：内核可在纯 node 下导入并执行')
  process.exitCode = 0
}
