/**
 * 文档 → 可渲染场景模型（纯函数，无 WebGL / 无 three）。
 *
 * 为什么自己算几何：首版是**概念几何**，部件尺寸全部来自 `params`，把每种部件族的
 * "主尺寸参数"翻译成多边形与包围盒，就能保证"参数 → 几何"只有一条路径（01 决策 D15），
 * 参数面板与视口不可能各说一套。同一份 `SceneModel` 同时供绘制与拾取使用，
 * 因此"看到的"与"点中的"不可能错位。
 *
 * 每个部件族的尺寸来源（与 01 §5.4 的参数命名空间一致）：
 * - rot/prop：`diameter`、`bladeCount`
 * - duct：`innerDiameter`、`wallThickness`、`height`
 * - arm：`root`/`tip`（Vec3）或 `length`、`diameter`
 * - wing：`wingMode:'template'` → span/rootChord/tipChord/taper/sweepDeg/dihedralDeg/twistDeg；
 *         `wingMode:'sections'` → sections[].stationSpan/chord/leOffset/twistDeg
 * - body：`length`/`width`/`height`
 * - 其它：`diameter`/`length`/`width`/`height`，缺省给出可点选的小盒
 */

import { airfoilGeometryFromAsset, buildWingSurface, generatePart } from '@fastlda/geometry'
import type { ComponentId, ComponentLike, DocumentLike, ParamValue, Vec3 } from '../ports'
import {
  add,
  aabbCenter,
  aabbIsEmpty,
  aabbRadius,
  composeTransform,
  cross,
  distance,
  expandAabb,
  length,
  matFromAxisAngle,
  matMul,
  matMulVec,
  normalize,
  scale,
  sub,
  transformFromFrame,
  transformPoint,
  v3,
  type Aabb,
  type Mat3,
  type Transform,
  emptyAabb,
} from '../math/vec'

export type PartKind = 'assembly' | 'body' | 'arm' | 'wing' | 'rotor' | 'duct' | 'mount' | 'generic'

export interface SceneFace {
  /** 世界坐标多边形（凸，≥3 点），首尾不重复。 */
  points: Vec3[]
  normal: Vec3
  role: 'shell' | 'disk' | 'blade' | 'cap' | 'line'
}

export interface SceneObb {
  center: Vec3
  half: Vec3
  r: Mat3
}

export interface ScenePart {
  id: ComponentId
  name: string
  type: string
  role?: string
  kind: PartKind
  /** 世界变换（父级链已合成）；拖动/参数提交仍走文档，不读这里。 */
  transform: Transform
  center: Vec3
  obb: SceneObb
  radius: number
  faces: SceneFace[]
  /** 选中描边用的轮廓折线（世界坐标，首尾可重复）。 */
  outline: Vec3[]
  visible: boolean
  /** 该部件的"转轴"方向（旋翼桨盘法线 / 机臂方向 / 机身纵轴），供共轴与倾转显示。 */
  axis: Vec3
}

export interface SceneModel {
  parts: ScenePart[]
  bounds: Aabb
  byId: Record<ComponentId, ScenePart>
}

export interface SceneBuildOptions {
  hiddenIds?: readonly string[]
  isolatedIds?: readonly string[]
  lod?: 'preview' | 'final'
}

// ───────────────────────────── 参数读取 ─────────────────────────────

function num(value: ParamValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return null
}

function pickNum(params: Record<string, ParamValue>, keys: readonly string[], fallback: number, min = 0.01): number {
  for (const key of keys) {
    const n = num(params[key])
    if (n !== null) return Math.max(min, Math.abs(n))
  }
  return fallback
}

function pickVec(params: Record<string, ParamValue>, keys: readonly string[]): Vec3 | null {
  for (const key of keys) {
    const value = params[key]
    if (Array.isArray(value) && value.length >= 3 && value.every((e) => typeof e === 'number')) {
      const arr = value as number[]
      return [arr[0] as number, arr[1] as number, arr[2] as number]
    }
  }
  return null
}

// ───────────────────────────── 基础图元 ─────────────────────────────

