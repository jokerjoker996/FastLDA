/** 真实项目 STEP 导出与 B-Rep 回读验证。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readProjectPackage } from '@fastlda/io'
import type { DocumentLike } from '@fastlda/ui'
import { buildStepFromDocument } from '../apps/desktop/src/renderer/src/bridge/step'
import { loadCad } from '../apps/desktop/src/renderer/src/bridge/cad-loader'

const source = process.argv[2]
if (!source) throw new Error('用法：vite-node --config vitest.config.ts scripts/native-step-demo.ts <demo.fastlda> [输出.step]')
const target = resolve(process.argv[3] ?? 'tmp/demo-native.step')
const opened = readProjectPackage(new Uint8Array(readFileSync(resolve(source))))
if (!opened.ok || !opened.document) throw new Error('项目读取失败')
const built = await buildStepFromDocument(opened.document as unknown as DocumentLike)
writeFileSync(target, built.bytes)
const cad = await loadCad()
const imported = cad.unwrap(await cad.importSTEP(new Blob([built.bytes])))
const report = {
  output: target,
  bytes: built.bytes.byteLength,
  exactPartIds: built.exactPartIds,
  meshPartIds: built.meshPartIds,
  warnings: built.warnings,
  roundTripShape: cad.shapeType(imported),
  roundTripVolumeMm3: cad.shape(imported).volume(),
}
console.log(JSON.stringify(report, null, 2))
