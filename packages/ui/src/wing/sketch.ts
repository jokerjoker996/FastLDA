import { materializeSections } from '@fastlda/geometry'
import type { ParamValue } from '../ports'

export interface SketchSection {
  sid?: string
  stationSpan: number
  leX: number
  chord: number
  source: Record<string, unknown>
}

export function sketchSectionsFromParams(params: Record<string, ParamValue>): SketchSection[] {
  const normalized: Record<string, ParamValue> = {
    wingMode: 'template', span: 1000, rootChord: 300, tipChord: 180,
    sweepDeg: 10, dihedralDeg: 0, twistDeg: 0, incidenceDeg: 0, thicknessScale: 1,
    ...params,
  }
  const hasSections = normalized['wingMode'] === 'sections' && Array.isArray(normalized['sections']) && normalized['sections'].length >= 2
  const raw = hasSections
    ? normalized['sections'] as unknown as Record<string, unknown>[]
    : materializeSections({ ...normalized, wingMode: 'template' } as never) as unknown as Record<string, unknown>[]
  return raw.map(section => {
    const offset = Array.isArray(section['leOffset']) ? section['leOffset'] as unknown[] : [0, 0, 0]
    return {
      ...(typeof section['sid'] === 'string' ? { sid: section['sid'] } : {}),
      stationSpan: Number(section['stationSpan'] ?? 0),
      leX: Number(offset[0] ?? 0),
      chord: Number(section['chord'] ?? 1),
      source: { ...section },
    }
  }).sort((a, b) => a.stationSpan - b.stationSpan)
}

export function sketchSectionsPayload(sections: readonly SketchSection[]): Record<string, unknown>[] {
  return [...sections].sort((a, b) => a.stationSpan - b.stationSpan).map(section => {
    const previousOffset = Array.isArray(section.source['leOffset']) ? section.source['leOffset'] as unknown[] : [0, 0, 0]
    return {
      ...section.source,
      ...(section.sid ? { sid: section.sid } : {}),
      stationSpan: section.stationSpan,
      chord: section.chord,
      leOffset: [section.leX, 0, Number(previousOffset[2] ?? 0)],
    }
  })
}

export function redistributeSections(sections: readonly SketchSection[], count: number): SketchSection[] {
  if (!Number.isInteger(count) || count < 2 || count > 12) throw new Error('截面数量必须为 2–12 的整数')
  if (sections.length < 2) throw new Error('至少需要两个已有截面')
  const ordered = [...sections].sort((a, b) => a.stationSpan - b.stationSpan)
  const first = ordered[0]!
  const last = ordered[ordered.length - 1]!
  if (!Number.isFinite(first.stationSpan) || !Number.isFinite(last.stationSpan) || !(last.stationSpan > first.stationSpan)) {
    throw new Error('原截面的展向站位必须有限且严格递增')
  }
  const clone = (section: SketchSection): SketchSection => ({ ...section, source: { ...section.source } })
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) return clone(first)
    if (index === count - 1) return clone(last)
    const stationSpan = first.stationSpan + (last.stationSpan - first.stationSpan) * index / (count - 1)
    let right = ordered.findIndex(section => section.stationSpan >= stationSpan)
    if (right < 1) right = 1
    const a = ordered[right - 1]!
    const b = ordered[right]!
    const ratio = b.stationSpan > a.stationSpan ? (stationSpan - a.stationSpan) / (b.stationSpan - a.stationSpan) : 0
    const nearest = ratio <= 0.5 ? a : b
    const source = { ...nearest.source }
    delete source['sid']
    return {
      stationSpan,
      leX: a.leX + (b.leX - a.leX) * ratio,
      chord: a.chord + (b.chord - a.chord) * ratio,
      source,
    }
  })
}

export function validateSketchSections(sections: readonly SketchSection[]): string[] {
  const errors: string[] = []
  if (sections.length < 2 || sections.length > 12) errors.push('截面数量必须为 2–12')
  const ordered = [...sections].sort((a, b) => a.stationSpan - b.stationSpan)
  for (let index = 0; index < ordered.length; index += 1) {
    const section = ordered[index] as SketchSection
    if (!Number.isFinite(section.stationSpan) || !Number.isFinite(section.leX) || !(section.chord > 0)) errors.push(`截面 ${index + 1} 的站位或弦长无效`)
    if (index > 0 && !(section.stationSpan > (ordered[index - 1] as SketchSection).stationSpan)) errors.push('展向站位必须严格递增')
  }
  if (errors.length > 0) return errors
  const leading = ordered.map(section => [section.leX, section.stationSpan] as [number, number])
  const trailing = ordered.map(section => [section.leX - section.chord, section.stationSpan] as [number, number])
  const polygon = [...leading, ...trailing.reverse()]
  for (let a = 0; a < polygon.length; a += 1) {
    for (let b = a + 2; b < polygon.length; b += 1) {
      if (a === 0 && b === polygon.length - 1) continue
      if (segmentsIntersect(polygon[a]!, polygon[(a + 1) % polygon.length]!, polygon[b]!, polygon[(b + 1) % polygon.length]!)) {
        errors.push('平面轮廓存在自交')
        return errors
      }
    }
  }
  return errors
}

function segmentsIntersect(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const cross = (p: [number, number], q: [number, number], r: [number, number]): number =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const abC = cross(a, b, c)
  const abD = cross(a, b, d)
  const cdA = cross(c, d, a)
  const cdB = cross(c, d, b)
  const epsilon = 1e-8
  if (Math.abs(abC) <= epsilon && Math.abs(abD) <= epsilon && Math.abs(cdA) <= epsilon && Math.abs(cdB) <= epsilon) return false
  return ((abC > epsilon && abD < -epsilon) || (abC < -epsilon && abD > epsilon)) &&
    ((cdA > epsilon && cdB < -epsilon) || (cdA < -epsilon && cdB > epsilon))
}