function face(points: Vec3[], role: SceneFace['role'] = 'shell'): SceneFace {
  const a = points[0]
  const b = points[1]
  const c = points[2]
  const normal = a && b && c ? normalize(cross(sub(b, a), sub(c, a))) : v3(0, 0, 1)
  return { points, normal, role }
}

/** 轴对齐盒 6 面：`tf` 把本地 [±half] 映射到世界。 */
function boxFaces(tf: Transform, half: Vec3): SceneFace[] {
  const [hx, hy, hz] = half
  const p = (sx: number, sy: number, sz: number): Vec3 => transformPoint(tf, [sx * hx, sy * hy, sz * hz])
  return [
    face([p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1)]),
    face([p(-1, 1, -1), p(1, 1, -1), p(1, -1, -1), p(-1, -1, -1)]),
    face([p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1)]),
    face([p(1, 1, -1), p(1, 1, 1), p(1, -1, 1), p(1, -1, -1)]),
    face([p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1)]),
    face([p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1), p(-1, -1, -1)]),
  ]
}

/** 圆盘（本地 z = `z` 平面）。桨盘、涵道口、端面共用。 */
function diskFace(tf: Transform, radius: number, z = 0, segments = 28, role: SceneFace['role'] = 'disk'): SceneFace {
  const pts: Vec3[] = []
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2
    pts.push(transformPoint(tf, [Math.cos(a) * radius, Math.sin(a) * radius, z]))
  }
  return face(pts, role)
}

function circleLine(tf: Transform, radius: number, z = 0, segments = 28): Vec3[] {
  const pts: Vec3[] = []
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * Math.PI * 2
    pts.push(transformPoint(tf, [Math.cos(a) * radius, Math.sin(a) * radius, z]))
  }
  return pts
}

/** 把本地 +X 对齐到 `dir` 的正交基（机臂用）。 */
function basisAlongX(dir: Vec3): Mat3 {
  const x = normalize(dir)
  if (length(x) < 1e-6) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  const helper: Vec3 = Math.abs(x[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]
  const y = normalize(cross(helper, x))
  const z = cross(x, y)
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]] as unknown as Mat3
}

interface Shape {
  faces: SceneFace[]
  outline: Vec3[]
  axis: Vec3
  kind: PartKind
  obb: SceneObb
}

function shapeObb(tf: Transform, centerLocal: Vec3, half: Vec3, r?: Mat3): SceneObb {
  return {
    center: transformPoint(tf, centerLocal),
    half: [Math.max(half[0], 0.5), Math.max(half[1], 0.5), Math.max(half[2], 0.5)],
    r: r ?? tf.r,
  }
}

// ───────────────────────────── 各部件族 ─────────────────────────────

function rotorShape(tf: Transform, params: Record<string, ParamValue>): Shape {
  const diameter = pickNum(params, ['diameter', 'diameterMm', 'rotorDiameter'], 254)
  const radius = diameter / 2
  const blades = Math.max(2, Math.min(6, Math.round(pickNum(params, ['bladeCount', 'blades'], 2, 1))))
  const thickness = Math.max(6, radius * 0.06)
  const faces: SceneFace[] = [
    diskFace(tf, radius, thickness, 32, 'disk'),
    diskFace(tf, radius, -thickness, 32, 'disk'),
  ]
  for (let i = 0; i < 32; i += 1) {
    const a = (i / 32) * Math.PI * 2
    const b = ((i + 1) / 32) * Math.PI * 2
    const point = (angle: number, z: number): Vec3 => transformPoint(tf, [Math.cos(angle) * radius, Math.sin(angle) * radius, z])
    faces.push(face([point(a, -thickness), point(b, -thickness), point(b, thickness), point(a, thickness)]))
  }
  for (let i = 0; i < blades; i += 1) {
    const a = (i / blades) * Math.PI * 2
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    const hub = transformPoint(tf, [0, 0, 0])
    const tip = transformPoint(tf, [ca * radius, sa * radius, 0])
    const side = transformPoint(tf, [-sa * radius * 0.14, ca * radius * 0.14, 0])
    faces.push(face([hub, tip, add(tip, side)], 'blade'))
  }
  return {
    faces,
    outline: circleLine(tf, radius),
    axis: normalize(matMulVec(tf.r, [0, 0, 1])),
    kind: 'rotor',
    obb: shapeObb(tf, [0, 0, 0], [radius, radius, thickness]),
  }
}

