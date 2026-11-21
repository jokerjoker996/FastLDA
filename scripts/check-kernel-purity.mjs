#!/usr/bin/env node
/**
 * 内核纯度门禁（06 §4.1 R-A / R-B / R-D，总控约束 ①）。
 *
 * 为什么这条门禁必须自动化：内核一旦 import 了 `electron`，`tests/kernel-node` 就再也不可能
 * 在纯 node 下跑起来，而"毫秒级黄金回归"是整个测试体系的地基。等到有人发现时，通常已经有
 * 十几个文件被污染了。所以这里在**每次提交**都扫一遍源码。
 *
 * 分级（刻意不是"一刀切"）：
 *   kernel   = contracts / core：零 Electron、零 React、零 three、零 DOM、零 I/O、零环境全局
 *   generator= geometry：允许 three 的纯几何模块，仍禁 Electron/React/DOM
 *   adapter  = io / ai：禁 Electron/React/DOM；`node:fs` 等 I/O **只告警**（它们的文件层需要），
 *              纯逻辑部分应自行保持无 I/O，L5 用例会断言"失败注入不破坏设计"
 *   ui       = ui：只禁 Electron（它本来就是 React 组件包）
 *
 * 方向规则（R-D）：`packages/*` 不得 import `apps/*`，一律硬失败。
 *
 * 例外如何处理：**不要**在代码里写 `// purity-ignore` 之类的逃逸阀——那会让门禁形同虚设。
 * 确实需要放宽时，改本文件的 RULES 并在进度板广播（这是 L2 级接口变更）。
 */

import { join } from 'node:path'
import { C, createReport, grepSource, readJsonIfExists, rel, repoRoot, walkFiles } from './lib/util.mjs'

/** @typedef {'kernel'|'generator'|'adapter'|'ui'} Level */

/** 各包的级别。新增包必须在这里登记，否则按 kernel 处理（宁严勿松） */
export const PACKAGE_LEVELS = {
  contracts: 'kernel',
  core: 'kernel',
  geometry: 'generator',
  io: 'adapter',
  ai: 'adapter',
  ui: 'ui'
}

/** 禁止的裸模块导入（按级别累积） */
const BANNED_MODULES = {
  /** Electron / React 全家桶：内核任何级别都不许碰 */
  electronReact: ['electron', 'react', 'react-dom', '@electron'],
  three: ['three'],
  zustand: ['zustand'],
  nodeIo: ['fs', 'node:fs', 'node:fs/promises', 'path', 'node:path', 'os', 'node:os', 'node:crypto']
}

/**
 * 禁止的全局符号（环境依赖）。
 *
 * ⚠️ **改这份名单时要同步一处镜像**（核心契约在 2026 轮主动建立，刻意保留为第二道防线）：
 *   `packages/core/tests/purity.test.ts` —— 它用同源分组的正则在内核自己的测试套件里再查一遍。
 *
 * 为什么允许"重复一份"而不是抽出单一来源：**权威只有一份**（就是本文件，`verify` 跑的那条），
 * 对方那份是**加法**（多查一遍），所以漂移的失效模式是"第二道防线漏查"而不是"误放行"——
 * 不会产生假绿。真要消重，就得让 `packages/*` 的测试 import 仓库根的 `scripts/**`，
 * 那会把内核包的测试与环境布局绑死，代价大于收益。
 * 改完名单 ping 一句核心契约即可（本条注释就是给下一个人看的提示）。
 */
