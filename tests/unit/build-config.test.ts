/**
 * 构建配置的源码断言（工程交付自有门禁）。
 *
 * 为什么对配置文件写测试：这里有三条**失败时完全静默**的约定，编译器不会报、运行时只会表现为
 * "某个按钮永远提示未接入"或"窗口白屏"。在没有打包产物的环境下，读源码断言是唯一能防回归手段。
 *
 * 1) preload 必须是 CJS（`sandbox: true` 下 Electron 不支持 ESM preload），文件名 `index.cjs`，
 *    且 `window.ts` 的 PRELOAD_PATH 必须指向同一个名字；
 * 2) 主进程必须是**多入口**，否则 `main/io`、`main/ai` 的动态 import 永远解析不到；
 * 3) 三个进程的产物目录必须互不覆盖（out/main / out/preload / out/renderer）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const desktopRoot = join(repoRoot, 'apps', 'desktop')

const viteConfig = readFileSync(join(desktopRoot, 'electron.vite.config.ts'), 'utf8')
const windowSource = readFileSync(join(desktopRoot, 'src', 'main', 'window.ts'), 'utf8')
const registrySource = readFileSync(
  join(desktopRoot, 'src', 'main', 'public', 'module-registry.ts'),
  'utf8'
)

describe('electron-vite 三进程配置', () => {
  it('preload 输出 CJS 且文件名为 index.cjs（sandbox 下 ESM preload 不被支持）', () => {
    expect(viteConfig).toMatch(/format:\s*'cjs'/)
    // 断言产物名规则本身，而不是靠注释里出现的字符串
    expect(viteConfig).toMatch(/entryFileNames:\s*'\[name\]\.cjs'/)
  })

  it('主窗口的 preload 路径与构建产物名一致（改一处没改另一处会白屏）', () => {
    expect(windowSource).toContain('index.cjs')
    expect(viteConfig).toContain('index.cjs')
  })

  it('三个进程各自独立输出目录，互不覆盖', () => {
    expect(viteConfig).toContain("outDir: 'out/main'")
    expect(viteConfig).toContain("outDir: 'out/preload'")
    expect(viteConfig).toContain('out/renderer')
  })

  it('主进程是多入口：io / ai 存在时各自产出 out/main/<id>.js', () => {
    expect(viteConfig).toContain('optionalMainEntries')
    expect(viteConfig).toContain('existsSync')
    expect(viteConfig).toMatch(/for\s*\(const name of\s*\['io', 'ai'\]\)/)
  })

  it('renderer 入口固定在 src/renderer/index.html（界面交互交付位置）', () => {
    expect(viteConfig).toContain("resolve(__dirname, 'src/renderer')")
    expect(viteConfig).toContain('src/renderer/index.html')
  })
})

describe('可选模块装配约定', () => {
  it('动态说明符是相对路径（带 ./ 前缀），不是裸包名', () => {
    // 裸说明符会被 Node 当成 npm 包名，在 node_modules 里找不到 → 静默挂不上
    expect(registrySource).toContain('`./${spec.id}.js`')
    expect(registrySource).not.toMatch(/const specifier = spec\.pathSegments\.join/)
  })

  it('同时兼容目录入口写法（回退候选）', () => {
    expect(registrySource).toContain('`./${spec.id}/index.js`')
  })

  it('模块加载失败不抛出（主窗口必须先能开起来）', () => {
    expect(registrySource).toMatch(/catch\s*\(err\)/)
    // 只记录结果，不在加载阶段 throw 到调用方
    expect(registrySource).not.toMatch(/throw new Error\(`主进程模块/)
  })
})
