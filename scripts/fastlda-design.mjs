/** 用现有 Vite 将无窗口 CLI 编译到本地缓存后执行；不引入新依赖。 */
import { build } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'node_modules/.cache/fastlda-design-cli')
await build({
  root,
  configFile: resolve(root, 'vitest.config.ts'),
  logLevel: 'silent',
  build: {
    target: 'node22',
    ssr: true,
    outDir,
    emptyOutDir: true,
    lib: { entry: resolve(root, 'tools/fastlda-design.ts'), formats: ['es'], fileName: () => 'fastlda-design.js' },
    rollupOptions: { output: { entryFileName: 'fastlda-design.js' } },
  },
})
await import(pathToFileURL(resolve(outDir, 'fastlda-design.js')).href)
