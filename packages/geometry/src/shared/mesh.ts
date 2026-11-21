/**
 * 三角网格内核（零依赖，纯数组）。
 *
 * 为什么不用 three.js：全仓未安装 `three`，且 06 §4.1 要求 `geometry` 的生成器部分
 * 零 Electron/React/DOM 依赖、可在纯 node 直跑。因此本包自己产出一份最小网格表示，
 * 由界面领域（03）包装成 `BufferGeometry`、由交换领域（05）写出 GLB/STL。
 *
 * 单位与坐标系（01 D3/D14、02 R1/R2）：
 * - 顶点坐标 = **设计坐标系** `mm`，右手 Z-up，`+X 前 / +Y 右 / +Z 上`；
 * - 本文件**不做任何单位换算、不做任何 Y-up 轴交换**（AC-17 护栏，唯一换算点在 05）。
 */

import type { AabbMm, FramePose, Mat3, Vec2, Vec3 } from './math.js'
import {
  EPS_LENGTH_MM,
  addV3,
  aabbIsEmpty,
  emptyAabb,
  expandAabbByPoint,
  lengthV3,
  crossV3,
  mat3FromEulerDeg,
  mat3MulV3,
  normalizeV3,
  normalizeV3Or,
  subV3,
  transformPoint
} from './math.js'

/** 纯数据网格：`positions` 是 xyz 三元组的平铺数组，`indices` 是三角形索引。 */
export interface MeshData {
  positions: number[]
  indices: number[]
}

/** 一个独立几何体。`composite` 部件的每个 body 各自闭合。 */
export interface BodyMesh {
  /** 稳定的 body 名（如 `hub`、`blade_0`、`shell`），用于调试与 05 的体积分项。 */
  name: string
  mesh: MeshData
  /** 该 body 是否闭合流形（构造时已知，不靠事后推断）。 */
  closed: boolean
}

export interface MeshDiagnostics {
  boundaryEdgeCount: number
  nonManifoldEdgeCount: number
  inconsistentWindingCount: number
  degenerateTriangleCount: number
}

export const EMPTY_DIAGNOSTICS: MeshDiagnostics = {
  boundaryEdgeCount: 0,
  nonManifoldEdgeCount: 0,
  inconsistentWindingCount: 0,
  degenerateTriangleCount: 0
}

// ───────────────────────────── 构造器 ─────────────────────────────

export class MeshBuilder {
  private readonly pos: number[] = []
  private readonly idx: number[] = []

  get vertexCount(): number {
    return this.pos.length / 3
  }

  get triangleCount(): number {
    return this.idx.length / 3
  }

  addVertex(x: number, y: number, z: number): number {
    const index = this.pos.length / 3
    this.pos.push(x, y, z)
    return index
  }

  addVertexV(p: Vec3): number {
    return this.addVertex(p[0], p[1], p[2])
  }

  addTriangle(a: number, b: number, c: number): void {
    if (a === b || b === c || a === c) return
    this.idx.push(a, b, c)
  }

  /** 四边形 `a-b-c-d`（绕向一致）；退化时自动降为三角形。 */
  addQuad(a: number, b: number, c: number, d: number): void {
    this.addTriangle(a, b, c)
    this.addTriangle(a, c, d)
  }

/**
 * 以 `apex` 为扇心把**开**折线三角化：（apex, loop[i], loop[i+1]）i = 0..n-2。
 *
 * 注意这里**不**做首尾闭合：闭环扇（封盖）要用 `addClosedFan`。
 * 早期版本用 `(i + 1) % n` 闭合，等于在第一条边上多补一个**反向重复三角形**，
 * 造成每条边被使用 3 次 → 非流形边 > 0 → 所有回转体都被判成"不闭合"，体积也失真。
 */
addFan(apex: number, loop: readonly number[]): void {
    for (let i = 0; i + 1 < loop.length; i += 1) {
      const a = loop[i] as number
      const b = loop[i + 1] as number
      this.addTriangle(apex, a, b)
    }
  }

/** 以 `apex` 为扇心把**闭合**多边形三角化（含从末点回到首点的那一片）。 */
addClosedFan(apex: number, loop: readonly number[]): void {
    if (loop.length < 3) return
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i] as number
      const b = loop[(i + 1) % loop.length] as number
      this.addTriangle(apex, a, b)
    }
  }

  build(): MeshData {
    return { positions: this.pos.slice(), indices: this.idx.slice() }
  }
}

