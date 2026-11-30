import type { AeroAirfoilPolarData, DocumentLike } from '../ports'

export interface LoadedPolarFile {
  polars: Record<string, AeroAirfoilPolarData>
  warnings: string[]
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 校验曲线文件，并按翼型内容哈希重新关联当前项目。 */
export function parseAirfoilPolarFile(text: string, document: DocumentLike): LoadedPolarFile {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw new Error('E_AERO_POLAR_FILE_INVALID:不是有效 JSON') }
  if (!raw || typeof raw !== 'object') throw new Error('E_AERO_POLAR_FILE_INVALID')
  const root = raw as Record<string, unknown>
  if (root.schema !== 'fastlda.airfoil-polars/v1' || !root.polars || typeof root.polars !== 'object') {
    throw new Error('E_AERO_POLAR_FILE_INVALID:不是 FastLDA 翼型极曲线文件')
  }
  const bindings = (root.airfoilBindings && typeof root.airfoilBindings === 'object' ? root.airfoilBindings : {}) as Record<string, unknown>
  const assets = document.airfoils ?? {}
  const polars: Record<string, AeroAirfoilPolarData> = {}
  const warnings: string[] = []
  for (const [sourceId, value] of Object.entries(root.polars as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const data = value as Record<string, unknown>
    const binding = bindings[sourceId] as Record<string, unknown> | undefined
    const expectedHash = typeof binding?.contentHash === 'string' ? binding.contentHash : ''
    let targetId = assets[sourceId] ? sourceId : ''
    if (targetId && expectedHash && assets[targetId].contentHash !== expectedHash) targetId = ''
    if (!targetId && expectedHash) {
      targetId = Object.values(assets).find(asset => asset.contentHash === expectedHash)?.id ?? ''
    }
    if (!targetId) {
      warnings.push(`${sourceId}：未找到内容匹配的当前翼型，已跳过。`)
      continue
    }
    if (!Array.isArray(data.series)) continue
    const series = data.series.flatMap(entry => {
      if (!entry || typeof entry !== 'object') return []
      const series = entry as Record<string, unknown>
      if (!finite(series.reynolds) || series.reynolds <= 0 || !finite(series.mach) || series.mach < 0 || !Array.isArray(series.points)) return []
      const points = series.points.flatMap(value => {
        if (!value || typeof value !== 'object') return []
        const point = value as Record<string, unknown>
        if (!finite(point.alphaDeg) || !finite(point.cl) || !finite(point.cd) || point.cd < 0 || !finite(point.cm)) return []
        return [{ alphaDeg: point.alphaDeg, cl: point.cl, cd: point.cd, cm: point.cm }]
      }).sort((a, b) => a.alphaDeg - b.alphaDeg)
      return [{ reynolds: series.reynolds, mach: series.mach, points }]
    })
    if (series.length === 0 || series.every(item => item.points.length < 2)) {
      warnings.push(`${sourceId}：没有足够的有效数据点，已跳过。`)
      continue
    }
    polars[targetId] = {
      airfoilId: targetId,
      source: typeof data.source === 'string' ? data.source : '导入的翼型极曲线',
      series,
    }
  }
  if (Object.keys(polars).length === 0) throw new Error('E_AERO_POLAR_FILE_NO_MATCH:没有可与当前项目匹配的有效翼型曲线')
  return { polars, warnings }
}
