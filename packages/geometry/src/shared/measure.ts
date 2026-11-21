/**
 * 几何测量（`geometry.measure` 的唯一实现点）。
 *
 * 语义严格按 02 §5.4（05 的 CHK-MESH / CHK-OVL / CHK-DISC / CHK-DUCT-01 / CHK-BBOX 直接消费）：
 * - `bboxAabbMm`：**部件局部系**下的 AABB，**不含子部件**；随 `frame` 变化**不变**。
 * - `bboxWorldAabbMm`：同一几何施加 `frame` 后的世界 AABB，**仍不含子部件**；
 *   未提供 `frame` 时为 `null`（不猜）。
 * - `watertight`：按 body 统计；`composite=true` 表示"每个 body 都闭合，但整体是多个不相连 body"。
 * - `volumeQuality`：`exact`（单一闭合体）/ `sum-of-bodies`（复合体求和，**上界**）/
 *   `hull`（凸包，本包**不产出**：不实现 3D 凸包，见下方说明）/ `unavailable`（片体/退化）。
 * - `tipPathRadiusMm`：桨盘半径 `= diameter/2`，**`display` 在 disk/blades 间切换时不变**。
 * - `innerRadiusMm`：仅 `fastlda.duct` 返回；其余为 `null`，05 的 `CHK-DUCT-01` 必须降级而不是报错。
 *
 * 关于 `hull`：02 §5.4 允许"输入非 watertight 时退回凸包体积"。首版**不实现**三维凸包
 * （QuickHull 的复杂度与测试成本超出几何首版范围），因此不闭合的输入一律给
 * `volumeQuality='unavailable'` 且 `volumeMm3=null`，**绝不**用 AABB 体积冒充凸包体积。
 */

import type { AabbMm, FramePose, Vec3 } from './math.js'
import { aabbIsEmpty, emptyAabb, expandAabbByPoint, transformAabb } from './math.js'
import type { AnchorSet } from './anchors.js'
import type { BodyMesh } from './mesh.js'
import {
  meshAabb,
  meshDiagnostics,
  meshEulerCharacteristic,
  meshSignedVolume,
  meshTriangleCount,
  meshVertexAt,
  meshVertexCount
} from './mesh.js'

export type VolumeQuality = 'exact' | 'sum-of-bodies' | 'hull' | 'unavailable'

export interface MeasureResult {
  bboxAabbMm: AabbMm
  bboxWorldAabbMm: AabbMm | null
  anchors: AnchorSet
  /** 旋转类部件的转轴（= `anchors.shaft.direction` 的副本）；非旋转类为 `null`。 */
  axis: Vec3 | null
  tipPathRadiusMm: number | null
  innerRadiusMm: number | null
  triCount: number
  vertexCount: number
  watertight: boolean
  volumeMm3: number | null
  volumeQuality: VolumeQuality
  hullVolumeMm3: number | null
  composite: boolean
  bodyCount: number
  genus: number | null
  boundaryEdgeCount: number
  nonManifoldEdgeCount: number
  inconsistentWindingCount: number
  degenerateTriangleCount: number
}

export interface MeasureOptions {
  anchors: AnchorSet
  axis?: Vec3 | null
  tipPathRadiusMm?: number | null
  innerRadiusMm?: number | null
}

/** 对一组 body 做完整测量；`frame` 只影响 `bboxWorldAabbMm`。 */
export function measureBodies(
  bodies: readonly BodyMesh[],
  options: MeasureOptions,
  frame?: FramePose | null
): MeasureResult {
  let bbox = emptyAabb()
  let triCount = 0
  let vertexCount = 0
  let boundaryEdgeCount = 0
  let nonManifoldEdgeCount = 0
  let inconsistentWindingCount = 0
  let degenerateTriangleCount = 0
  let volumeSum = 0
  let allClosed = bodies.length > 0

  for (const body of bodies) {
    const bodyAabb = meshAabb(body.mesh)
    if (!aabbIsEmpty(bodyAabb)) {
      bbox = expandAabbByPoint(expandAabbByPoint(bbox, [bodyAabb[0], bodyAabb[1], bodyAabb[2]]), [
        bodyAabb[3],
        bodyAabb[4],
        bodyAabb[5]
      ])
    }
    triCount += meshTriangleCount(body.mesh)
    vertexCount += meshVertexCount(body.mesh)
    const diagnostics = meshDiagnostics(body.mesh)
    boundaryEdgeCount += diagnostics.boundaryEdgeCount
    nonManifoldEdgeCount += diagnostics.nonManifoldEdgeCount
    inconsistentWindingCount += diagnostics.inconsistentWindingCount
    degenerateTriangleCount += diagnostics.degenerateTriangleCount
    const closed = body.closed && diagnostics.boundaryEdgeCount === 0 && diagnostics.nonManifoldEdgeCount === 0
    if (!closed) allClosed = false
    if (closed) volumeSum += Math.abs(meshSignedVolume(body.mesh))
  }

  if (bodies.length === 0) {
    bbox = [0, 0, 0, 0, 0, 0]
    allClosed = false
  }

  const composite = bodies.length > 1
  const watertight = allClosed
  const volumeQuality: VolumeQuality = watertight ? (composite ? 'sum-of-bodies' : 'exact') : 'unavailable'
  const genus = bodies.length === 1 && watertight ? genusOf(bodies[0] as BodyMesh) : null

  return {
    bboxAabbMm: bbox,
    bboxWorldAabbMm: frame ? transformAabb(bbox, frame) : null,
    anchors: options.anchors,
    axis: options.axis ?? null,
    tipPathRadiusMm: options.tipPathRadiusMm ?? null,
    innerRadiusMm: options.innerRadiusMm ?? null,
    triCount,
    vertexCount,
    watertight,
    volumeMm3: watertight ? volumeSum : null,
    volumeQuality,
    hullVolumeMm3: null,
    composite,
    bodyCount: bodies.length,
    genus,
    boundaryEdgeCount,
    nonManifoldEdgeCount,
    inconsistentWindingCount,
    degenerateTriangleCount
  }
}

/** 单 body 的亏格：`χ = V − E + F`，闭可定向曲面 `genus = (2 − χ) / 2`。 */
function genusOf(body: BodyMesh): number | null {
  const counts = meshEulerCharacteristic(body.mesh)
  if (counts.edges === 0) return null
  const chi = counts.vertices - counts.edges + counts.triangles
  const genus = (2 - chi) / 2
  return Number.isFinite(genus) && Math.abs(genus - Math.round(genus)) < 1e-6 ? Math.round(genus) : null
}

/** 取一个 body 的最低/最高顶点坐标（调试与截面断言用）。 */
export function meshZRange(body: BodyMesh): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < meshVertexCount(body.mesh); i += 1) {
    const p = meshVertexAt(body.mesh, i)
    if (p[2] < min) min = p[2]
    if (p[2] > max) max = p[2]
  }
  return { min, max }
}
