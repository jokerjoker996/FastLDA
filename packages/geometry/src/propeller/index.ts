/**
 * 螺旋桨 / 旋翼桨叶的参数化生成。
 *
 * 首版范围（02 §6.1 表 6-1、§6.3）：
 * - `bladeShape ∈ {flat, tapered, apc_like}` 三档**固定分布族**，不做沿半径任意编辑的弦长/扭转；
 * - 不宣称气动正确：桨距只用于**外形**，`pitch` 参数旁必须标注"仅外形"。
 *
 * 关键约定：
 * - 桨毂中心 = 局部原点（`originPolicy='hub_center'`），桨盘平面 = XY 平面，转轴 = `+Z`。
 * - 多个 body（1 桨毂 + N 桨叶），各叶根部自带封盖 → `composite=true, volumeQuality='sum-of-bodies'`，
 *   体积和是**上界**（叶根与桨毂重叠处重复计入），误差量级约等于桨毂体积的 2–5%。
 * - 旋向 `spinDir` 由**几何镜像**表达（`Z→−Z` 再翻绕向），这样 `cw`/`ccw` 是同一套参数的两种实例，
 *   不需要两套分布函数。绕 `spinAxis`（= `anchors.shaft.direction`，即 `+Z`）**正向看**定义旋向。
 */

import type { Vec2, Vec3 } from '../shared/math.js'
import { EPS_LENGTH_MM, clamp } from '../shared/math.js'
import type { AnchorSet } from '../shared/anchors.js'
import { anchor } from '../shared/anchors.js'
import type { BodyMesh, MeshData } from '../shared/mesh.js'
import { cylinderMesh, latheClosed, loftRings, mirrorMeshX, orientOutward } from '../shared/mesh.js'
import { airfoilLoop, dedupeLoop, loopIsCcw, resampleLoop } from '../shared/profiles.js'
import type { AirfoilGeometry } from '../airfoil/types.js'
import { revolveSegmentsForLod, segmentsForLod, type Lod } from '../shared/lod.js'
import { v3 } from '../shared/math.js'

export type BladeShape = 'flat' | 'tapered' | 'apc_like'
export type SpinDir = 'cw' | 'ccw'
export type RotorDisplay = 'disk' | 'blades'

export interface BladeStation {
  /** 半径，mm。 */
  radiusMm: number
  /** 该站弦长，mm。 */
  chordMm: number
  /** 该站桨距角（度），由 `atan(pitch / (2π r))` 求得。 */
  pitchAngleDeg: number
  /** 该站相对厚度 `t/c`。 */
  thicknessRatio: number
}

export interface BladeDistributionInput {
  diameterMm: number
  hubDiameterMm: number
  pitchMm: number
  bladeShape: BladeShape
  /** 径向站位数（默认 12，与 02 §6.1"12 站位"一致）。 */
  stationCount?: number
}

/** 桨距角：`tanθ = pitch / (2π r)`。几何桨距，仅外形。 */
export function pitchAngleDeg(pitchMm: number, radiusMm: number): number {
  const r = Math.max(radiusMm, EPS_LENGTH_MM)
  return (Math.atan(pitchMm / (2 * Math.PI * r)) * 180) / Math.PI
}

/** 弦长分布（归一化到桨半径 R）；`tHat` 是 0（叶根）→ 1（叶尖）的归一化展向位置。 */
export function chordRatioAt(shape: BladeShape, tHat: number): number {
  const t = clamp(tHat, 0, 1)
  switch (shape) {
    case 'flat':
      // 等弦：概念阶段最省参数，也最容易目视核对"弦长没变"。
      return 0.1
    case 'tapered':
      return 0.13 * (1 - 0.5 * t)
    case 'apc_like':
    default: {
      // 近似 APC 风格：中段最宽、叶尖收敛；纯外观族，不是气动优化结果。
      const bell = Math.sin(Math.PI * clamp(0.12 + t * 0.92, 0, 1))
      return 0.05 + 0.085 * Math.pow(bell, 0.75)
    }
  }
}

