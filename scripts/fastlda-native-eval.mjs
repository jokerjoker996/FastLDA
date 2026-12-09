/** 用现有 Vite 编译无窗口原生建模评测；不引入新依赖。 */
import { build } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'node_modules/.cache/fastlda-native-eval-cli')
await build({
  root,
  configFile: resolve(root, 'vitest.config.ts'),
  logLevel: 'silent',
  build: {
    target: 'node22',
    ssr: true,
    outDir,
    emptyOutDir: true,
    lib: { entry: resolve(root, 'tools/fastlda-native-eval.ts'), formats: ['es'], fileName: () => 'fastlda-native-eval.js' },
    rollupOptions: { output: { entryFileName: 'fastlda-native-eval.js' } },
  },
})
const runner = await import(pathToFileURL(resolve(outDir, 'fastlda-native-eval.js')).href)
await runner.main(process.argv.slice(2), root)