function ductShape(tf: Transform, params: Record<string, ParamValue>): Shape {
  const inner = pickNum(params, ['innerDiameter', 'diameter'], 300)
  const wall = pickNum(params, ['wallThickness', 'wall'], 12, 0.5)
  const height = pickNum(params, ['height', 'ductHeight'], 120)
  const outer = inner / 2 + wall
  const hz = height / 2
  const faces: SceneFace[] = [
    diskFace(tf, outer, hz, 28, 'cap'),
    diskFace(tf, inner / 2, hz, 24, 'cap'),
    diskFace(tf, outer, -hz, 28, 'shell'),
  ]
  const segments = 20
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2
    const a1 = ((i + 1) / segments) * Math.PI * 2
    const ring = (a: number, z: number, r: number): Vec3 =>
      transformPoint(tf, [Math.cos(a) * r, Math.sin(a) * r, z])
    faces.push(face([ring(a0, hz, outer), ring(a1, hz, outer), ring(a1, -hz, outer), ring(a0, -hz, outer)]))
    faces.push(face([ring(a0, -hz, inner / 2), ring(a1, -hz, inner / 2), ring(a1, hz, inner / 2), ring(a0, hz, inner / 2)]))
  }
  return {
    faces,
    outline: circleLine(tf, outer, hz),
    axis: normalize(matMulVec(tf.r, [0, 0, 1])),
    kind: 'duct',
    obb: shapeObb(tf, [0, 0, 0], [outer, outer, hz]),
  }
}

function armShape(tf: Transform, params: Record<string, ParamValue>): Shape {
  const root = pickVec(params, ['root']) ?? [0, 0, 0]
  const fallbackLen = pickNum(params, ['length'], 300)
  const tip: Vec3 = pickVec(params, ['tip']) ?? [fallbackLen, 0, 0]
  const dia = pickNum(params, ['diameter', 'armDiameter'], 25)
  const dir = sub(tip, root)
  const len = Math.max(length(dir), 1)
  const mid: Vec3 = scale(add(root, tip), 0.5)
  const armTf: Transform = { r: matMul(tf.r, basisAlongX(dir)), t: transformPoint(tf, mid), s: tf.s }
  const half: Vec3 = [len / 2, dia / 2, dia / 2]
  return {
    faces: boxFaces(armTf, half),
    outline: [transformPoint(tf, root), transformPoint(tf, tip)],
    axis: normalize(matMulVec(tf.r, dir)),
    kind: 'arm',
    obb: { center: armTf.t, half: [Math.max(half[0], 0.5), Math.max(half[1], 0.5), Math.max(half[2], 0.5)], r: armTf.r },
  }
}

interface WingStation {
  /** 展向站位（mm，沿 +Y；垂尾沿 +Z） */
  span: number
  chord: number
  /** 前缘本地坐标（相对翼根基准点） */
  le: Vec3
  twistDeg: number
}