/** 相对厚度分布 `t/c`。 */
export function thicknessRatioAt(shape: BladeShape, tHat: number): number {
  const t = clamp(tHat, 0, 1)
  switch (shape) {
    case 'flat':
      return 0.08
    case 'tapered':
      return 0.1 - 0.05 * t
    case 'apc_like':
    default:
      return 0.11 - 0.075 * t
  }
}

/** 生成径向站位表（叶根从桨毂外缘开始，叶尖到 R）。 */
export function bladeStations(input: BladeDistributionInput): BladeStation[] {
  const radius = Math.max(input.diameterMm / 2, EPS_LENGTH_MM)
  const hubRadius = clamp(input.hubDiameterMm / 2, 0, radius * 0.9)
  const count = Math.max(3, Math.round(input.stationCount ?? 12))
  const inner = Math.max(hubRadius * 0.6, EPS_LENGTH_MM)
  const stations: BladeStation[] = []
  for (let i = 0; i < count; i += 1) {
    const s = i / (count - 1)
    // 叶尖加密：靠近叶尖弦长/厚度变化快，等分会导致轮廓发尖。
    const x = Math.pow(s, 0.85)
    const r = inner + (radius - inner) * x
    const tHat = (r - inner) / Math.max(radius - inner, EPS_LENGTH_MM)
    stations.push({
      radiusMm: r,
      chordMm: Math.max(radius * chordRatioAt(input.bladeShape, tHat), EPS_LENGTH_MM),
      pitchAngleDeg: pitchAngleDeg(input.pitchMm, r),
      thicknessRatio: thicknessRatioAt(input.bladeShape, tHat)
    })
  }
  return stations
}

export function customAirfoilLoop(geometry: AirfoilGeometry, points: number): Vec2[] {
  const source = [...geometry.upper, ...[...geometry.lower].reverse()].map(point => [2 * point[0] - 1, point[1]] as Vec2)
  let loop = dedupeLoop(source)
  if (loop.length < 3) throw new Error('E_AIRFOIL_SHAPE: 自定义翼型有效点不足')
  if (!loopIsCcw(loop)) loop = loop.reverse()
  return resampleLoop(loop, Math.max(8, Math.round(points)))
}

export interface BuildBladeInput extends BladeDistributionInput {
  lod: Lod
  spinDir: SpinDir
  /** 可选的真实翼型几何；省略时使用既有对称厚度族。 */
  airfoil?: AirfoilGeometry
  /** 叶根封盖（开）：关闭会得到片体，仅用于调试。 */
  capRoot?: boolean
}

/**
 * 单支桨叶：把每个站位的翼型截面绕径向轴拧到该站桨距角，再沿径向放样。
 * 局部系：径向 = `+X`，弦向 = `+Y`，厚度 = `+Z`。
 */
export function buildBladeMesh(input: BuildBladeInput): MeshData {
  const stations = bladeStations(input)
  const pointsPerSurface = Math.max(5, Math.round(segmentsForLod(input.lod, 14, 6) / 2))
  const rings: Vec3[][] = []

  for (const station of stations) {
    const sectionLoop: Vec2[] = input.airfoil
      ? customAirfoilLoop(input.airfoil, pointsPerSurface * 2)
      : airfoilLoop(station.thicknessRatio, pointsPerSurface)
    const angle = (station.pitchAngleDeg * Math.PI) / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const ring: Vec3[] = []
    for (const point of sectionLoop) {
      // 归一轮廓：u∈[-1,1] 横跨弦长，v 已按弦长归一化。
      const chordOffset = (point[0] * station.chordMm) / 2
      const thicknessOffset = point[1] * station.chordMm
      const y = chordOffset * cos - thicknessOffset * sin
      const z = chordOffset * sin + thicknessOffset * cos
      ring.push([station.radiusMm, y, z])
    }
    rings.push(ring)
  }

  const mesh = loftRings(rings, { capStart: input.capRoot !== false, capEnd: true })
  const oriented = orientOutward(mesh)
  return input.spinDir === 'cw' ? mirrorMeshX(oriented) : oriented
}

