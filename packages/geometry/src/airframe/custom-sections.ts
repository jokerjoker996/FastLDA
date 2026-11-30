/** 自定义机身截面：点列规范化、矩形起点与可定位校验。 */

import type { Vec2 } from '../shared/math.js'
import { dedupeLoop, loopArea2d, loopIsCcw } from '../shared/profiles.js'
import type { PartSection } from '../parts/types.js'

export interface CustomLoopResult {
  loop: Vec2[]
  width: number
  height: number
  centered: boolean
}

export function normalizeCustomLoop(input: readonly Vec2[]): CustomLoopResult {
  if (input.length < 3) throw new Error('E_CUSTOM_LOOP_COUNT: 自定义截面至少需要 3 个点')
  if (input.length > 128) throw new Error('E_CUSTOM_LOOP_COUNT: 单截面最多 128 个点')
  if (input.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))) throw new Error('E_CUSTOM_LOOP_NUMBER: 截面点必须是有限 [y,z] 数值')
  let loop = dedupeLoop(input)
  if (loop.length < 3) throw new Error('E_CUSTOM_LOOP_DUPLICATE: 去重后有效点不足 3 个')
  const minY = Math.min(...loop.map(point => point[0])); const maxY = Math.max(...loop.map(point => point[0]))
  const minZ = Math.min(...loop.map(point => point[1])); const maxZ = Math.max(...loop.map(point => point[1]))
  const width = maxY - minY; const height = maxZ - minZ
  if (!(width > 1e-6 && height > 1e-6)) throw new Error('E_CUSTOM_LOOP_EMPTY: 截面宽度和高度必须大于 0')
  const centerY = (minY + maxY) / 2; const centerZ = (minZ + maxZ) / 2
  const centered = Math.abs(centerY) > 1e-8 || Math.abs(centerZ) > 1e-8
  loop = loop.map(point => [point[0] - centerY, point[1] - centerZ] as Vec2)
  if (!loopIsCcw(loop)) loop.reverse()
  for (let a = 0; a < loop.length; a += 1) {
    for (let b = a + 1; b < loop.length; b += 1) {
      if (a === 0 && b === loop.length - 1) continue
      if (b === a + 1 || a === b) continue
      if (intersects(loop[a]!, loop[(a + 1) % loop.length]!, loop[b]!, loop[(b + 1) % loop.length]!)) throw new Error(`E_CUSTOM_LOOP_SELF_INTERSECT: 截面边 ${a + 1} 与 ${b + 1} 自交`)
    }
  }
  if (Math.abs(loopArea2d(loop)) < 1e-6) throw new Error('E_CUSTOM_LOOP_AREA: 截面面积必须大于 0')
  return { loop, width, height, centered }
}

export function rectangularBodySections(width = 120, height = 100): PartSection[] {
  const loop: Vec2[] = [[-width / 2, -height / 2], [width / 2, -height / 2], [width / 2, height / 2], [-width / 2, height / 2]]
  return [0, 0.5, 1].map(station => ({ station, width, height, family: 'custom', customLoop: loop.map(point => [...point] as Vec2) }))
}

export function customSectionAt(station: number, input: readonly Vec2[]): PartSection {
  if (!Number.isFinite(station) || station < 0 || station > 1) throw new Error('E_BODY_STATION: 站位必须在 0..1')
  const normalized = normalizeCustomLoop(input)
  return { station, width: normalized.width, height: normalized.height, family: 'custom', customLoop: normalized.loop }
}

function intersects(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const cross = (p: Vec2, q: Vec2, r: Vec2): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const abC = cross(a, b, c); const abD = cross(a, b, d); const cdA = cross(c, d, a); const cdB = cross(c, d, b)
  const epsilon = 1e-8
  if ([abC, abD, cdA, cdB].some(value => Math.abs(value) <= epsilon)) return false
  return ((abC > 0 && abD < 0) || (abC < 0 && abD > 0)) && ((cdA > 0 && cdB < 0) || (cdA < 0 && cdB > 0))
}
