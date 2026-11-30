/** 运行：vite-node scripts/native-aero-demo.ts <demo.fastlda> [结果.json] */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readProjectPackage } from '@fastlda/io'
import { solveDesignAero } from '../packages/aero/src/design'

const source = process.argv[2]
if (!source) throw new Error('用法：vite-node scripts/native-aero-demo.ts <demo.fastlda> [结果.json]')
const output = resolve(process.argv[3] ?? 'tmp/native-aero-demo-result.json')
const opened = readProjectPackage(new Uint8Array(readFileSync(resolve(source))))
if (!opened.ok) throw new Error(JSON.stringify(opened.issues))
if (!opened.document) throw new Error('项目包没有可计算的设计文档')
const result = solveDesignAero(opened.document, {
  freestream: [-15, 0, 0],
  angleOfAttackDeg: 2,
  spanwisePanels: 8,
  chordwisePanels: 4,
  rotorRpm: {},
})
const report = {
  solver: 'FastLDA native experimental VLM/BEM; no SUAVE',
  sourceRevision: opened.document.revision,
  uniqueWingCount: result.mesh.surfaces.length,
  duplicateWingIds: result.mesh.duplicateWingIds,
  panelCount: result.vlm.panels.length,
  totalLiftingSurfaceAreaM2: result.vlm.referenceArea,
  velocityMps: 15,
  angleOfAttackDeg: 2,
  cl: result.vlm.cl,
  liftN: result.vlm.lift,
  forceN: result.vlm.force,
  momentNmAboutGlobalOrigin: result.vlm.moment,
  rotorCount: Object.keys(result.rotors).length,
  skippedRotorIds: result.skippedRotorIds,
  warnings: result.warnings,
  scope: '数值链路试验，不是气动精度验证；不含机身/布尔网格、翼型弯度、黏性阻力和失速。',
}
writeFileSync(output, JSON.stringify({ ...report, panels: result.vlm.panels }, null, 2) + '\n')
console.log(JSON.stringify({ ...report, output }, null, 2))
