/** 翼型几何到气动中弧面的纯函数适配；坐标均为归一化弦长。 */
import type { Airfoil } from '@fastlda/contracts'
import { interpolateY, sortSurfaceByXAscending } from '@fastlda/geometry'

export type CamberPoint = readonly [number, number]

/** 由上下表面在同一弦向站位的平均高度生成中弧线，适用于 NACA 与导入翼型。 */
export function meanCamberLine(airfoil: Pick<Airfoil, 'upperPts' | 'lowerPts'>, pointCount = 81): CamberPoint[] {
  const upper = sortSurfaceByXAscending(airfoil.upperPts)
  const lower = sortSurfaceByXAscending(airfoil.lowerPts)
  if (upper.length < 2 || lower.length < 2) throw new Error('E_AERO_AIRFOIL_GEOMETRY')
  const count = Math.max(5, Math.round(pointCount))
  return Array.from({ length: count }, (_, index) => {
    const x = 0.5 - 0.5 * Math.cos(Math.PI * index / (count - 1))
    return [x, 0.5 * (interpolateY(upper, x) + interpolateY(lower, x))]
  })
}

export function camberYAt(line: readonly CamberPoint[] | undefined, fraction: number): number {
  if (!line || line.length === 0) return 0
  const x = Math.max(0, Math.min(1, fraction))
  if (x <= line[0][0]) return line[0][1]
  for (let index = 1; index < line.length; index += 1) {
    const right = line[index]
    const left = line[index - 1]
    if (x > right[0]) continue
    const span = Math.max(1e-12, right[0] - left[0])
    const t = (x - left[0]) / span
    return left[1] + (right[1] - left[1]) * t
  }
  return line[line.length - 1][1]
}