function wingStations(params: Record<string, ParamValue>, vertical: boolean): WingStation[] {
  const mode = typeof params['wingMode'] === 'string' ? (params['wingMode'] as string) : 'template'
  const sections = params['sections']
  if (mode === 'sections' && Array.isArray(sections) && sections.length >= 2) {
    const out: WingStation[] = []
    for (const raw of sections) {
      // `ParamValue` 里数组元素类型是 `number`，但 `sections` 实际是对象数组：
      // 先经 `unknown` 收窄，避免把 `number` 直接断言成对象（TS2352）。
      const sec = raw as unknown as Record<string, unknown>
      const span = typeof sec['stationSpan'] === 'number' ? (sec['stationSpan'] as number) : 0
      const chord = typeof sec['chord'] === 'number' ? (sec['chord'] as number) : 200
      const leRaw = sec['leOffset']
      let le: Vec3 = [0, 0, 0]
      if (Array.isArray(leRaw) && leRaw.length >= 3) {
        const arr = leRaw as unknown[]
        const x = Number(arr[0]) || 0
        const y = Number(arr[1]) || 0
        const z = Number(arr[2]) || 0
        le = vertical ? [x, z, y] : [x, y, z]
      }
      const twist = typeof sec['twistDeg'] === 'number' ? (sec['twistDeg'] as number) : 0
      out.push({ span, chord, le, twistDeg: twist })
    }
    return out
  }
  const span = pickNum(params, ['span', 'spanMm'], 2000)
  const rootChord = pickNum(params, ['rootChord', 'chord'], 300)
  const tipChordRaw = num(params['tipChord'])
  const taper = num(params['taper'])
  const tipChord = Math.max(tipChordRaw ?? (taper !== null ? rootChord * Math.abs(taper) : rootChord * 0.6), 1)
  const sweep = num(params['sweepDeg']) ?? 0
  const dihedral = num(params['dihedralDeg']) ?? 0
  const twist = num(params['twistDeg']) ?? 0
  const count = 4
  const out: WingStation[] = []
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1)
    const s = span * t
    const chord = rootChord + (tipChord - rootChord) * t
    // 后掠向后（−X）；上反/上反角让梢部抬高（+Z）；垂尾把展向放到 +Z。
    const leX = -Math.tan((sweep * Math.PI) / 180) * s - chord * 0.25
    const rise = Math.tan((dihedral * Math.PI) / 180) * s
    const le: Vec3 = vertical ? [leX, 0, s] : [leX, s, rise]
    out.push({ span: s, chord, le, twistDeg: twist * t })
  }
  return out
}

function wingShape(tf: Transform, params: Record<string, ParamValue>, role: string | undefined): Shape {
  const vertical = role === 'v_tail'
  const stations = wingStations(params, vertical)
  const thicknessRatio = 0.12
  const upper: Vec3[] = []
  const lower: Vec3[] = []
  const leLine: Vec3[] = []
  for (const st of stations) {
    const twistRad = (st.twistDeg * Math.PI) / 180
    const thick = Math.max(st.chord * thicknessRatio, 2)
    // 弦向：LE → TE 指向 −X；twist > 0 表示前缘上抬（TE 下沉）。
    const chordDir: Vec3 = [-Math.cos(twistRad), 0, -Math.sin(twistRad)]
    const te = add(st.le, scale(chordDir, st.chord))
    const upDir: Vec3 = vertical ? [0, 1, 0] : [0, 0, 1]
    const halfT = scale(upDir, thick / 2)
    leLine.push(transformPoint(tf, st.le))
    upper.push(transformPoint(tf, add(st.le, halfT)), transformPoint(tf, add(te, halfT)))
    lower.push(transformPoint(tf, sub(st.le, halfT)), transformPoint(tf, sub(te, halfT)))
  }
  const faces: SceneFace[] = []
  for (let i = 0; i + 1 < stations.length; i += 1) {
    const u0 = upper[i * 2]
    const u1 = upper[i * 2 + 1]
    const u2 = upper[(i + 1) * 2 + 1]
    const u3 = upper[(i + 1) * 2]
    if (u0 && u1 && u2 && u3) faces.push(face([u0, u1, u2, u3], 'cap'))
    const l0 = lower[i * 2]
    const l1 = lower[i * 2 + 1]
    const l2 = lower[(i + 1) * 2 + 1]
    const l3 = lower[(i + 1) * 2]
    if (l0 && l1 && l2 && l3) faces.push(face([l3, l2, l1, l0], 'cap'))
    if (u0 && l0 && l3 && u3) faces.push(face([u3, u0, l0, l3]))
    if (u1 && l1 && l2 && u2) faces.push(face([u2, u1, l1, l2]))
  }
  const firstChord = stations[0]?.chord ?? 200
  const lastSpan = stations[stations.length - 1]?.span ?? 1000
  const thick = Math.max(firstChord * thicknessRatio, 2)
  const half: Vec3 = vertical
    ? [firstChord / 2, thick / 2, Math.max(lastSpan / 2, 1)]
    : [firstChord / 2, Math.max(lastSpan / 2, 1), thick / 2]
  return {
    faces,
    outline: leLine.length > 1 ? leLine : [],
    axis: normalize(matMulVec(tf.r, vertical ? [0, 0, 1] : [0, 1, 0])),
    kind: 'wing',
    obb: shapeObb(tf, vertical ? [0, 0, lastSpan / 2] : [0, lastSpan / 2, 0], half),
  }
}

