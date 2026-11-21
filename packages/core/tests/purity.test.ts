/**
 * 内核可移植性与依赖方向守卫（06 §4.1 R-A / R-B / R-D）。
 *
 * 覆盖**两个 kernel 级包**：`packages/contracts`（最底层）与 `packages/core`。
 *
 * 定位（与工程交付对齐的账）：**权威门禁只有一份** —— `scripts/check-kernel-purity.mjs`
 * （`pnpm verify` 跑的那条）。本文件是**刻意保留的第二道防线**（加法，不是替代）：
 * 它在 `vitest` 里多查一遍，因此漂移的失效模式只是"第二道防线漏查"，**不会产生假绿**
 * （权威门禁仍会拦）。改权威门禁的禁用名单（`BANNED_GLOBALS`）时要同步这里。
 *
 * 本文件比权威门禁**多查**的那一条是分层依赖方向：
 * - `packages/contracts` 是最底层 → **不得 import 任何 `@fastlda/*`**（含自引用）；
 * - `packages/core` → 只允许 import `@fastlda/contracts`（**永不 import io/ai/ui/geometry**，
 *   防包级环；io 侧用 `ValidationContext.docHashOf` 端口注入内核指纹，两边互不依赖）。
 *
 * 禁项（两包一致）：`electron` / `react` / `react-dom` / `@electron/*` / `three` / `zustand`；
 * `node:fs|path|os|crypto`；`process.env` / `Date.now(` / `new Date()` / `Math.random(` /
 * `localStorage` / `sessionStorage` / `fetch(` / **DOM 专有成员**。
 *
 * 注意：**不禁裸 `document`** —— 它是本领域名词（`FastLDADocument`），
 * `document.components[...]` / `serializeDesignDocument(document)` 都是正常用法。
 *
 * 本文件只扫描源码文本、不执行被扫描模块；它自身位于 `tests/`，不在扫描范围内。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** `packages/` 目录（本文件位于 `packages/core/tests/`）。 */
const PACKAGES_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface ScanTarget {
  name: string;
  dir: string;
  /** 允许 import 的 `@fastlda/*` 兄弟包（最底层为 `[]`）。 */
  allowedSiblingImports: readonly string[];
}

const TARGETS: readonly ScanTarget[] = [
  { name: 'contracts', dir: join(PACKAGES_ROOT, 'contracts', 'src'), allowedSiblingImports: [] },
  {
    name: 'core',
    dir: join(PACKAGES_ROOT, 'core', 'src'),
    allowedSiblingImports: ['@fastlda/contracts']
  }
];

/** 递归收集 `src/**` 下的源文件（跳过 node_modules/out/dist）。 */
function collectSourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === 'out' || entry === 'dist') continue;
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectSourceFiles(full));
      continue;
    }
    if (/\.(ts|tsx|mts|cts)$/.test(entry)) out.push(full);
  }
  return out;
}

/** 读取一行里 `//` 之后的注释（保守：`//` 前出现引号或 `:` 时不截断，避免误伤 URL）。 */
function stripLineComment(line: string): string {
  const index = line.indexOf('//');
  if (index < 0) return line;
  const before = line.slice(0, index);
  if (before.includes('"') || before.includes("'") || before.includes(':')) return line;
  return before;
}

interface SourceFile {
  path: string;
  lines: string[];
}

const SOURCES: ReadonlyMap<string, SourceFile[]> = new Map(
  TARGETS.map((target): [string, SourceFile[]] => [
    target.name,
    collectSourceFiles(target.dir).map((path) => ({
      path,
      lines: readFileSync(path, 'utf8').split(/\r?\n/)
    }))
  ])
);

