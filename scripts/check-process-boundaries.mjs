#!/usr/bin/env node
/**
 * 进程能力边界门禁（06 §4.1 R-E / R-F，05 §6.4）。
 *
 * 要防的不是"写错一行 import"，而是**第二条几何管线**：
 * 一旦主进程为了导出方便 `import three` 或 `import @fastlda/geometry`，导出结果就会和视口
 * 各自演化，出现"看着一样、量出来不一样"的问题，而且两边都能自圆其说。这类错误在代码评审
 * 里几乎看不出来，只能靠门禁。
 *
 * 规则：
 *   main      ✗ three / @fastlda/geometry / @fastlda/ui   （main 只做窗口 + 磁盘 + IPC）
 *   renderer  ✗ electron / node:* / fs / path / write-file-atomic
 *   preload   ✗ 除 `electron`、相对路径、`@fastlda/contracts` 以外的一切
 *   写盘      ✗ renderer / preload 出现任何写盘调用（唯一写盘者是 main）
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { C, createReport, grepSource, rel, repoRoot, walkFiles } from './lib/util.mjs'

const report = createReport('进程边界（R-E / R-F）')

const SRC = join(repoRoot, 'apps', 'desktop', 'src')
const ZONES = [
  {
    name: 'main',
    dir: join(SRC, 'main'),
    // 主进程允许 electron 与 node 内置；禁视口几何管线
    forbidden: [
      { test: (s) => s === 'three' || s.startsWith('three/'), why: '主进程不得引入 three（会分裂出第二条几何管线）' },
      { test: (s) => s === '@fastlda/geometry' || s.startsWith('@fastlda/geometry/'), why: '主进程不得引入几何生成器（导出序列化在渲染 Worker）' },
      { test: (s) => s === '@fastlda/ui' || s.startsWith('@fastlda/ui/'), why: '主进程不得引入 React 组件包' }
    ]
  },
  {
    name: 'renderer',
    dir: join(SRC, 'renderer'),
    forbidden: [
      { test: (s) => s === 'electron', why: '渲染进程只能经 preload 白名单访问主进程' },
      { test: (s) => s.startsWith('node:') || ['fs', 'path', 'os', 'crypto', 'child_process'].includes(s), why: '渲染进程不得直接使用 Node 内置模块' },
      { test: (s) => s === 'write-file-atomic', why: '写盘只允许发生在主进程（唯一写盘者）' }
    ]
  },
  {
    name: 'preload',
    dir: join(SRC, 'preload'),
    // 白名单在下面的专用分支里判定（electron + 相对路径 + @fastlda/contracts），此处留空
    forbidden: []
  }
]

/** 抽出所有模块说明符（静态 import / 动态 import / require） */
function moduleSpecifiers(text) {
  const specs = []
  const re = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(text)) !== null) {
    if (m[1]) specs.push(m[1])
  }
  return specs
}

for (const zone of ZONES) {
  const files = walkFiles(zone.dir, (file) => /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(file))
  if (files.length === 0) {
    report.note(`apps/desktop/src/${zone.name}：本轮无源码`)
    continue
  }
  for (const file of files) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const spec of moduleSpecifiers(text)) {
      if (zone.name === 'preload') {
        // preload 白名单：electron + 相对路径 + contracts 类型
        const allowed =
          spec === 'electron' || spec.startsWith('.') || spec.startsWith('@fastlda/contracts')
        if (!allowed) {
          report.fail(
            `${rel(file)} 引入了 preload 不允许的模块: ${spec}`,
            'preload 只能 import electron / 相对路径 / @fastlda/contracts'
          )
        }
        continue
      }
      for (const rule of zone.forbidden) {
        if (rule.test(spec)) report.fail(`${rel(file)} → ${spec}`, rule.why)
      }
    }
  }
  report.note(`apps/desktop/src/${zone.name}：已扫描 ${files.length} 个文件`)
}

// ── 包公共面：只允许从包根入口导入，禁止深路径 ──
// 背景（本轮由交换校验提出、我用门禁回答的问题）：各包 `package.json#exports` 只暴露 `"."`，
// 而 `tsconfig.base.json` 里的 `@fastlda/*/*` 通配符会让深路径 import 在**开发与类型检查**阶段
// 侥幸通过（Vite/vitest 的 alias 都没有通配符）——于是可能写出一批"tsc 绿、打包期才炸"的引用。
// 这条把"深路径不可用"提前成编译前就能看到的失败；它同时能回答"某套并行实现是不是死代码"。
const isCodeFile = (file) => /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(file)
const deepImportHits = grepSource(
  [walkFiles(join(repoRoot, 'packages'), isCodeFile), walkFiles(SRC, isCodeFile)].flat(),
  [
    {
      id: '深路径 import',
      re: /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]@fastlda\/[A-Za-z0-9_-]+\/[^'"]+['"]/,
      why: '只允许从包根入口导入（exports 只暴露 "."）'
    }
  ]
)
for (const hit of deepImportHits) {
  report.fail(
    `深路径 import：${rel(hit.file)}:${hit.line}`,
    `${hit.text.slice(0, 120)} —— 改从包根入口导入，或把该符号加进包的公共面`
  )
}

// ── R-F：写盘调用只允许出现在 main ──
const writePatterns = [
  { id: 'writeFile', re: /\bwriteFile(?:Atomic|Sync)?\s*\(/ },
  { id: 'appendFile', re: /\bappendFile(?:Sync)?\s*\(/ },
  { id: 'createWriteStream', re: /\bcreateWriteStream\s*\(/ },
  { id: 'rm/unlink', re: /\b(?:unlink|rm|rmdir)(?:Sync)?\s*\(/ }
]

const rendererFiles = walkFiles(join(SRC, 'renderer'))
const preloadFiles = walkFiles(join(SRC, 'preload'))
for (const hit of grepSource([...rendererFiles, ...preloadFiles], writePatterns)) {
  report.fail(`写盘调用出现在渲染侧：${rel(hit.file)}:${hit.line}`, hit.text.slice(0, 120))
}

const packageWriteHits = grepSource(
  walkFiles(join(repoRoot, 'packages'), (f) => /\.(ts|mjs|js)$/.test(f)),
  writePatterns
)
for (const hit of packageWriteHits) {
  report.warn(`分包里出现写盘调用：${rel(hit.file)}:${hit.line}（io 的文件层可豁免，但序列化层不应写盘）`)
}

process.exitCode = report.summarize(
  '写盘调用只允许出现在 apps/desktop/src/main/**（scripts/ 除外）'
)
  ? 0
  : 1

console.log(C.dim('  · 渲染进程的导出走"序列化 → 回传 {payload,sha256,bbox} → 主进程写盘"（A23）'))