const BANNED_GLOBALS = [
  { id: 'process-env', re: /\bprocess\.env\b/, why: '环境变量必须经 port 注入' },
  { id: 'date-now', re: /\bDate\.now\s*\(/, why: '时钟必须经注入（DT4：固定 now 才能逐字节复现）' },
  { id: 'new-date', re: /\bnew\s+Date\s*\(\s*\)/, why: '时钟必须经注入' },
  { id: 'math-random', re: /\bMath\.random\s*\(/, why: '随机必须经注入（固定种子才可复现）' },
  // ⚠️ DOM 规则必须按**专有成员**判定，不能按裸 `document.` / `window.`：
  // 本领域的核心名词就是设计文档（`FastLDADocument`），内核里 `document.components[...]`
  // 这种写法遍地都是（`listChildren(document, …)`、`checkInvariants(document, …)`…）。
  // 用裸规则会把"设计文档"判成"DOM 泄漏"，让 verify 因领域名词直接变红——
  // 这是关键契约领域在 2026 轮报出的真实误报，按"成员名才是可靠特征"修正。
  {
    id: 'dom-document',
    re: /\bdocument\s*\.\s*(?:createElement|createElementNS|createTextNode|createDocumentFragment|querySelector|querySelectorAll|getElementById|getElementsByName|getElementsByClassName|getElementsByTagName|documentElement|adoptedStyleSheets|addEventListener|removeEventListener)\b/,
    why: '内核不得感知 DOM（按 DOM 专有成员判定，避免与设计文档变量 `document` 撞名）'
  },
  {
    id: 'dom-window',
    re: /\b(?:window|globalThis|self)\s*\.\s*(?:document|location|navigator|history|matchMedia|getComputedStyle|devicePixelRatio|innerWidth|innerHeight|requestAnimationFrame|requestIdleCallback|postMessage|addEventListener|removeEventListener)\b/,
    why: '内核不得感知 window/DOM（同上，按专有成员判定）'
  },
  { id: 'dom-storage', re: /\blocalStorage\b|\bsessionStorage\b/, why: '内核不得感知 DOM 存储' },
  { id: 'dom-fetch', re: /\bfetch\s*\(/, why: '网络只在主进程发起（06 §5.4）' }
]

/** 生成一条 `from 'x'` / `import('x')` / `require('x')` 的匹配正则 */
function moduleImportRe(spec) {
  const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:from\\s*['"]${escaped}(?:/[^'"]*)?['"]|import\\s*\\(\\s*['"]${escaped}(?:/[^'"]*)?['"]|require\\s*\\(\\s*['"]${escaped}(?:/[^'"]*)?['"]\\s*\\))`)
}

const report = createReport('内核纯度（R-A/R-B/R-D）')

const packagesRoot = join(repoRoot, 'packages')
const packageDirs = Object.keys(PACKAGE_LEVELS)

/** 必须有源码的包：扫描到 0 个文件即判失败（空扫描不得当作通过） */
const STRICT_PACKAGES = ['contracts', 'core']

let scannedFiles = 0
for (const name of packageDirs) {
  const level = PACKAGE_LEVELS[name] ?? 'kernel'
  const srcDir = join(packagesRoot, name, 'src')
  const files = walkFiles(srcDir, (file) => /\.(ts|tsx|mts|cts|js|mjs)$/.test(file))
  if (files.length === 0) {
    // 哨兵（本轮由核心契约的自检反推补上）：路径写错/改名时，门禁会"扫了 0 个文件然后通过"，
    // 这是最危险的一种假绿——比误报危险得多，因为它没有声音。
    if (STRICT_PACKAGES.includes(name)) {
      report.fail(
        `packages/${name}/src 下没有扫描到任何源码`,
        '路径或扩展名规则可能写错：空扫描不得当作通过'
      )
    } else {
      report.note(`packages/${name}：无源码（本轮由对应领域提供）`)
    }
    continue
  }
  scannedFiles += files.length
  // 哨兵 B：不仅要求"非空"，还要求扫到**包入口** index.ts。
  // 这比"文件数 > N"更抗漂移：合法重构（合并/拆分文件）不会让它变红，
  // 而扫描规则写窄（例如只匹配 .ts 漏掉 .tsx）或目录结构变了会立刻红。
  if (STRICT_PACKAGES.includes(name) && !files.some((file) => /index\.ts$/.test(file))) {
    report.fail(
      `packages/${name}/src 下没有扫到 index.ts`,
      '包入口缺失：扫描规则或目录结构有问题（空扫描/窄扫描不得当作通过）'
    )
  }

  /** @type {{id:string, re:RegExp, why?:string}[]} */
  const patterns = []

  // ── 模块导入规则 ──
  const moduleRules = []
  if (level !== 'ui') {
    moduleRules.push(['electronReact', '禁 import Electron/React'])
  } else {
    // ui 允许 React，但**不得**直接 import Electron：渲染侧与主进程之间只有 preload 白名单
    // 一条路（06 §5.4 R11）。注意 `packages/ui` **不在** `check-process-boundaries` 的扫描范围
    // （那只扫 apps/desktop/src/**），所以这一条是 ui 包唯一的门禁——别删。
    patterns.push({
      id: '禁 import Electron（ui 只能经 preload）',
      re: moduleImportRe('electron'),
      why: 'UI 包不得直接依赖 Electron，否则绕过 preload 白名单'
    })
  }
  if (level === 'kernel') moduleRules.push(['three', '内核禁 import three'], ['zustand', '内核禁 import zustand'])
  if (level === 'kernel') moduleRules.push(['nodeIo', '内核禁直接 I/O 与环境模块'])
  for (const [group, why] of moduleRules) {
    for (const spec of BANNED_MODULES[group] ?? []) {
      patterns.push({ id: `${why}:${spec}`, re: moduleImportRe(spec), why })
    }
  }

  // ── 全局符号规则 ──
  if (level === 'kernel' || level === 'generator' || level === 'adapter') {
    for (const rule of BANNED_GLOBALS) {
      // adapter 层允许 fetch 之外的网络形态自行决定，但仍不许 DOM；adapter 只放宽 fetch
      if (level === 'adapter' && rule.id === 'dom-fetch') continue
      patterns.push({ id: `禁环境全局:${rule.id}`, re: rule.re, why: rule.why })
    }
  }

  // ── 分层规则（packages 之间的依赖方向）──
  // 本轮补：权威门禁原先只查**外部**依赖与 `packages/* → apps/*` 方向，**漏查了 packages 之间的分层**。
  // 而 tsc 与打包都不会发现"contracts 反向 import core"这类环（tsconfig 的 paths 两个方向都通），
  // 是核心契约在他们那份"第二道防线"里先发现的，我把它收回权威脚本。
  if (name === 'contracts') {
    patterns.push({
      id: '分层:contracts 不得依赖任何 @fastlda/*',
      re: /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]@fastlda\/[A-Za-z0-9_-]+/,
      why: 'contracts 是最底层契约包，反向依赖会形成层间环'
    })
  } else if (name === 'core') {
    patterns.push({
      id: '分层:core 只允许依赖 @fastlda/contracts',
      re: /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]@fastlda\/(?!contracts\b)[A-Za-z0-9_-]+/,
      why: '内核只允许依赖契约包；依赖 geometry/io 会把几何与写盘拉进内核'
    })
  }

  const hits = grepSource(files, patterns)
  for (const hit of hits) {
    // adapter 层（io/ai）的 I/O 与环境全局只告警：它们的文件层/网络层本来就需要，
    // 纯逻辑部分是否无 I/O 由 L5 用例（失败注入不破坏设计）负责，而不是靠正则判死刑。
    const looseForAdapter =
      level === 'adapter' && (hit.rule.includes('I/O') || hit.rule.startsWith('禁环境全局'))
    const where = `${rel(hit.file)}:${hit.line} ${hit.rule}`
    if (looseForAdapter) {
      report.warn(`${where}（adapter 层允许，请确认不在纯逻辑路径上）`)
    } else {
      report.fail(where, hit.text.slice(0, 120))
    }
  }

  // ── 依赖字段规则 ──
  // 关键区分：**workspace 内互相依赖不是"外部运行时依赖"**。
  // `packages/core` 合法地声明 `"@fastlda/contracts": "workspace:*"`，它的产物最终由
  // electron-vite 打进 bundle；把它当成内核污染会让这条门禁变成误报机器（本轮自查修正）。
  const pkgJson = readJsonIfExists(join(packagesRoot, name, 'package.json'))
  if (pkgJson) {
    const deps = pkgJson.dependencies ?? {}
    const externalDeps = Object.keys(deps).filter(
      (dep) => !dep.startsWith('@fastlda/') && !String(deps[dep]).startsWith('workspace:')
    )
    // 禁止项：与级别无关，出现即失败（generator 允许 three，ui 允许 react）
    const forbiddenDeps =
      level === 'generator'
        ? ['electron', 'react', 'react-dom', 'zustand']
        : level === 'ui'
          ? ['electron']
          : ['electron', 'react', 'react-dom', 'three', 'zustand']
    for (const dep of externalDeps) {
      if (forbiddenDeps.includes(dep) || dep.startsWith('@electron/')) {
        report.fail(`packages/${name} 的 dependencies 里出现禁止项`, dep)
      }
    }
    // 内核"零外部运行时依赖"是目标而不是硬红线：immer / zod 这类纯逻辑库属于正常选型，
    // 真正的红线是"它们不许带 I/O 与环境依赖"，那由上面的源码扫描负责。
    if (level === 'kernel' && externalDeps.length > 0) {
      report.warn(
        `packages/${name} 声明了外部运行时依赖：${externalDeps.join(', ')}（内核宜保持零外部依赖；请确认它们无 I/O）`
      )
    }
  }
}

// ── R-D 方向规则：packages/* 不得 import apps/* ──
const appImportHits = grepSource(
  walkFiles(packagesRoot, (file) => /\.(ts|tsx|mts|cts|js|mjs)$/.test(file)),
  [
    { id: 'packages→apps', re: /(?:from\s*['"][^'"]*apps\/|@fastlda\/desktop|apps\/desktop)/ }
  ]
)
for (const hit of appImportHits) {
  report.fail(`依赖方向错误（packages 不得 import apps）：${rel(hit.file)}:${hit.line}`, hit.text.slice(0, 120))
}

process.exitCode =
  report.summarize(
    scannedFiles === 0 ? '本轮没有任何分包源码，门禁按"空集通过"处理（不是静默跳过）' : `已扫描 ${scannedFiles} 个源码文件`
  ) === true
    ? 0
    : 1

if (scannedFiles === 0) {
  console.log(C.dim('  · 提示：分包源码由核心契约/部件几何/固定翼布局/界面交互/AI接入/交换校验 六个领域提供'))
}
