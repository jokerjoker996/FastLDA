/** 两部件并集圆角：语义参数 → OCCT B-Rep → 候选命令与实测证据。 */
import {
  axisAngleToMat3,
  lengthVec3,
  matrixToEulerDeg,
  normalizeVec3,
  subVec3,
  worldTransformOf,
  type Mat3,
} from '@fastlda/core'
import { canonicalJson, sha256Digest, type FastLDADocument } from '@fastlda/io'
import { meshDiagnostics } from '@fastlda/geometry'
import type { FairingGeometryPort, FuseFilletInput } from '@fastlda/ui'
import { loadCad, loadOcctKernel } from './cad-loader'
import { buildAnalyticWing, occtShapeOf } from './analytic-wing'

export const FUSE_FILLET_TEMPLATE_ID = 'fastlda.operation.fuse_fillet'
export const FUSE_FILLET_GENERATOR_VERSION = '1'

export type { FuseFilletInput } from '@fastlda/ui'

type Kernel = Awaited<ReturnType<typeof loadOcctKernel>>
type Shape = ReturnType<Kernel['makeEllipsoid']>
type Component = FastLDADocument['components'][string]

function fail(code: string, message: string): never {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  throw error
}

function numberParam(component: Component, key: string, fallback: number): number {
  const value = component.params[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function vecParam(component: Component, key: string, fallback: [number, number, number]): [number, number, number] {
  const value = component.params[key]
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item))
    ? [...value] as [number, number, number]
    : fallback
}

function matrixOf(kernel: Kernel, shape: Shape, rotation: Mat3, position: readonly number[]): Shape {
  return kernel.transform(shape, [
    rotation[0], rotation[1], rotation[2], position[0] ?? 0,
    rotation[3], rotation[4], rotation[5], position[1] ?? 0,
    rotation[6], rotation[7], rotation[8], position[2] ?? 0,
  ])
}