/** 在某个目标的源码里命中正则的行（返回 `文件:行: 内容`）。 */
function scan(target: ScanTarget, pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const file of SOURCES.get(target.name) ?? []) {
    // 块注释里的禁用名只是说明文字，不是可执行代码；先剔除再逐行扫描。
    const sourceLines = file.lines.join('\n').replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/);
    sourceLines.forEach((line, index) => {
      const code = stripLineComment(line);
      if (pattern.test(code)) hits.push(`${file.path}:${index + 1}: ${line.trim()}`);
      pattern.lastIndex = 0;
    });
  }
  return hits;
}

/** 收集某个目标里出现的 `@fastlda/*` 包名（去重、排序）。 */
function siblingImportsOf(target: ScanTarget): string[] {
  const found = new Set<string>();
  const pattern = /from\s+['"](@fastlda\/[a-z-]+)['"]/g;
  for (const file of SOURCES.get(target.name) ?? []) {
    for (const line of file.lines) {
      for (const match of stripLineComment(line).matchAll(pattern)) {
        if (match[1] !== undefined) found.add(match[1]);
      }
    }
  }
  return [...found].sort();
}

describe('内核依赖方向与纯度（R-A / R-B / R-D）', () => {
  it('哨兵：两个包的入口 index.ts 都在扫描范围内（防路径/扩展名规则写错导致空扫描）', () => {
    // 刻意不用"文件数 > N"：数值下限会把"合法重构（合并文件）"变成红灯。
    // "必须扫到 `<pkg>/src/index.ts`" 覆盖真实风险：路径写错、扩展名规则写窄、目录被挪。
    // （这条与工程交付权威门禁的哨兵形态一致。）
    for (const target of TARGETS) {
      const entry = join(target.dir, 'index.ts');
      const entryFound = (SOURCES.get(target.name) ?? []).some((file) => file.path === entry);
      expect({ package: target.name, entryFound }).toEqual({ package: target.name, entryFound: true });
    }
  });

  it('依赖方向：contracts 不 import 任何 @fastlda/*；core 只 import @fastlda/contracts', () => {
    for (const target of TARGETS) {
      const unexpected = siblingImportsOf(target).filter(
        (name) => !target.allowedSiblingImports.includes(name)
      );
      expect({ package: target.name, unexpected }).toEqual({ package: target.name, unexpected: [] });
    }
  });

  it('不 import electron / react / react-dom / @electron/* / three / zustand', () => {
    const pattern = /from\s+['"](electron|react|react-dom|three|zustand|@electron\/[^'"]*)['"]/;
    for (const target of TARGETS) expect(scan(target, pattern)).toEqual([]);
  });

  it('不 import node:fs / node:path / node:os / node:crypto（文件与时钟必须走 port 注入）', () => {
    const pattern = /from\s+['"]node:(fs|path|os|crypto)/;
    for (const target of TARGETS) expect(scan(target, pattern)).toEqual([]);
  });

  it('不直接使用环境全局与 DOM 专有成员', () => {
    // 口径与 `scripts/check-kernel-purity.mjs` 的 `BANNED_GLOBALS` 同源（工程交付维护）。
    const domDocument =
      /document\.(createElement|createElementNS|createTextNode|createDocumentFragment|querySelector|querySelectorAll|getElementById|getElementsByName|getElementsByClassName|getElementsByTagName|documentElement|adoptedStyleSheets|addEventListener|removeEventListener)/;
    const domWindow =
      /\b(window|globalThis|self)\.(document|location|navigator|history|matchMedia|getComputedStyle|devicePixelRatio|innerWidth|innerHeight|requestAnimationFrame|requestIdleCallback|postMessage|addEventListener|removeEventListener)/;
    const envGlobals =
      /process\.env|\bDate\.now\s*\(|new\s+Date\s*\(\s*\)|\bMath\.random\s*\(|localStorage|sessionStorage|\bfetch\s*\(/;
    for (const target of TARGETS) {
      for (const pattern of [domDocument, domWindow, envGlobals]) {
        expect({ package: target.name, hits: scan(target, pattern) }).toEqual({
          package: target.name,
          hits: []
        });
      }
    }
  });
});
