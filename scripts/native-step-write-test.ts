import { readFileSync, statSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { handleExportStep } from '../apps/desktop/src/main/io/step-export'

const source = resolve('tmp/demo-native-lofted.step')
const target = resolve('tmp/demo-native-handler-test.step')
const result = await handleExportStep({
  bytes: new Uint8Array(readFileSync(source)),
  snapshot: { revision: 117 },
  filePath: target,
  overwrite: true,
}, {
  paths: {}, appVersion: 'experiment',
  logger: { info() {}, warn() {}, error() {}, debug() {} },
} as never)
if (!result.ok) throw new Error(JSON.stringify(result.error))
console.log(JSON.stringify({ ...result.value, observedBytes: statSync(target).size }, null, 2))
unlinkSync(target)