export interface BuildPropellerInput extends BladeDistributionInput {
  bladeCount: number
  hubHeightMm: number
  lod: Lod
  spinDir: SpinDir
  airfoil?: AirfoilGeometry
}

export interface PropellerAssembly {
  bodies: BodyMesh[]
  /** 桨盘半径，mm。 */
  tipPathRadiusMm: number
  anchors: AnchorSet
  notes: string[]
}

/** 双叶/多叶装配：1 个桨毂 body + N 个桨叶 body。 */
export function buildPropellerAssembly(input: BuildPropellerInput): PropellerAssembly {
  const bladeCount = Math.max(2, Math.min(6, Math.round(input.bladeCount)))
  const hubRadius = Math.max(input.hubDiameterMm / 2, EPS_LENGTH_MM)
  const hubMesh = cylinderMesh(hubRadius, Math.max(input.hubHeightMm, EPS_LENGTH_MM), revolveSegmentsForLod(input.lod, 32, 12))
  const bodies: BodyMesh[] = [{ name: 'hub', mesh: hubMesh, closed: true }]

  const bladeMesh = buildBladeMesh({
    ...input,
    capRoot: true
  })
  for (let i = 0; i < bladeCount; i += 1) {
    const angleDeg = (360 / bladeCount) * i
    bodies.push({
      name: `blade_${i}`,
      mesh: rotateAboutZ(bladeMesh, angleDeg),
      closed: true
    })
  }

  const tipPathRadiusMm = Math.max(input.diameterMm / 2, EPS_LENGTH_MM)
  const anchors: AnchorSet = {
    mount: anchor([0, 0, 0], [0, 0, -1], 'parent_mount'),
    shaft: anchor([0, 0, 0], [0, 0, 1], 'rotation_axis'),
    disk: anchor([0, 0, 0], [0, 0, 1], 'disc_plane_normal')
  }

  return {
    bodies,
    tipPathRadiusMm,
    anchors,
    notes: [
      '桨叶外形为参数化近似（flat/tapered/apc_like 三档固定分布族），不代表气动性能',
      '体积为各 body 之和（桨毂与叶根重叠处重复计入），是上界而非精确值'
    ]
  }
}

function rotateAboutZ(mesh: MeshData, angleDeg: number): MeshData {
  if (Math.abs(angleDeg) < 1e-12) return mesh
  const angle = (angleDeg * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const positions: number[] = []
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i] ?? 0
    const y = mesh.positions[i + 1] ?? 0
    const z = mesh.positions[i + 2] ?? 0
    positions.push(x * cos - y * sin, x * sin + y * cos, z)
  }
  return { positions, indices: mesh.indices.slice() }
}

/** 桨盘（快速布局模式）：一个"带轮毂的薄圆盘"闭合回转体，单 body。 */
export function buildDiscMesh(input: {
  diameterMm: number
  discThicknessMm: number
  hubDiameterMm: number
  hubHeightMm: number
  lod: Lod
}): MeshData {
  const radius = Math.max(input.diameterMm / 2, EPS_LENGTH_MM)
  const hubRadius = clamp(input.hubDiameterMm / 2, EPS_LENGTH_MM, radius * 0.9)
  const halfThickness = Math.max(input.discThicknessMm / 2, EPS_LENGTH_MM)
  const halfHub = Math.max(Math.max(input.hubHeightMm, input.discThicknessMm) / 2, halfThickness)

  // 闭合回转轮廓（r, z）：轴 → 轮毂外缘 → 盘面 → 桨盘外缘 → 回到轴。
  const profile: Vec2[] = [
    [0, -halfHub],
    [hubRadius, -halfHub],
    [hubRadius, -halfThickness],
    [radius, -halfThickness],
    [radius, halfThickness],
    [hubRadius, halfThickness],
    [hubRadius, halfHub],
    [0, halfHub]
  ]
  return latheClosed(profile, revolveSegmentsForLod(input.lod, 64, 20))
}

export const DEFAULT_ROTOR_ANCHOR_DIRECTION: Vec3 = v3(0, 0, 1)
