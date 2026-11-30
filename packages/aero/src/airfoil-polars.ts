/** 只插值有效 XFOIL 数据；不外推、不用薄翼型公式填补不收敛点。 */
import type { Polar } from './bem'

export interface AirfoilPolarPoint {
  alphaDeg: number
  cl: number
  cd: number
  cm: number
}

export interface AirfoilPolarSeries {
  reynolds: number
  mach: number
  /** 仅保存 XFOIL 已收敛且系数有限的点，按攻角排序。 */
  points: AirfoilPolarPoint[]
}

export interface AirfoilPolarData {
  airfoilId: string
  source: string
  series: AirfoilPolarSeries[]
}

export interface AeroPolarSample extends AirfoilPolarPoint {
  reynolds: number
  mach: number
  clMax: number
}

export type PolarLookup =
  | { ok: true; sample: AeroPolarSample }
  | { ok: false; reason: 'no-data' | 'outside-cl'; message: string }

function bracket(values: number[], value: number, logarithmic = false): [number, number, number] | null {
  if (values.length === 0) return null
  const tolerance = 1e-9
  if (value < values[0] - tolerance || value > values[values.length - 1] + tolerance) return null
  for (let index = 0; index < values.length; index += 1) {
    if (Math.abs(value - values[index]) <= tolerance) return [index, index, 0]
    if (index > 0 && value < values[index]) {
      const low = values[index - 1]
      const high = values[index]
      const t = logarithmic && low > 0 && high > 0
        ? Math.log(value / low) / Math.log(high / low)
        : (value - low) / (high - low)
      return [index - 1, index, Math.max(0, Math.min(1, t))]
    }
  }
  return [values.length - 1, values.length - 1, 0]
}

function blend(a: AeroPolarSample, b: AeroPolarSample, t: number): AeroPolarSample {
  return {
    alphaDeg: a.alphaDeg + (b.alphaDeg - a.alphaDeg) * t,
    cl: a.cl + (b.cl - a.cl) * t,
    cd: a.cd + (b.cd - a.cd) * t,
    cm: a.cm + (b.cm - a.cm) * t,
    reynolds: a.reynolds + (b.reynolds - a.reynolds) * t,
    mach: a.mach + (b.mach - a.mach) * t,
    clMax: a.clMax + (b.clMax - a.clMax) * t,
  }
}

function sampleSeries(series: AirfoilPolarSeries, mode: 'alpha' | 'cl', value: number): PolarLookup {
  const points = [...series.points].sort((a, b) => a.alphaDeg - b.alphaDeg)
  if (points.length < 2) return { ok: false, reason: 'no-data', message: '有效极曲线点不足' }
  const peak = points.reduce((best, point) => point.cl > best.cl ? point : best, points[0])
  if (mode === 'cl' && value > peak.cl) {
    return { ok: false, reason: 'outside-cl', message: `截面 Cl=${value.toFixed(4)} 超过有效最大值 ${peak.cl.toFixed(4)}` }
  }
  const candidates = mode === 'alpha' ? points : points.filter(point => point.alphaDeg <= peak.alphaDeg)
  const axis = candidates.map(point => mode === 'alpha' ? point.alphaDeg : point.cl)
  const order = axis.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value)
  const sortedAxis = order.map(entry => entry.value)
  const interval = bracket(sortedAxis, value)
  if (!interval) return { ok: false, reason: 'no-data', message: `${mode === 'alpha' ? '攻角' : '截面升力'}超出有效极曲线范围` }
  const [ia, ib, t] = interval
  const sampleAt = (entry: { index: number }): AeroPolarSample => ({
    ...candidates[entry.index], reynolds: series.reynolds, mach: series.mach, clMax: peak.cl,
  })
  const a = sampleAt(order[ia])
  const b = sampleAt(order[ib])
  return { ok: true, sample: blend(a, b, t) }
}

