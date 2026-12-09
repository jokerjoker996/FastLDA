/** 构建并可选运行真实 Step Joby 长程验收；不启动常驻服务，不读取或打印密钥。 */
import { build } from 'vite'
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'node_modules/.cache/fastlda-joby-long-run-eval')
console.log(JSON.stringify({ stage: 'joby-eval-build-start' }))
await build({
  root,
  configFile: resolve(root, 'vitest.config.ts'),
  logLevel: 'silent',
  build: {
    target: 'node22', ssr: true, outDir, emptyOutDir: true,
    lib: { entry: resolve(root, 'tools/fastlda-joby-long-run-eval.ts'), formats: ['es'], fileName: () => 'electron.js' },
    rollupOptions: { external: ['electron'], output: { entryFileName: 'electron.js' } },
  },
})
console.log(JSON.stringify({ stage: 'joby-eval-build-done' }))
if (!process.argv.includes('--build-only')) {
  const childEnv = { ...process.env }
  delete childEnv.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(root, 'node_modules/electron/dist/electron.exe'), ['--no-sandbox', resolve(outDir, 'fastlda-joby-long-run-eval.js')], {
    cwd: root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  child.stdout.on('data', chunk => process.stdout.write(chunk))
  child.stderr.on('data', chunk => process.stderr.write(chunk))
  const code = await new Promise(resolveExit => child.once('close', resolveExit))
  process.exitCode = typeof code === 'number' ? code : 1
}