function bodyShape(tf: Transform, params: Record<string, ParamValue>): Shape {
  const len = pickNum(params, ['length'], 600)
  const width = pickNum(params, ['width'], len * 0.18)
  const height = pickNum(params, ['height'], len * 0.16)
  const half: Vec3 = [len / 2, width / 2, height / 2]
  return {
    faces: boxFaces(tf, half),
    outline: [],
    axis: normalize(matMulVec(tf.r, [1, 0, 0])),
    kind: 'body',
    obb: shapeObb(tf, [0, 0, 0], half),
  }
}

function genericShape(tf: Transform, params: Record<string, ParamValue>, type: string): Shape {
  const dia = num(params['diameter']) ?? num(params['innerDiameter'])
  const len = pickNum(params, ['length'], dia ?? 45)
  const width = pickNum(params, ['width'], dia ?? len * 0.9)
  const height = pickNum(params, ['height'], dia ?? len * 0.8)
  const half: Vec3 = [len / 2, width / 2, height / 2]
  return {
    faces: boxFaces(tf, half),
    outline: [],
    axis: normalize(matMulVec(tf.r, [0, 0, 1])),
    kind: type === 'asm' ? 'assembly' : 'generic',
    obb: shapeObb(tf, [0, 0, 0], half),
  }
}

// ───────────────────────────── 文档 → 场景 ─────────────────────────────

/** 每个部件的世界变换（父级链合成；环或断链时退化到自身 frame，绝不递归无穷）。 */
export function worldTransforms(doc: DocumentLike): Record<ComponentId, Transform> {
  const out: Record<ComponentId, Transform> = {}
  const inProgress = new Set<string>()
  const resolve = (id: ComponentId): Transform => {
    const cached = out[id]
    if (cached) return cached
    const comp = doc.components[id]
    if (!comp) return transformFromFrame({ position: [0, 0, 0], rotationDeg: [0, 0, 0] })
    const local = transformFromFrame(comp.frame)
    const parentId = comp.parentId
    const parent = parentId ? doc.components[parentId] : undefined
    if (!parentId || !parent || inProgress.has(id)) {
      out[id] = local
      return local
    }
    inProgress.add(id)
    const parentTf = resolve(parentId)
    inProgress.delete(id)
    const world = composeTransform(parentTf, local)
    out[id] = world
    return world
  }
  for (const id of Object.keys(doc.components)) resolve(id)
  return out
}

function generatedTemplateFor(comp: ComponentLike): string | null {
  if (comp.assetId) return null
  if (comp.type === 'body') return 'fastlda.body'
  if (comp.type === 'arm') return 'fastlda.arm'
  if (comp.type === 'rot' || comp.type === 'prop') return 'fastlda.rot.prop'
  if (comp.type === 'duct') return 'fastlda.duct'
  return null
}

