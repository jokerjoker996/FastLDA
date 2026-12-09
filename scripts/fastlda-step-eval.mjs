/** 用 Vite 构建有限 Electron Step 评测宿主并等待其退出；不启动常驻进程。 */
import { build } from 'vite'
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'node_modules/.cache/fastlda-step-eval')
console.log(JSON.stringify({ stage: 'vite-build-start' }))
await build({
  root,
  configFile: resolve(root, 'vitest.config.ts'),
  logLevel: 'silent',
  build: {
    target: 'node22',
    ssr: true,
    outDir,
    emptyOutDir: true,
    lib: { entry: resolve(root, 'tools/fastlda-step-eval-electron.ts'), formats: ['es'], fileName: () => 'electron.js' },
    rollupOptions: { external: ['electron'], output: { entryFileName: 'electron.js' } },
  },
})
console.log(JSON.stringify({ stage: 'vite-build-done' }))
const electron = resolve(root, 'node_modules/electron/dist/electron.exe')
const entry = resolve(outDir, 'fastlda-step-eval-electron.js')
const childEnv = { ...process.env }
delete childEnv.ELECTRON_RUN_AS_NODE
const child = spawn(electron, ['--no-sandbox', entry, ...process.argv.slice(2)], {
  cwd: root,
  env: childEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
child.stdout.on('data', chunk => process.stdout.write(chunk))
child.stderr.on('data', chunk => process.stderr.write(chunk))
const code = await new Promise(resolveExit => child.once('close', resolveExit))
process.exitCode = typeof code === 'number' ? code : 1
