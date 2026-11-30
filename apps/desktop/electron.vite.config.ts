import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

/**
 * FastLDA 三进程构建配置（electron-vite 6）。
 *
 * 工程根 = `apps/desktop`（本文件所在目录），构建产物 `apps/desktop/out/`。
 *
 * 关键决策（与 06 报告的差异都写在这里，避免后人“看代码猜”）：
 * 1) **不使用 `externalizeDepsPlugin`**：主进程/preload 全量打包。
 *    理由：06 §9.1 K16 的 ESM-only 依赖（nanoid@6 / electron-store@12）与 CJS 主进程
 *    互操作只有在“打进 bundle”时才完全无害（06 的 K16 选项②）。代价是主进程产物变大，
 *    收益是启动期不会因为 `require` 一个 ESM-only 包而崩溃。
 * 2) **preload 输出 CJS（`index.cjs`）**：窗口启用 `sandbox: true` 时 Electron 不支持
 *    沙箱 preload 使用 ESM。改 `.cjs` 后缀可以让它在 `"type": "module"` 的包里仍是 CJS。
 * 3) 渲染进程的 `three` / `react` 等依赖放在 `devDependencies`（由 Vite 打包进 renderer），
 *    按 06 §4.2：写进 `dependencies` 会把它们整包塞进安装包。
 * 4) 别名统一指到各包 `src/index.ts`，首版不要求先构建 packages（源码直连）。
 * 5) **主进程是多入口**：除 `index` 外，`src/main/{io,ai}/index.ts` 存在时各自作为一个入口，
 *    产物为 `out/main/io.js` / `out/main/ai.js`（entryFileNames 是 `[name].js`）。
 *    原因：`main/public/module-registry.ts` 用运行时动态 import 挂载这两个可选模块
 *    （AI接入 / 交换校验 并行开发，缺模块时不许阻塞启动）。若主进程只打成一个 `index.js`，
 *    那个动态 import 在包内根本找不到目标文件，模块永远挂不上——这是**静默失败**，
 *    日志里只会有一条"未接入"，功能上表现为"AI/导出按钮永远提示尚未接入"。
 *    用 `existsSync` 决定入口列表，则"模块还没写"与"模块写好了"都能正常构建。
 *    ⚠️ 因此 `src/main/{io,ai}/index.ts` 的**文件名和层级不能变**：动态说明符是相对产物
 *    `out/main/index.js` 计算的（`./io.js`，回退 `./io/index.js`）。
 */

const repoRoot = resolve(__dirname, '../..')

/** 把 workspace 包别名收敛到一处，三份配置共用，避免三处漂移 */
const alias = {
  '@fastlda/contracts': resolve(repoRoot, 'packages/contracts/src/index.ts'),
  '@fastlda/core': resolve(repoRoot, 'packages/core/src/index.ts'),
  '@fastlda/geometry': resolve(repoRoot, 'packages/geometry/src/index.ts'),
  '@fastlda/aero': resolve(repoRoot, 'packages/aero/src/index.ts'),
  '@fastlda/io': resolve(repoRoot, 'packages/io/src/index.ts'),
  '@fastlda/ai': resolve(repoRoot, 'packages/ai/src/index.ts'),
  '@fastlda/ui': resolve(repoRoot, 'packages/ui/src/index.ts')
}

/** 可选主进程模块入口：文件存在才加入（缺失不是错误，见上面的第 5 条） */
const optionalMainEntries: Record<string, string> = {}
for (const name of ['io', 'ai']) {
  const entry = resolve(__dirname, `src/main/${name}/index.ts`)
  if (existsSync(entry)) optionalMainEntries[name] = entry
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      outDir: 'out/main',
      emptyOutDir: true,
      target: 'node22',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts'), ...optionalMainEntries },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  preload: {
    resolve: { alias },
    build: {
      outDir: 'out/preload',
      emptyOutDir: true,
      target: 'node22',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias },
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      emptyOutDir: true,
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') }
      }
    }
  }
})