function generatedShape(comp: ComponentLike, tf: Transform, lod: 'preview' | 'final', document: DocumentLike): Shape | null {
  const templateId = generatedTemplateFor(comp)
  const hasMesh = comp.mesh !== undefined
  const isWing = comp.type === 'wing' && !comp.assetId && !hasMesh
  if (!templateId && !isWing && !hasMesh) return null
  try {
    let positions: number[]
    let indices: number[]
    let box: [number, number, number, number, number, number]
    let tipPathRadius: number | null = null
    if (hasMesh) {
      positions = [...comp.mesh!.positions]
      indices = [...comp.mesh!.indices]
      box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
      for (let index = 0; index < positions.length; index += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          const value = positions[index + axis]!
          box[axis] = Math.min(box[axis], value)
          box[axis + 3] = Math.max(box[axis + 3], value)
        }
      }
    } else if (isWing) {
      const airfoils = Object.fromEntries(Object.values(document.airfoils ?? {}).map(asset => [asset.id, airfoilGeometryFromAsset(asset as never)]))
      const surface = buildWingSurface({
        params: comp.params as never,
        airfoils,
        style: {
          spanwiseSubdivisions: num(comp.params['spanwiseSubdivisions']) ?? 4,
          smoothInterpolation: comp.params['interpolation'] !== 'linear',
          chordwisePoints: lod === 'preview' ? 17 : 41,
        },
      })
      positions = surface.positions
      indices = surface.indices
      box = [...surface.bbox.min, ...surface.bbox.max]
    } else {
      const airfoils = Object.fromEntries(Object.values(document.airfoils ?? {}).map(asset => [asset.id, airfoilGeometryFromAsset(asset as never)]))
      const generated = generatePart({ templateId: templateId as string, params: comp.params ?? {}, lod, airfoils })
      positions = generated.mesh.positions
      indices = generated.mesh.indices
      box = generated.bboxAabbMm
      tipPathRadius = generated.tipPathRadius
    }
    const kind: PartKind = hasMesh ? 'generic' : isWing ? 'wing' : comp.type === 'body' ? 'body' : comp.type === 'arm' ? 'arm' : comp.type === 'duct' ? 'duct' : 'rotor'
    const geometryMirror = kind !== 'rotor' ? comp.mirrorPlane : undefined
    const reflectLocal = (point: Vec3): Vec3 => {
      if (geometryMirror === 'xy') return [point[0], point[1], -point[2]]
      if (geometryMirror === 'xz') return [point[0], -point[1], point[2]]
      if (geometryMirror === 'yz') return [-point[0], point[1], point[2]]
      return point
    }
    if (geometryMirror) {
      const axis = geometryMirror === 'yz' ? 0 : geometryMirror === 'xz' ? 1 : 2
      const min = box[axis]
      const max = box[axis + 3]
      box[axis] = -max
      box[axis + 3] = -min
    }
    const rawScale = comp.frame.scale
    const nonUniform = rawScale !== undefined && (Math.abs(rawScale[0] - rawScale[1]) > 1e-6 || Math.abs(rawScale[1] - rawScale[2]) > 1e-6)
    const meshScale: Vec3 = nonUniform && rawScale ? rawScale : [1, 1, 1]
    const faces: SceneFace[] = []
    const corners = geometryMirror ? [0, 2, 1] : [0, 1, 2]
    for (let index = 0; index + 2 < indices.length; index += 3) {
      const points: Vec3[] = []
      for (const corner of corners) {
        const vertex = indices[index + corner] ?? 0
        const local = reflectLocal([
          (positions[vertex * 3] ?? 0) * meshScale[0],
          (positions[vertex * 3 + 1] ?? 0) * meshScale[1],
          (positions[vertex * 3 + 2] ?? 0) * meshScale[2],
        ])
        points.push(transformPoint(tf, local))
      }
      faces.push(face(points, kind === 'rotor' ? 'blade' : 'shell'))
    }
    const centerLocal: Vec3 = [(box[0] + box[3]) / 2 * meshScale[0], (box[1] + box[4]) / 2 * meshScale[1], (box[2] + box[5]) / 2 * meshScale[2]]
    const half: Vec3 = [(box[3] - box[0]) / 2 * meshScale[0], (box[4] - box[1]) / 2 * meshScale[1], (box[5] - box[2]) / 2 * meshScale[2]]
    const params = comp.params ?? {}
    const armTipRaw = pickVec(params, ['tip'])
    const armTip = armTipRaw ? reflectLocal(armTipRaw) : armTipRaw
    const armRoot = reflectLocal(pickVec(params, ['root']) ?? [0, 0, 0])
    const baseAxis: Vec3 = kind === 'body' ? [1, 0, 0] : kind === 'wing' ? [0, 1, 0] : [0, 0, 1]
    const axis = kind === 'arm' && armTip
      ? normalize(matMulVec(tf.r, sub(armTip, armRoot)))
      : normalize(matMulVec(tf.r, reflectLocal(baseAxis)))
    const radius = tipPathRadius ?? Math.max(half[0], half[1])
    const outline = kind === 'rotor' || kind === 'duct'
      ? circleLine(tf, radius, 0)
      : kind === 'arm' && armTip
        ? [transformPoint(tf, armRoot), transformPoint(tf, armTip)]
        : []
    return { faces, outline, axis, kind, obb: shapeObb(tf, centerLocal, half) }
  } catch {
    return null
  }
}

