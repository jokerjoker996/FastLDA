/** 真实项目的翼身耦合与可视化数据导出，不使用 SUAVE。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readProjectPackage } from '@fastlda/io'
import { solveDesignIterative } from '../packages/aero/src/coupled-design'

const source = process.argv[2]
if (!source) throw new Error('用法：vite-node --config vitest.config.ts scripts/native-coupled-demo.ts <demo.fastlda> [结果.json] [hybrid|panel3d]')
const output = resolve(process.argv[3] ?? 'tmp/native-coupled-demo-result.json')
const solverMode = process.argv[4] === 'panel3d-lifting' ? 'panel3d-lifting' : process.argv[4] === 'panel3d' ? 'panel3d' : 'hybrid'
const opened = readProjectPackage(new Uint8Array(readFileSync(resolve(source))))
if (!opened.ok || !opened.document) throw new Error(JSON.stringify(opened))
const rotorRpm: Record<string, number> = {}
for (const component of Object.values(opened.document.components)) {
  if (component.type === 'rot' || component.type === 'prop') rotorRpm[component.id] = 6000
}
const result = solveDesignIterative(opened.document, {
  solverMode,
  freestream: [-15, 0, 0], angleOfAttackDeg: 2,
  spanwisePanels: 6, chordwisePanels: 3,
  bodyAxialPanels: 4, bodyRadialPanels: 10,
  armAxialPanels: 2, armRadialPanels: 10,
  rotorRpm, maxIterations: 20, relaxation: 0.4, tolerance: 1e-3,
})
const summary = {
  solver: solverMode === 'panel3d-lifting'
    ? 'FastLDA native full-3D vortex rings + source panels + BEM; rigid wake; no SUAVE'
    : solverMode === 'panel3d'
      ? 'FastLDA native full-3D source panels + BEM; non-lifting potential flow; no SUAVE'
      : 'FastLDA native coupled VLM + source panels + BEM; no SUAVE',
  solverMode,
  sourceRevision: opened.document.revision,
  uniqueWingCount: result.mesh.surfaces.length,
  wingPanelCount: result.coupled.wingPanels.length,
  bodyPanelCount: result.coupled.bodyPanels.length,
  rotorCount: Object.keys(result.rotors).length,
  iterations: result.iterations,
  converged: result.converged,
  residualHistory: result.residualHistory,
  maxNormalResidual: result.coupled.maxNormalResidual,
  referenceAreaM2: result.coupled.referenceArea,
  cl: result.coupled.cl,
  clEngineeringMeaning: solverMode === 'panel3d'
    ? 'not-applicable-without-trailing-edge-circulation'
    : solverMode === 'panel3d-lifting' ? 'experimental-vortex-ring-rigid-wake' : 'hybrid-low-order-result',
  liftN: result.coupled.lift,
  forceN: result.coupled.force,
  momentNm: result.coupled.moment,
  bodyCpMin: Math.min(...result.coupled.bodyPanels.map((panel) => panel.cp)),
  bodyCpMax: Math.max(...result.coupled.bodyPanels.map((panel) => panel.cp)),
  warnings: result.warnings,
}
const serializable = {
  summary,
  wingPanels: result.coupled.wingPanels,
  bodyPanels: result.coupled.bodyPanels,
  filaments: result.coupled.filaments,
  wakeLength: result.coupled.wakeLength,
  rotorModels: result.rotorModels,
  skippedRotorIds: result.skippedRotorIds,
}
writeFileSync(output, JSON.stringify(serializable, null, 2) + '\n')
console.log(JSON.stringify({ ...summary, output }, null, 2))