function alignCylinder(direction: readonly number[]): Mat3 {
  const z = normalizeVec3(direction as [number, number, number])
  if (!z) fail('E_FAIRING_DEGENERATE', '机臂 root/tip 不能重合，无法确定轴向')
  const dot = Math.max(-1, Math.min(1, z[2]))
  if (dot > 1 - 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  if (dot < -1 + 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1]
  const axis = normalizeVec3([-z[1], z[0], 0])
  if (!axis) fail('E_FAIRING_DEGENERATE', '无法计算机臂旋转轴')
  const angle = Math.acos(dot) * 180 / Math.PI
  return axisAngleToMat3(axis, angle)
}

/** 配方的源指纹不包含三角网格，可在不初始化 CAD 的情况下检测过期。 */
export function sourceSnapshotOf(document: FastLDADocument, component: Component): Record<string, unknown> {
  const world = worldTransformOf(document, component.id)
  if (!world) fail('E_UNKNOWN_COMPONENT', `部件 ${component.id} 的世界变换无法计算`)
  return {
    id: component.id, type: component.type, name: component.name,
    templateId: component.geometry?.templateId ?? null, generatorVersion: component.geometry?.generatorVersion ?? null,
    params: canonicalJson(component.params), frame: canonicalJson(component.frame),
    world: { position: [...world.position], rotation: [...world.rotation], scale: world.scale },
  }
}

export async function worldShape(document: FastLDADocument, component: Component, kernel: Kernel): Promise<{ shape: Shape; snapshot: Record<string, unknown> }> {
  const world = worldTransformOf(document, component.id)
  if (!world) fail('E_UNKNOWN_COMPONENT', `部件 ${component.id} 的世界变换无法计算`)
  if (Math.abs(world.scale - 1) > 1e-9) fail('E_FAIRING_UNSUPPORTED_SCALE', '首版融合只支持单位缩放；请通过模板参数修改尺寸')
  if (component.mirrorPlane) fail('E_FAIRING_UNSUPPORTED_MIRROR', '首版融合不支持镜像部件，请先通过源模板生成对应方向的几何')
  const templateId = component.geometry?.templateId
  let shape: Shape
  if (component.type === 'body' && (!templateId || templateId === 'fastlda.body' || templateId === 'std.body.capsule')) {
    if (component.params.shape !== undefined && component.params.shape !== 'ellipsoid') fail('E_FAIRING_UNSUPPORTED_TEMPLATE', `机身 ${component.name} 不是支持的椭球模板`)
    shape = kernel.makeEllipsoid(numberParam(component, 'length', 600) / 2, numberParam(component, 'width', 120) / 2, numberParam(component, 'height', 100) / 2)
  } else if (component.type === 'arm' && (!templateId || templateId === 'fastlda.arm' || templateId === 'std.arm.tube')) {
    if (component.params.section !== undefined && component.params.section !== 'round') fail('E_FAIRING_UNSUPPORTED_TEMPLATE', `机臂 ${component.name} 不是支持的圆截面模板`)
    const taper = component.params.taper ?? 0.8
    if (typeof taper !== 'number' || !Number.isFinite(taper) || taper < 0.1 || taper > 1) fail('E_FAIRING_UNSUPPORTED_TAPER', `机臂 ${component.name} 的 taper 必须在 [0.1, 1] 内`)
    const root = vecParam(component, 'root', [0, 0, 0])
    const tip = vecParam(component, 'tip', [400, 0, 0])
    const direction = subVec3(tip, root)
    const length = lengthVec3(direction)
    if (!Number.isFinite(length) || length <= 1e-9) fail('E_FAIRING_DEGENERATE', `机臂 ${component.name} 的长度为零`)
    const radius = numberParam(component, 'diameter', 25) / 2
    shape = Math.abs(taper - 1) < 1e-9 ? kernel.makeCylinder(radius, length) : kernel.makeCone(radius, radius * taper, length)
    shape = matrixOf(kernel, shape, alignCylinder(direction), root)
  } else if (component.type === 'wing' && (!templateId || templateId === 'fastlda.wing' || templateId === 'std.wing')) {
    const wingMode = component.params.wingMode ?? 'template'
    if (wingMode !== 'template' && wingMode !== 'sections') fail('E_FAIRING_UNSUPPORTED_TEMPLATE', `翼面 ${component.name} 需要模板或解析截面参数`)
    const cad = await loadCad()
    shape = occtShapeOf(buildAnalyticWing(cad, document, component, {
      position: [...world.position] as [number, number, number], rotationDeg: matrixToEulerDeg(world.rotation),
    }, { ruled: false, curveMode: 'spline', kernel }))
  } else {
    fail('E_FAIRING_UNSUPPORTED_TEMPLATE', `部件 ${component.name} 暂不支持融合；支持椭球机身、圆截面机臂与解析截面翼面`)
  }
  // 翼面在截面点层已应用世界变换，不能再次旋转或平移。
  if (component.type !== 'wing') shape = matrixOf(kernel, shape, world.rotation, world.position)
  return {
    shape,
    snapshot: sourceSnapshotOf(document, component),
  }
}

function radiusOf(input: FuseFilletInput): { radius: number | { start: number; end: number }; start: number; end: number } {
  const start = typeof input.radius === 'object' && input.radius !== null ? input.radius.start : input.radius ?? 5
  const end = typeof input.radius === 'object' && input.radius !== null ? input.radius.end : start
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= 0 || start > 10_000 || end > 10_000) {
    fail('E_FAIRING_RADIUS', '圆角半径必须是 (0, 10000] mm 的有限正数')
  }
  return { radius: start === end ? start : { start, end }, start, end }
}