function shapeFor(comp: ComponentLike, tf: Transform, lod: 'preview' | 'final', document: DocumentLike): Shape {
  const params = comp.params ?? {}
  const generated = generatedShape(comp, tf, lod, document)
  if (generated) return generated
  switch (comp.type) {
    case 'wing':
      return wingShape(tf, params, comp.role)
    default:
      return genericShape(tf, params, comp.type)
  }
}

export function buildScene(doc: DocumentLike, opts: SceneBuildOptions = {}): SceneModel {
  const hidden = new Set(opts.hiddenIds ?? [])
  const isolated = opts.isolatedIds && opts.isolatedIds.length > 0 ? new Set(opts.isolatedIds) : null
  const transforms = worldTransforms(doc)
  const parts: ScenePart[] = []
  const byId: Record<ComponentId, ScenePart> = {}
  let bounds: Aabb = emptyAabb()

  for (const comp of Object.values(doc.components)) {
    const tf = transforms[comp.id] ?? transformFromFrame(comp.frame)
    const shape = shapeFor(comp, tf, opts.lod ?? 'final', doc)
    const visible = !hidden.has(comp.id) && (isolated === null || isolated.has(comp.id))
    const part: ScenePart = {
      id: comp.id,
      name: comp.name,
      type: comp.type,
      role: comp.role,
      kind: shape.kind,
      transform: tf,
      center: shape.obb.center,
      obb: shape.obb,
      radius: Math.max(length(shape.obb.half), 1),
      faces: shape.faces,
      outline: shape.outline,
      visible,
      axis: shape.axis,
    }
    parts.push(part)
    byId[comp.id] = part
    if (visible) {
      for (const f of shape.faces) {
        for (const p of f.points) bounds = expandAabb(bounds, p)
      }
    }
  }
  if (aabbIsEmpty(bounds)) bounds = { min: [-1000, -1000, 0], max: [1000, 1000, 500] }
  return { parts, bounds, byId }
}

/** 选择集的世界包围盒（`F` 适应视图与 gizmo 定位共用）。 */
export function selectionBounds(scene: SceneModel, ids: readonly ComponentId[]): Aabb {
  let box = emptyAabb()
  for (const id of ids) {
    const part = scene.byId[id]
    if (!part || !part.visible) continue
    for (const f of part.faces) {
      for (const p of f.points) box = expandAabb(box, p)
    }
  }
  return box
}

export function selectionCenter(scene: SceneModel, ids: readonly ComponentId[]): Vec3 | null {
  const box = selectionBounds(scene, ids)
  return aabbIsEmpty(box) ? null : aabbCenter(box)
}

export function selectionRadius(scene: SceneModel, ids: readonly ComponentId[]): number {
  const box = selectionBounds(scene, ids)
  return aabbIsEmpty(box) ? 0 : aabbRadius(box)
}

/** 倾转组的显示姿态（会话状态里的"当前显示到哪个 state"，不改设计角）。 */
export function tiltMatrix(axis: Vec3, deg: number): Mat3 {
  return matFromAxisAngle(axis, deg)
}

/** 场景里离给定世界点最近的部件（用于拖动结束后的落点提示等）。 */
export function nearestPart(scene: SceneModel, p: Vec3, maxDistance = 120): ScenePart | null {
  let best: ScenePart | null = null
  let bestD = maxDistance
  for (const part of scene.parts) {
    if (!part.visible) continue
    const d = distance(part.center, p)
    if (d < bestD) {
      bestD = d
      best = part
    }
  }
  return best
}