export function emptyMesh(): MeshData {
  return { positions: [], indices: [] }
}

// ───────────────────────────── 基础查询 ─────────────────────────────

export function meshVertexCount(mesh: MeshData): number {
  return mesh.positions.length / 3
}

export function meshTriangleCount(mesh: MeshData): number {
  return Math.floor(mesh.indices.length / 3)
}

export function meshVertexAt(mesh: MeshData, index: number): Vec3 {
  const base = index * 3
  return [mesh.positions[base] ?? 0, mesh.positions[base + 1] ?? 0, mesh.positions[base + 2] ?? 0]
}

export function meshTriangleAt(mesh: MeshData, tri: number): [Vec3, Vec3, Vec3] {
  const base = tri * 3
  const ia = mesh.indices[base] ?? 0
  const ib = mesh.indices[base + 1] ?? 0
  const ic = mesh.indices[base + 2] ?? 0
  return [meshVertexAt(mesh, ia), meshVertexAt(mesh, ib), meshVertexAt(mesh, ic)]
}

export function meshAabb(mesh: MeshData): AabbMm {
  let out = emptyAabb()
  for (let i = 0; i < meshVertexCount(mesh); i += 1) {
    out = expandAabbByPoint(out, meshVertexAt(mesh, i))
  }
  return out
}

/** 散度定理求有向体积（mm³）。闭合且外向时为正。 */
export function meshSignedVolume(mesh: MeshData): number {
  let total = 0
  for (let tri = 0; tri < meshTriangleCount(mesh); tri += 1) {
    const [a, b, c] = meshTriangleAt(mesh, tri)
    total += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
  }
  return total / 6
}

export function meshVolume(mesh: MeshData): number {
  return Math.abs(meshSignedVolume(mesh))
}

// ───────────────────────────── 变换 ─────────────────────────────

export function mergeMeshes(meshes: readonly MeshData[]): MeshData {
  const positions: number[] = []
  const indices: number[] = []
  for (const mesh of meshes) {
    const offset = positions.length / 3
    for (const value of mesh.positions) positions.push(value)
    for (const value of mesh.indices) indices.push(value + offset)
  }
  return { positions, indices }
}

export function transformMesh(mesh: MeshData, pose: FramePose): MeshData {
  const r = mat3FromEulerDeg(pose.rotationDeg)
  const positions: number[] = []
  for (let i = 0; i < meshVertexCount(mesh); i += 1) {
    const rotated = mat3MulV3(r, meshVertexAt(mesh, i))
    positions.push(rotated[0] + pose.position[0], rotated[1] + pose.position[1], rotated[2] + pose.position[2])
  }
  return { positions, indices: mesh.indices.slice() }
}

export function transformMeshByMatrix(mesh: MeshData, m: Mat3, translate: Vec3 = [0, 0, 0]): MeshData {
  const positions: number[] = []
  for (let i = 0; i < meshVertexCount(mesh); i += 1) {
    const rotated = mat3MulV3(m, meshVertexAt(mesh, i))
    positions.push(rotated[0] + translate[0], rotated[1] + translate[1], rotated[2] + translate[2])
  }
  return { positions, indices: mesh.indices.slice() }
}

export function translateMesh(mesh: MeshData, offset: Vec3): MeshData {
  const positions: number[] = []
  for (let i = 0; i < meshVertexCount(mesh); i += 1) {
    const p = meshVertexAt(mesh, i)
    positions.push(p[0] + offset[0], p[1] + offset[1], p[2] + offset[2])
  }
  return { positions, indices: mesh.indices.slice() }
}