function pointDistance(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function endpointsOf(kernel: Kernel, edge: Shape): [{ x: number; y: number; z: number }, { x: number; y: number; z: number }] {
  const { first, last } = kernel.curveParameters(edge)
  return [kernel.curvePointAtParam(edge, first), kernel.curvePointAtParam(edge, last)]
}

function filletRadiusOf(kernel: Kernel, edges: Shape[], radius: number | { start: number; end: number }): number | { start: number; end: number } | { start: number; end: number }[] {
  if (typeof radius === 'number' || edges.length !== 2) return radius
  const [first, second] = edges.map(edge => endpointsOf(kernel, edge))
  // 闭合双弧的两个连接点分别使用 start/end，不能让连接处的半径跳变。
  const closedPair = first![0] && second![0] && [0, 1].every(i => [0, 1].some(j => pointDistance(first![i]!, second![j]!) < 1e-4))
  return closedPair ? [radius, { start: radius.end, end: radius.start }] : radius
}

/** 截面曲线不是并集实体的子形状；只能按几何映射到有两张邻面的真实边。 */
export function junctionEdgesOf(kernel: Kernel, solid: Shape, sourceA: Shape, sourceB: Shape): Shape[] {
  const candidates = kernel.getSubShapes(solid, 'edge').filter(edge => kernel.curveLength(edge) > 1e-7 && kernel.adjacentFaces(solid, edge).length === 2)
  const result = new Set<Shape>()
  const sections = kernel.getSubShapes(kernel.section(sourceA, sourceB), 'edge')
  for (const section of sections) {
    const length = kernel.curveLength(section)
    if (!Number.isFinite(length) || length <= 1e-7) continue
    // OCCT 截面插值与结果边可能有千分之一毫米级差异；仅用于几何匹配，不用于实体验收。
    const tolerance = Math.max(0.002, length * 1e-4)
    const [start, end] = endpointsOf(kernel, section)
    const { first, last } = kernel.curveParameters(section)
    const closed = kernel.curveIsClosed(section)
    const matches = candidates.filter(edge => {
      if (result.has(edge) || kernel.curveLength(edge) + tolerance < length) return false
      // 截面与结果边的分段可以不同；必须验证真实曲线覆盖，而非长度或索引相等。
      if (!closed) {
        const edgeEnds = endpointsOf(kernel, edge)
        if (Math.min(pointDistance(start, edgeEnds[0]), pointDistance(start, edgeEnds[1])) > tolerance
          || Math.min(pointDistance(end, edgeEnds[0]), pointDistance(end, edgeEnds[1])) > tolerance) return false
      }
      return [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875].every(fraction => {
        const point = kernel.curvePointAtParam(section, first + (last - first) * fraction)
        try {
          return pointDistance(kernel.projectPointOnEdge(edge, point).point, point) <= tolerance
        } catch {
          return false
        }
      })
    })
    if (matches.length > 1) fail('E_FAIRING_AMBIGUOUS_JUNCTION', '接合边与并集边的映射不唯一，未执行圆角；请调整部件位置或半径')
    if (matches[0]) result.add(matches[0])
  }
  return [...result]
}

/** OCCT 按面输出顶点；仅焊接同一位置的重复点，不做孔洞填补或拓扑降级。 */
function weldMesh(mesh: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }) {
  const toleranceMm = 1e-4
  const toleranceSq = toleranceMm * toleranceMm
  const buckets = new Map<string, number[]>()
  const remap = new Uint32Array(mesh.positions.length / 3)
  const positions: number[] = []
  const normals: number[] = []
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`
  const cell = (value: number): number => {
    const rounded = Math.round(value / toleranceMm)
    return Object.is(rounded, -0) ? 0 : rounded
  }
  for (let vertex = 0; vertex < remap.length; vertex += 1) {
    const offset = vertex * 3
    const x = mesh.positions[offset]!, y = mesh.positions[offset + 1]!, z = mesh.positions[offset + 2]!
    const cx = cell(x), cy = cell(y), cz = cell(z)
    let target = -1
    for (let dx = -1; dx <= 1 && target < 0; dx += 1) for (let dy = -1; dy <= 1 && target < 0; dy += 1) for (let dz = -1; dz <= 1 && target < 0; dz += 1) {
      for (const candidate of buckets.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
        const base = candidate * 3
        const distanceSq = (positions[base]! - x) ** 2 + (positions[base + 1]! - y) ** 2 + (positions[base + 2]! - z) ** 2
        if (distanceSq <= toleranceSq) { target = candidate; break }
      }
    }
    if (target < 0) {
      target = positions.length / 3
      positions.push(x, y, z)
      normals.push(0, 0, 0)
      const bucket = key(cx, cy, cz)
      const entries = buckets.get(bucket)
      if (entries) entries.push(target)
      else buckets.set(bucket, [target])
    }
    remap[vertex] = target
    const base = target * 3
    normals[base] = normals[base]! + mesh.normals[offset]!
    normals[base + 1] = normals[base + 1]! + mesh.normals[offset + 1]!
    normals[base + 2] = normals[base + 2]! + mesh.normals[offset + 2]!
  }
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index]!, normals[index + 1]!, normals[index + 2]!)
    if (length > 1e-12) {
      normals[index] = normals[index]! / length
      normals[index + 1] = normals[index + 1]! / length
      normals[index + 2] = normals[index + 2]! / length
    }
  }
  const indices: number[] = []
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = remap[mesh.indices[index]!]!, b = remap[mesh.indices[index + 1]!]!, c = remap[mesh.indices[index + 2]!]!
    if (a !== b && b !== c && a !== c) indices.push(a, b, c)
  }
  return { positions, normals, indices, weldedVertexCount: remap.length - positions.length / 3, toleranceMm }
}

export async function evaluateFuseFillet(document: FastLDADocument, input: FuseFilletInput) {
  if (typeof input.sourceA !== 'string' || typeof input.sourceB !== 'string' || input.sourceA === input.sourceB) fail('E_FAIRING_SOURCES', '必须选择两个不同的源部件')
  const a = document.components[input.sourceA]
  const b = document.components[input.sourceB]
  if (!a || !b) fail('E_UNKNOWN_COMPONENT', '源部件不存在，请重新读取当前设计')
  const edgePolicy = input.edgePolicy ?? 'junction'
  if (edgePolicy !== 'junction' && edgePolicy !== 'all_supported') fail('E_FAIRING_EDGE_POLICY', '首版 edgePolicy 仅支持 junction 或 all_supported')
  const sourcePolicy = input.sourcePolicy ?? 'consume'
  if (sourcePolicy !== 'consume' && sourcePolicy !== 'preserve') fail('E_FAIRING_SOURCE_POLICY', 'sourcePolicy 仅支持 consume 或 preserve')
  const { radius, start, end } = radiusOf(input)
  const kernel = await loadOcctKernel()
  const sourceA = await worldShape(document, a, kernel)
  const sourceB = await worldShape(document, b, kernel)
  const fused = kernel.fuse(sourceA.shape, sourceB.shape)
  // OCCT 的布尔结果是 Compound；不能再拆面缝合，否则会改变接合边身份。
  const solids = kernel.getSubShapes(fused, 'solid')
  if (solids.length !== 1) fail('E_FAIRING_DISCONNECTED', `并集必须恰好产生一个实体，实际为 ${solids.length} 个；请让两部件有体积交叠`)
  const solid = solids[0]!
  const [fusedInfo] = kernel.queryBatch([solid])
  if (!fusedInfo?.isValid || !Number.isFinite(fusedInfo.volume) || fusedInfo.volume <= 1e-9) {
    fail('E_FAIRING_INVALID_FUSION', '并集没有产生有效的非零体积实体；未丢弃或替换任何源几何')
  }
  const edges = edgePolicy === 'junction'
    ? junctionEdgesOf(kernel, solid, sourceA.shape, sourceB.shape)
    : kernel.getSubShapes(solid, 'edge').filter(edge => kernel.curveLength(edge) > 1e-7 && kernel.adjacentFaces(solid, edge).length === 2)
  if (edges.length === 0) fail('E_FAIRING_NO_JUNCTION', '两个源部件没有可映射到并集实体的接合边；请检查体积交叠和部件位置')
  let result: Shape
  try {
    result = kernel.fillet(solid, edges, filletRadiusOf(kernel, edges, radius))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    fail('E_FAIRING_FILLET_FAILED', `当前半径或接合边无法生成圆角：${message}；请减小半径或检查几何`)
  }
  const [info] = kernel.queryBatch([result])
  if (!info?.isValid || info.shapeType !== 'solid' || !Number.isFinite(info.volume) || info.volume <= 1e-9) {
    fail('E_FAIRING_INVALID_RESULT', '圆角结果不是有效的非零体积实体')
  }
  const mesh = weldMesh(kernel.tessellate(result))
  if (mesh.indices.length < 3) fail('E_FAIRING_EMPTY_RESULT', '圆角结果没有有效三角网格')
  const topology = meshDiagnostics(mesh)
  if (topology.boundaryEdgeCount !== 0 || topology.nonManifoldEdgeCount !== 0 || topology.inconsistentWindingCount !== 0) {
    fail('E_FAIRING_NOT_WATERTIGHT', `融合网格不是闭合流形（边界边 ${topology.boundaryEdgeCount}、非流形边 ${topology.nonManifoldEdgeCount}、绕向不一致 ${topology.inconsistentWindingCount}）`)
  }
  const bbox = kernel.getBoundingBox(result)
  const sourceHash = sha256Digest(canonicalJson({
    operation: 'fuse_fillet', sources: [sourceA.snapshot, sourceB.snapshot],
    radius: { start, end }, edgePolicy, sourcePolicy, generatorVersion: FUSE_FILLET_GENERATOR_VERSION,
  }))
  const params = {
    operation: 'fuse_fillet', sourceA: sourceA.snapshot, sourceB: sourceB.snapshot,
    radius: { start, end }, edgePolicy, sourcePolicy, sourceHash,
  }
  const commands: { type: string; payload: Record<string, unknown> }[] = [{
    type: 'component.create',
    payload: {
      type: 'misc', parentId: null,
      name: input.name?.trim().slice(0, 200) || '光顺融合',
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      geometry: { templateId: FUSE_FILLET_TEMPLATE_ID, generatorVersion: FUSE_FILLET_GENERATOR_VERSION },
      params,
      mesh: { positions: Array.from(mesh.positions), indices: Array.from(mesh.indices), normals: Array.from(mesh.normals) },
      tags: ['derived', 'fuse-fillet'],
      notes: sourcePolicy === 'preserve' ? '源部件保留作构造参考；气动和质量计算需排除重复源' : '源部件已消耗，模板和参数快照保存在本配方中',
    },
  }]
  if (sourcePolicy === 'consume') commands.push({ type: 'component.delete', payload: { componentIds: [input.sourceA, input.sourceB], cascade: 'subtree' } })
  return {
    intent: `融合 ${a.name} 与 ${b.name}，圆角 ${start}${start === end ? '' : `–${end}`} mm`,
    commands,
    evidence: {
      operation: 'fuse_fillet', sourceA: input.sourceA, sourceB: input.sourceB,
      sourceHash, sourcePolicy, edgePolicy, radius: { start, end },
      fusedShapeType: kernel.getShapeType(fused), resultShapeType: info.shapeType,
      edgeCount: edges.length, triangleCount: mesh.indices.length / 3,
      watertight: true, meshTopology: topology,
      weldedVertexCount: mesh.weldedVertexCount, weldToleranceMm: mesh.toleranceMm,
      volumeMm3: info.volume, areaMm2: info.area, bbox,
      valid: info.isValid, generatorVersion: FUSE_FILLET_GENERATOR_VERSION,
    },
  }
}