function lookup(data: AirfoilPolarData, mode: 'alpha' | 'cl', value: number, reynolds: number, mach: number): PolarLookup {
  if (!(reynolds > 0) || !Number.isFinite(mach) || mach < 0) {
    return { ok: false, reason: 'no-data', message: '雷诺数或马赫数无效' }
  }
  const reValues = [...new Set(data.series.map(series => series.reynolds))].sort((a, b) => a - b)
  const machValues = [...new Set(data.series.map(series => series.mach))].sort((a, b) => a - b)
  const reBracket = bracket(reValues, reynolds, true)
  const machBracket = bracket(machValues, mach)
  if (!reBracket || !machBracket) {
    return { ok: false, reason: 'no-data', message: `Re=${reynolds.toExponential(3)} 或 M=${mach.toFixed(3)} 超出计算网格` }
  }
  const [ri0, ri1, rt] = reBracket
  const [mi0, mi1, mt] = machBracket
  const corners: { sample: AeroPolarSample; weight: number }[] = []
  for (const [ri, rw] of [[ri0, 1 - rt], [ri1, rt]] as const) {
    for (const [mi, mw] of [[mi0, 1 - mt], [mi1, mt]] as const) {
      const re = reValues[ri]
      const ma = machValues[mi]
      const series = data.series.find(item => item.reynolds === re && item.mach === ma)
      if (!series) return { ok: false, reason: 'no-data', message: `缺少 Re=${re}、M=${ma} 的极曲线` }
      const result = sampleSeries(series, mode, value)
      if (!result.ok) return result
      corners.push({ sample: result.sample, weight: rw * mw })
    }
  }
  const weighted = (key: 'alphaDeg' | 'cl' | 'cd' | 'cm' | 'clMax'): number =>
    corners.reduce((sum, corner) => sum + corner.sample[key] * corner.weight, 0)
  const sample: AeroPolarSample = {
    alphaDeg: weighted('alphaDeg'), cl: weighted('cl'), cd: weighted('cd'), cm: weighted('cm'), clMax: weighted('clMax'),
    reynolds, mach,
  }
  if (mode === 'cl') sample.cl = value
  if (mode === 'alpha') sample.alphaDeg = value
  return { ok: true, sample }
}

export function lookupAlphaPolar(data: AirfoilPolarData, alphaRad: number, reynolds: number, mach: number): PolarLookup {
  return lookup(data, 'alpha', alphaRad * 180 / Math.PI, reynolds, mach)
}

export function lookupSectionPolar(data: AirfoilPolarData, sectionCl: number, reynolds: number, mach: number): PolarLookup {
  return lookup(data, 'cl', sectionCl, reynolds, mach)
}

export function lookupPanelPolar(
  database: Record<string, AirfoilPolarData>,
  reference: { airfoilId?: string; airfoilIdB?: string; airfoilBlend?: number },
  sectionCl: number,
  reynolds: number,
  mach: number,
): PolarLookup {
  const first = reference.airfoilId ? database[reference.airfoilId] : undefined
  if (!first) return { ok: false, reason: 'no-data', message: `缺少翼型 ${reference.airfoilId ?? '未指定'} 的极曲线` }
  const a = lookupSectionPolar(first, sectionCl, reynolds, mach)
  if (!a.ok || !reference.airfoilIdB) return a
  const second = database[reference.airfoilIdB]
  if (!second) return { ok: false, reason: 'no-data', message: `缺少翼型 ${reference.airfoilIdB} 的极曲线` }
  const b = lookupSectionPolar(second, sectionCl, reynolds, mach)
  if (!b.ok) return b
  return { ok: true, sample: blend(a.sample, b.sample, reference.airfoilBlend ?? 0) }
}

/** BEM 查询失败即显式报错，禁止回退到 thinAirfoilPolar。 */
export function bemPolarFromData(data: AirfoilPolarData): Polar {
  return (alphaRad, reynolds, mach) => {
    const result = lookupAlphaPolar(data, alphaRad, reynolds, mach)
    if (!result.ok) throw new Error(`E_AERO_POLAR_NO_DATA:${data.airfoilId}:${result.message}`)
    return { cl: result.sample.cl, cd: result.sample.cd }
  }
}