export function scaleMesh(mesh: MeshData, scale: Vec3): MeshData {
  const positions: number[] = []
  for (let i = 0; i < meshVertexCount(mesh); i += 1) {
    const p = meshVertexAt(mesh, i)
    positions.push(p[0] * scale[0], p[1] * scale[1], p[2] * scale[2])
  }
  return { positions, indices: mesh.indices.slice() }
}

export function flipWinding(mesh: MeshData): MeshData {
  const indices: number[] = []
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] ?? 0
    const b = mesh.indices[i + 1] ?? 0
    const c = mesh.indices[i + 2] ?? 0
    indices.push(a, c, b)
  }
  return { positions: mesh.positions.slice(), indices }
}

/** 镜像 `X→−X` 并翻转绕向（保持外向法向）。用于 `spinDir='cw'` 与 `mirror` 关系。 */
export function mirrorMeshX(mesh: MeshData): MeshData {
  const positions: number[] = []
  for (let i = 0; i < meshVertexCount(mesh); i += 1) {
    const p = meshVertexAt(mesh, i)
    positions.push(-p[0], p[1], p[2])
  }
  return flipWinding({ positions, indices: mesh.indices.slice() })
}

/** 闭合网格统一为外向绕向（有向体积为负则整体翻转）。 */
export function orientOutward(mesh: MeshData): MeshData {
  return meshSignedVolume(mesh) < 0 ? flipWinding(mesh) : mesh
}

export function vertexNormals(mesh: MeshData): number[] {
  const count = meshVertexCount(mesh)
  const acc = new Array<number>(count * 3).fill(0)
  for (let tri = 0; tri < meshTriangleCount(mesh); tri += 1) {
    const base = tri * 3
    const ia = mesh.indices[base] ?? 0
    const ib = mesh.indices[base + 1] ?? 0
    const ic = mesh.indices[base + 2] ?? 0
    const a = meshVertexAt(mesh, ia)
    const b = meshVertexAt(mesh, ib)
    const c = meshVertexAt(mesh, ic)
    const normal = crossV3(subV3(b, a), subV3(c, a))
    for (const index of [ia, ib, ic]) {
      acc[index * 3] = (acc[index * 3] ?? 0) + normal[0]
      acc[index * 3 + 1] = (acc[index * 3 + 1] ?? 0) + normal[1]
      acc[index * 3 + 2] = (acc[index * 3 + 2] ?? 0) + normal[2]
    }
  }
  const out: number[] = []
  for (let i = 0; i < count; i += 1) {
    const n = normalizeV3([acc[i * 3] ?? 0, acc[i * 3 + 1] ?? 0, acc[i * 3 + 2] ?? 0])
    if (n) {
      out.push(n[0], n[1], n[2])
    } else {
      out.push(0, 0, 1)
    }
  }
  return out
}

