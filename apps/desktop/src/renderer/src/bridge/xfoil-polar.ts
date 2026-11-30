/** 在本地 Worker 中调用真实 XFOIL，生成带有效边界的翼型极曲线。 */
import type { Airfoil } from '@fastlda/contracts'
import { airfoilGeometryFromAsset, toSeligText } from '@fastlda/geometry'
import type { AirfoilPolarData, AirfoilPolarSeries } from '@fastlda/aero'
import { WebXFOIL, parsePolarRows } from 'webxfoil-wasm'
import XfoilModule from 'webxfoil-wasm/dist/xfoil.js'
import xfoilWasmUrl from 'webxfoil-wasm/dist/xfoil.wasm?url'

export interface XfoilGenerationOptions {
  reynolds?: number[]
  mach?: number[]
  alphaMinDeg?: number
  alphaMaxDeg?: number
  alphaStepDeg?: number
  nCrit?: number
}

function nacaCode(airfoil: Airfoil): string | null {
  const generator = airfoil.generator
  if (generator?.kind !== 'naca4') return null
  return `${Math.round(generator.m * 100)}${Math.round(generator.p * 10)}${String(Math.round(generator.t * 100)).padStart(2, '0')}`
}

export async function generateAirfoilPolars(
  airfoils: Record<string, Airfoil>,
  options: XfoilGenerationOptions = {},
): Promise<{ polars: Record<string, AirfoilPolarData>; warnings: string[] }> {
  const reynolds = [...new Set(options.reynolds ?? [1e4, 5e4, 2e5, 1e6])].sort((a, b) => a - b)
  const mach = [...new Set(options.mach ?? [0, 0.3, 0.6])].sort((a, b) => a - b)
  const alphaMin = options.alphaMinDeg ?? -8
  const alphaMax = options.alphaMaxDeg ?? 16
  const alphaStep = options.alphaStepDeg ?? 1
  const nCrit = options.nCrit ?? 9
  const polars: Record<string, AirfoilPolarData> = {}
  const warnings: string[] = []
  for (const airfoil of Object.values(airfoils)) {
    const xfoil = await WebXFOIL.load({ moduleFactory: XfoilModule, wasmUrl: xfoilWasmUrl })
    const data: AirfoilPolarData = { airfoilId: airfoil.id, source: 'XFOIL 6.996 / WebXFOIL 0.1.1', series: [] }
    try {
      for (const ma of mach) {
        for (const re of reynolds) {
          const path = `/work/${airfoil.id.replace(/[^a-z0-9_-]/gi, '_')}_${re}_${ma}.polar`
          try {
            const code = nacaCode(airfoil)
            const builder = WebXFOIL.input()
            if (code) builder.naca(code)
            else builder.loadAirfoilText(toSeligText(airfoilGeometryFromAsset(airfoil)), { path: '/work/airfoil.dat', name: airfoil.name })
            const session = builder.add('PANE').oper()
              .add(`MACH ${ma}`).add(`VISC ${re}`).add(`NCRIT ${nCrit}`).add('ITER 100')
              .add('PACC').add(path).add('')
              .add(`ASEQ ${alphaMin} ${alphaMax} ${alphaStep}`)
              .add('PACC').toString()
            const { raw, output } = xfoil.run(session, { workDir: '/work', files: builder.files })
            if (raw.exitCode !== 0 || output.hasFortranError) {
              warnings.push(`${airfoil.name}：Re=${re}、M=${ma} 的 XFOIL 运行失败，未纳入插值。`)
              continue
            }
            const points = parsePolarRows(xfoil.readFile(path, 'utf8'))
              .filter(point => [point.alpha, point.cl, point.cd, point.cm].every(Number.isFinite) && point.cd >= 0)
              .map(point => ({ alphaDeg: point.alpha, cl: point.cl, cd: point.cd, cm: point.cm }))
              .sort((a, b) => a.alphaDeg - b.alphaDeg)
            const series: AirfoilPolarSeries = { reynolds: re, mach: ma, points }
            data.series.push(series)
            if (output.hasConvergenceFail) {
              warnings.push(`${airfoil.name}：Re=${re}、M=${ma} 有部分攻角未收敛；仅保留有效点，不跨缺口外推。`)
            }
            if (points.length < 2) warnings.push(`${airfoil.name}：Re=${re}、M=${ma} 的有效点不足，不能用于插值。`)
          } catch (error) {
            warnings.push(`${airfoil.name}：Re=${re}、M=${ma} 计算异常（${error instanceof Error ? error.message : String(error)}）。`)
            await xfoil.reset()
          }
        }
      }
    } finally {
      xfoil.destroy()
    }
    polars[airfoil.id] = data
  }
  return { polars, warnings }
}