// ───────────────────────────── 拓扑诊断 ─────────────────────────────

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`
}

export function meshDiagnostics(mesh: MeshData): MeshDiagnostics {
  const undirected = new Map<string, number>()
  const directed = new Map<string, number>()
  let degenerateTriangleCount = 0

  const triCount = meshTriangleCount(mesh)
  for (let tri = 0; tri < triCount; tri += 1) {
    const base = tri * 3
    const ia = mesh.indices[base] ?? 0
    const ib = mesh.indices[base + 1] ?? 0
    const ic = mesh.indices[base + 2] ?? 0
    const a = meshVertexAt(mesh, ia)
    const b = meshVertexAt(mesh, ib)
    const c = meshVertexAt(mesh, ic)
    const area2 = lengthV3(crossV3(subV3(b, a), subV3(c, a)))
    if (area2 <= EPS_LENGTH_MM) degenerateTriangleCount += 1

    const directedEdges: [number, number][] = [
      [ia, ib],
      [ib, ic],
      [ic, ia]
    ]
    for (const [from, to] of directedEdges) {
      const key = edgeKey(from, to)
      undirected.set(key, (undirected.get(key) ?? 0) + 1)
      const dirKey = `${from}>${to}`
      directed.set(dirKey, (directed.get(dirKey) ?? 0) + 1)
    }
  }

  let boundaryEdgeCount = 0
  let nonManifoldEdgeCount = 0
  for (const count of undirected.values()) {
    if (count === 1) boundaryEdgeCount += 1
    else if (count > 2) nonManifoldEdgeCount += 1
  }
  let inconsistentWindingCount = 0
  for (const count of directed.values()) {
    // 闭合流形里同一有向边只能出现一次；出现两次表示同一侧被绕了两次（翻面）。
    if (count > 1) inconsistentWindingCount += 1
  }

  return { boundaryEdgeCount, nonManifoldEdgeCount, inconsistentWindingCount, degenerateTriangleCount }
}

export function isClosedManifold(mesh: MeshData): boolean {
  if (meshTriangleCount(mesh) === 0) return false
  const d = meshDiagnostics(mesh)
  return d.boundaryEdgeCount === 0 && d.nonManifoldEdgeCount === 0 && d.inconsistentWindingCount === 0
}

export interface TopologyCounts {
  vertices: number
  edges: number
  triangles: number
}

/**
 * 顶点/边/三角形计数（欧拉示性数用）。
 * 只统计**被索引引用**的顶点，避免孤立点把 `V` 抬高导致亏格算错。
 */
export function meshEulerCharacteristic(mesh: MeshData): TopologyCounts {
  const usedVertices = new Set<number>()
  const edges = new Set<string>()
  const triCount = meshTriangleCount(mesh)
  for (let tri = 0; tri < triCount; tri += 1) {
    const base = tri * 3
    const ia = mesh.indices[base] ?? 0
    const ib = mesh.indices[base + 1] ?? 0
    const ic = mesh.indices[base + 2] ?? 0
    usedVertices.add(ia)
    usedVertices.add(ib)
    usedVertices.add(ic)
    edges.add(edgeKey(ia, ib))
    edges.add(edgeKey(ib, ic))
    edges.add(edgeKey(ic, ia))
  }
  return { vertices: usedVertices.size, edges: edges.size, triangles: triCount }
}

// ───────────────────────────── 原语：回转体 ─────────────────────────────

/**
 * 闭合轮廓绕 Z 轴回转。
 * `profile` 是 `(r, z)` 的**闭合**二维轮廓（首尾不重复）；`r ≈ 0` 的点自动收成单点（极点）。
 * 因此可以直接表达"带端面的圆柱"（轮廓：`(0,-h/2)→(R,-h/2)→(R,h/2)→(0,h/2)`）。
 */
export function latheClosed(profile: readonly Vec2[], segments: number): MeshData {
  const segs = Math.max(3, Math.round(segments))
  const builder = new MeshBuilder()
  const rings: number[][] = []
  for (const point of profile) {
    const radius = point[0]
    const z = point[1]
    if (Math.abs(radius) <= EPS_LENGTH_MM) {
      rings.push([builder.addVertex(0, 0, z)])
      continue
    }
    const ring: number[] = []
    for (let j = 0; j < segs; j += 1) {
      const angle = (2 * Math.PI * j) / segs
      ring.push(builder.addVertex(radius * Math.cos(angle), radius * Math.sin(angle), z))
    }
    rings.push(ring)
  }

  const pointsInRing = (ring: readonly number[], j: number): number =>
    ring.length === 1 ? (ring[0] as number) : (ring[j % ring.length] as number)

  for (let i = 0; i < rings.length; i += 1) {
    const current = rings[i] as number[]
    const next = rings[(i + 1) % rings.length] as number[]
    for (let j = 0; j < segs; j += 1) {
      const a = pointsInRing(current, j)
      const b = pointsInRing(current, j + 1)
      const c = pointsInRing(next, j + 1)
      const d = pointsInRing(next, j)
      const loop = dedupeIndices([a, b, c, d])
      if (loop.length < 3) continue
      builder.addFan(loop[0] as number, loop.slice(1))
    }
  }

  return orientOutward(builder.build())
}

function dedupeIndices(indices: readonly number[]): number[] {
  const out: number[] = []
  for (const index of indices) {
    if (out.length === 0 || out[out.length - 1] !== index) out.push(index)
  }
  if (out.length > 1 && out[0] === out[out.length - 1]) out.pop()
  return out
}

/** 圆柱（含两端面），沿 Z 轴，中心在原点。 */
export function cylinderMesh(radius: number, height: number, segments: number): MeshData {
  const r = Math.max(radius, EPS_LENGTH_MM)
  const h = Math.max(height, EPS_LENGTH_MM)
  return latheClosed(
    [
      [0, -h / 2],
      [r, -h / 2],
      [r, h / 2],
      [0, h / 2]
    ],
    segments
  )
}

/** 圆环（Torus），环平面为 XY，轴向 +Z，中心在原点。 */
export function torusMesh(ringRadius: number, tubeRadius: number, ringSegments: number, tubeSegments: number): MeshData {
  const ring = Math.max(ringRadius, EPS_LENGTH_MM)
  const tube = Math.max(tubeRadius, EPS_LENGTH_MM)
  const ringSegs = Math.max(3, Math.round(ringSegments))
  const tubeSegs = Math.max(3, Math.round(tubeSegments))
  const profile: Vec2[] = []
  for (let i = 0; i < tubeSegs; i += 1) {
    const angle = (2 * Math.PI * i) / tubeSegs
    profile.push([ring + tube * Math.cos(angle), tube * Math.sin(angle)])
  }
  return latheClosed(profile, ringSegs)
}

/**
 * 圆角块（包络块用）。做法：沿 X 扫掠恒定的圆角矩形截面 + 两端平面封盖。
 * 与 three.js `RoundedBoxGeometry`（圆化棱+角）不同：**只圆化 4 条长边**，
 * 端面仍为直角。这是概念阶段刻意接受的近似，写入 `notes` 而不是假装等价。
 */
export function roundedBoxMesh(size: Vec3, cornerRadius: number, segments: number): MeshData {
  const halfY = Math.max(size[1] / 2, EPS_LENGTH_MM)
  const halfZ = Math.max(size[2] / 2, EPS_LENGTH_MM)
  const halfX = Math.max(size[0] / 2, EPS_LENGTH_MM)
  const ratio = Math.min(cornerRadius / Math.min(halfY, halfZ), 0.98)
  const normalized = roundedRectLoopNormalized(ratio, Math.max(1, Math.round(segments / 6)))
  const loop = normalized.map((p) => [p[0] * halfY, p[1] * halfZ] as Vec2)
  const path: Vec3[] = [
    [-halfX, 0, 0],
    [halfX, 0, 0]
  ]
  const scales: Vec2[] = [
    [1, 1],
    [1, 1]
  ]
  return sweepProfile(path, scales, loop, { capStart: true, capEnd: true })
}

/** 归一化到 `u,v ∈ [-1,1]` 的圆角矩形轮廓（不依赖 profiles.ts，避免循环引用）。 */
function roundedRectLoopNormalized(ratio: number, cornerSegments: number): Vec2[] {
  // 上限 0.98 而不是 1：`r = 1` 会让四个圆心重合，四段圆弧退化成同一条圆，
  // 产生重复点与零面积三角形。留 2% 保持点列互异。
  const r = Math.max(0, Math.min(ratio, 0.98))
  if (r <= EPS_LENGTH_MM) {
    return [
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, -1]
    ]
  }
  const c = 1 - r
  const centers: Vec2[] = [
    [c, -c],
    [c, c],
    [-c, c],
    [-c, -c]
  ]
  const startAngles = [-Math.PI / 2, 0, Math.PI / 2, Math.PI]
  const loop: Vec2[] = []
  for (let corner = 0; corner < 4; corner += 1) {
    const center = centers[corner] as Vec2
    const a0 = startAngles[corner] ?? 0
    for (let i = 0; i <= cornerSegments; i += 1) {
      const angle = a0 + (Math.PI / 2) * (i / cornerSegments)
      loop.push([center[0] + r * Math.cos(angle), center[1] + r * Math.sin(angle)])
    }
  }
  return loop
}

// ───────────────────────────── 原语：放样与扫掠 ─────────────────────────────

export interface LoftOptions {
  capStart?: boolean
  capEnd?: boolean
}

/** 多边形环的 Newell 法向（相对环心），用于判定环相对拉伸方向的绕向。 */
function ringNewellNormal(ring: readonly Vec3[]): Vec3 {
  const center = ringCentroid(ring)
  let nx = 0
  let ny = 0
  let nz = 0
  for (let i = 0; i < ring.length; i += 1) {
    const a = subV3(ring[i] as Vec3, center)
    const b = subV3(ring[(i + 1) % ring.length] as Vec3, center)
    nx += a[1] * b[2] - a[2] * b[1]
    ny += a[2] * b[0] - a[0] * b[2]
    nz += a[0] * b[1] - a[1] * b[0]
  }
  return [nx, ny, nz]
}

/**
 * 把一串"点数相同的环"放样成闭合体（可选首尾平面封盖）。
 *
 * 绕向处理：先把**侧壁**绕向按"环相对拉伸方向是否逆时针"统一为外向，
 * 再让封盖绕向与之匹配（首盖朝 `-tangent`、末盖朝 `+tangent`）。
 * 这样无论调用方给的环是顺时针还是逆时针，结果都是**一致的闭合流形**，
 * `orientOutward` 只需要做一次整体符号修正。
 */
export function loftRings(rings: readonly (readonly Vec3[])[], options: LoftOptions = {}): MeshData {
  if (rings.length < 2) return emptyMesh()
  const count = (rings[0] as readonly Vec3[]).length
  if (count < 3) return emptyMesh()
  for (const ring of rings) {
    if (ring.length !== count) return emptyMesh()
  }

  const firstRing = rings[0] as readonly Vec3[]
  const lastRing = rings[rings.length - 1] as readonly Vec3[]
  const tangent = normalizeV3Or(subV3(ringCentroid(lastRing), ringCentroid(firstRing)), [0, 0, 1])

  /**
   * 统一所有环的绕向后再放样。
   *
   * 为什么必须有这一步：不同截面族的**自然绕向不同**——`circleLoop`/`rectLoop`/`roundedRectLoop`
   * 是逆时针，而 `airfoilLoop` 从后缘绕回前缘是顺时针。机身允许"圆 + 圆角矩形 + 翼型"混排，
   * 若只按第一个环定绕向，末环（翼型）的封盖就会翻面 → 绕向不一致 → 实体被判成不闭合。
   * 侧壁之间靠 `(current[j], current[j+1], next[j+1], next[j])` 的固定顺序天然一致，
   * 真正会错的是**封盖**，所以这里把每个环都翻到与首环同向。
   */
  const referenceSign = dot(ringNewellNormal(firstRing), tangent) >= 0
  const ordered = rings.map((ring) => {
    const sign = dot(ringNewellNormal(ring), tangent) >= 0
    return sign === referenceSign ? ring : [...ring].reverse()
  })
  const ccwAboutTangent = referenceSign

  const builder = new MeshBuilder()
  const indexRings: number[][] = []
  for (const ring of ordered) {
    const indices: number[] = []
    for (const point of ring) indices.push(builder.addVertexV(point))
    indexRings.push(indices)
  }

  for (let i = 0; i < indexRings.length - 1; i += 1) {
    const current = indexRings[i] as number[]
    const next = indexRings[i + 1] as number[]
    for (let j = 0; j < count; j += 1) {
      const j2 = (j + 1) % count
      const a = current[j] as number
      const b = current[j2] as number
      const c = next[j2] as number
      const d = next[j] as number
      if (ccwAboutTangent) {
        builder.addQuad(a, b, c, d)
      } else {
        builder.addQuad(b, a, d, c)
      }
    }
  }

  if (options.capStart !== false) {
    const first = indexRings[0] as number[]
    const loop = ccwAboutTangent ? [...first].reverse() : first
    // 封盖是**闭合**多边形：必须包含从末点回到首点的那一片，否则留下边界边。
    builder.addClosedFan(builder.addVertexV(ringCentroid(firstRing)), loop)
  }
  if (options.capEnd !== false) {
    const last = indexRings[indexRings.length - 1] as number[]
    const loop = ccwAboutTangent ? last : [...last].reverse()
    builder.addClosedFan(builder.addVertexV(ringCentroid(lastRing)), loop)
  }

  return orientOutward(builder.build())
}

function ringCentroid(ring: readonly Vec3[]): Vec3 {
  let x = 0
  let y = 0
  let z = 0
  for (const point of ring) {
    x += point[0]
    y += point[1]
    z += point[2]
  }
  const n = Math.max(ring.length, 1)
  return [x / n, y / n, z / n]
}

/** 路径上每站的局部坐标系（切向 + 截面 u/v 轴），用平行搬运避免扭转跳变。 */
export interface SweepFrame {
  origin: Vec3
  tangent: Vec3
  u: Vec3
  v: Vec3
}

export function framesAlongPath(path: readonly Vec3[]): SweepFrame[] {
  const frames: SweepFrame[] = []
  let previousU: Vec3 | null = null
  for (let i = 0; i < path.length; i += 1) {
    const origin = path[i] as Vec3
    const prev = i > 0 ? (path[i - 1] as Vec3) : origin
    const next = i < path.length - 1 ? (path[i + 1] as Vec3) : origin
    const tangent = normalizeV3Or(subV3(next, prev), [1, 0, 0])
    let u: Vec3
    if (!previousU) {
      const helper: Vec3 = Math.abs(tangent[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]
      u = normalizeV3Or(crossV3(helper, tangent), [0, 1, 0])
    } else {
      // 把上一站的 u 投影到新切平面并归一化（平行搬运）。
      const projected = subV3(previousU, mul(previousU, dot(previousU, tangent)))
      u = normalizeV3(projected) ?? previousU
    }
    const v = normalizeV3Or(crossV3(tangent, u), [0, 0, 1])
    previousU = u
    frames.push({ origin, tangent, u, v })
  }
  return frames
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function mul(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

/**
 * 沿路径扫掠恒定二维轮廓（可选每站 u/v 缩放 + 两端封盖）。
 * 机臂、桨叶、机身都能用它表达，避免三份几乎相同的放样代码。
 */
export function sweepProfile(
  path: readonly Vec3[],
  scales: readonly Vec2[],
  profile: readonly Vec2[],
  options: LoftOptions = {}
): MeshData {
  if (path.length < 2 || profile.length < 3) return emptyMesh()
  const frames = framesAlongPath(path)
  const rings: Vec3[][] = []
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i] as SweepFrame
    const scale = scales[i] ?? ([1, 1] as Vec2)
    const ring: Vec3[] = []
    for (const point of profile) {
      const uAmount = point[0] * scale[0]
      const vAmount = point[1] * scale[1]
      ring.push(
        addV3(frame.origin, addV3(mul(frame.u, uAmount), mul(frame.v, vAmount)))
      )
    }
    rings.push(ring)
  }
  return loftRings(rings, options)
}

/** 便捷：把 AABB 按 pose 变换成世界 AABB。 */
export function transformAabbByPose(aabb: AabbMm, pose: FramePose): AabbMm {
  let out = emptyAabb()
  for (const corner of aabbCornersOf(aabb)) {
    out = expandAabbByPoint(out, transformPoint(pose, corner))
  }
  return out
}

function aabbCornersOf(aabb: AabbMm): Vec3[] {
  const corners: Vec3[] = []
  for (let i = 0; i < 8; i += 1) {
    corners.push([
      (i & 1) === 0 ? aabb[0] : aabb[3],
      (i & 2) === 0 ? aabb[1] : aabb[4],
      (i & 4) === 0 ? aabb[2] : aabb[5]
    ])
  }
  return corners
}
