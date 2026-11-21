/**
 * GLB（glTF 2.0 二进制）构建与解析（05 §4.2 第 1 条 / MVD-3 / AC-01、AC-05、AC-25）。
 *
 * 两条铁律：
 * 1. **单位与轴系换算只在 `exchange/unitAxes.ts` 发生一次**：输入是设计系（mm、Z-up），
 *    写出是 glTF 系（米、Y-up）。本文件不得另写一份公式（否则会出现"双重旋转/双重缩放"，
 *    且错误只在下游工具里暴露）。
 * 2. **构建后必须能自己读回来**：`parseGlb` 是同一份规范的另一半，主进程用它做
 *    格式级回读校验（05 §5.7 A 第 5 条）。两侧都是纯函数，可在纯 `node` 下跑。
 *
 * 本文件**不依赖 three.js**：主进程不得出现几何管线（06 §4.1 R-E），
 * 而"把已算好的顶点打包成 GLB"属于交换序列化，不是几何生成。
 */

import { concatBytes, readUint32LE, utf8Decode, utf8Encode, writeUint32LE } from '../util/bytes'
import {
  aabbFromPoints,
  applyAffine,
  composeAffine,
  rotationMatrixFromEulerDeg,
  type Aabb,
  type Affine,
  type Mat3,
  type Vec3
} from '../math/transform'
import {
  designRotationToGltf,
  gltfYUpToMmZUp,
  mmZUpToGltfYUp,
  positionDesignToGltf,
  quatFromMat3
} from './unitAxes'

export const GLB_MAGIC = 0x46546c67 // 'glTF'
export const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'
const COMPONENT_FLOAT = 5126
const COMPONENT_UINT32 = 5125
const TARGET_ARRAY_BUFFER = 34962
const TARGET_ELEMENT_ARRAY_BUFFER = 34963

export interface ExchangeMaterial {
  name?: string
  /** RGBA，0–1 */
  baseColor?: [number, number, number, number]
  metallic?: number
  roughness?: number
}

export interface ExchangeMesh {
  /** 顶点位置（**设计系 mm、Z-up**）；构建时统一换算成米 + Y-up */
  positions: ArrayLike<number>
  /** 三角形索引；省略时按顶点顺序每 3 个一组 */
  indices?: ArrayLike<number>
  material?: ExchangeMaterial
}

export interface ExchangeNode {
  /** 节点名：**等于部件编号**（AC-01 语义断言：节点名集合 = 部件编号集合） */
  name: string
  /** 相对父级位置（设计系 mm），即文档 `frame.position` */
  positionMm?: Vec3
  /** 相对父级欧拉角（deg，`R = Rz·Ry·Rx`），即文档 `frame.rotationDeg` */
  rotationDeg?: Vec3
  /** 或直接给旋转矩阵（复用时用） */
  rotationMatrix?: Mat3
  meshes?: ExchangeMesh[]
  children?: ExchangeNode[]
  /** 写进 `node.extras`；第三方工具可能丢弃，因此旁车清单才是真值（R-10） */
  extras?: Record<string, unknown>
}

export interface ExchangeMetadata {
  revision?: number
  docHash?: string
  appVersion?: string
  documentName?: string
  /** 是否包含隐藏部件（默认 true：`H` 只是视图状态，不改变导出内容，05 §5.3） */
  includeHidden?: boolean
}

export interface ExchangeScene {
  nodes: ExchangeNode[]
  metadata?: ExchangeMetadata
  generator?: string
}

export interface GlbBuildResult {
  bytes: Uint8Array
  /** 场景节点名（按写入顺序） */
  nodeNames: string[]
  /** 携带几何的节点数（= 部件数） */
  partCount: number
  triCount: number
  /** 设计系（mm、Z-up）包围盒 */
  bboxMm: Aabb | null
  /** glTF 系（米、Y-up）包围盒；回读比对的基准 */
  bboxM: Aabb | null
  /** glTF JSON（便于调用方直接断言结构，不必再解析字节） */
  json: GltfJson
}

// ───────────── JSON 结构（只声明我们读写的字段） ─────────────

export interface GltfNodeJson {
  name?: string
  translation?: [number, number, number]
  rotation?: [number, number, number, number]
  scale?: [number, number, number]
  matrix?: number[]
  mesh?: number
  children?: number[]
  extras?: Record<string, unknown>
}

export interface GltfAccessorJson {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: 'SCALAR' | 'VEC3' | 'VEC2' | 'VEC4' | 'MAT4'
  min?: number[]
  max?: number[]
  normalized?: boolean
}

export interface GltfBufferViewJson {
  buffer: number
  byteOffset?: number
  byteLength: number
  target?: number
}

export interface GltfMeshJson {
  name?: string
  primitives: {
    attributes: Record<string, number>
    indices?: number
    material?: number
    mode?: number
  }[]
}

export interface GltfJson {
  asset: { version: string; generator?: string }
  scene?: number
  scenes?: { name?: string; nodes: number[] }[]
  nodes: GltfNodeJson[]
  meshes?: GltfMeshJson[]
  materials?: unknown[]
  accessors?: GltfAccessorJson[]
  bufferViews?: GltfBufferViewJson[]
  buffers?: { byteLength: number; uri?: string }[]
  extras?: Record<string, unknown>
}

// ───────────── 构建 ─────────────

export function buildGlb(scene: ExchangeScene): GlbBuildResult {
  const json: GltfJson = {
    asset: { version: '2.0', generator: scene.generator ?? 'FastLDA.io/glb' },
    scene: 0,
    scenes: [{ name: 'FastLDA', nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    accessors: [],
    bufferViews: [],
    buffers: []
  }
  const nodes = json.nodes
  const meshes = json.meshes as GltfMeshJson[]
  const materials = json.materials as unknown[]
  const accessors = json.accessors as GltfAccessorJson[]
  const bufferViews = json.bufferViews as GltfBufferViewJson[]
  const buffers = json.buffers as { byteLength: number; uri?: string }[]
  const sceneNodes = (json.scenes as { name?: string; nodes: number[] }[])[0] as { nodes: number[] }

  const binaryParts: Uint8Array[] = []
  let binaryOffset = 0
  const nodeNames: string[] = []
  const worldCache = new Map<number, Affine>()
  const worldPoints: Vec3[] = []
  let triCount = 0
  let partCount = 0

  const appendBufferView = (data: Uint8Array, target: number): number => {
    const pad = (4 - (binaryOffset % 4)) % 4
    if (pad > 0) {
      binaryParts.push(new Uint8Array(pad))
      binaryOffset += pad
    }
    binaryParts.push(data)
    bufferViews.push({ buffer: 0, byteOffset: binaryOffset, byteLength: data.byteLength, target })
    binaryOffset += data.byteLength
    return bufferViews.length - 1
  }

  const materialIndex = (material: ExchangeMaterial | undefined): number => {
    if (!material) return -1
    const candidate = toMaterialJson(material)
    const serialized = JSON.stringify(candidate)
    const existing = materials.findIndex((item) => JSON.stringify(item) === serialized)
    if (existing >= 0) return existing
    materials.push(candidate)
    return materials.length - 1
  }

  const addMesh = (mesh: ExchangeMesh): number => {
    const positions = convertPositionsToGltf(mesh.positions)
    const indices = toUint32Indices(mesh.indices, positions.length / 3)
    const positionView = appendBufferView(copyBytes(positions), TARGET_ARRAY_BUFFER)
    const indexView = appendBufferView(copyBytes(indices), TARGET_ELEMENT_ARRAY_BUFFER)

    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = positions[i + axis] as number
        if (value < (min[axis] as number)) min[axis] = value
        if (value > (max[axis] as number)) max[axis] = value
      }
    }
    accessors.push({
      bufferView: positionView,
      componentType: COMPONENT_FLOAT,
      count: positions.length / 3,
      type: 'VEC3',
      min,
      max
    })
    const positionAccessor = accessors.length - 1
    accessors.push({
      bufferView: indexView,
      componentType: COMPONENT_UINT32,
      count: indices.length,
      type: 'SCALAR'
    })
    const indexAccessor = accessors.length - 1

    const primitive: GltfMeshJson['primitives'][number] = {
      attributes: { POSITION: positionAccessor },
      indices: indexAccessor,
      mode: 4
    }
    const material = materialIndex(mesh.material)
    if (material >= 0) primitive.material = material
    meshes.push({ primitives: [primitive] })
    triCount += indices.length / 3
    return meshes.length - 1
  }

  const walk = (node: ExchangeNode, parentIndex: number | null): number => {
    const rotation = node.rotationMatrix ?? rotationMatrixFromEulerDeg(node.rotationDeg ?? [0, 0, 0])
    const local: Affine = { rotation, translation: node.positionMm ?? [0, 0, 0] }
    const world = parentIndex === null ? local : composeAffine(worldCache.get(parentIndex) ?? local, local)
    const quat = quatFromMat3(designRotationToGltf(rotation))

    const jsonNode: GltfNodeJson = {
      name: node.name,
      translation: positionDesignToGltf(local.translation),
      rotation: [quantize(quat.x), quantize(quat.y), quantize(quat.z), quantize(quat.w)]
    }
    if (node.extras) jsonNode.extras = node.extras
    nodes.push(jsonNode)
    const ownIndex = nodes.length - 1
    worldCache.set(ownIndex, world)
    nodeNames.push(node.name)

    if (node.meshes && node.meshes.length > 0) {
      partCount += 1
      const meshIndices = node.meshes.map((mesh) => addMesh(mesh))
      if (meshIndices.length === 1) {
        jsonNode.mesh = meshIndices[0] as number
      } else {
        // 一个部件多段网格：挂成子节点，**保持"节点名 = 部件编号"的唯一性**
        const childIndices: number[] = []
        for (const [subIndex, meshIndex] of meshIndices.entries()) {
          nodes.push({ name: `${node.name}#${subIndex}`, mesh: meshIndex })
          childIndices.push(nodes.length - 1)
        }
        jsonNode.children = [...(jsonNode.children ?? []), ...childIndices]
      }
      for (const mesh of node.meshes) {
        const localBoxPoints: Vec3[] = []
        for (let i = 0; i < mesh.positions.length; i += 3) {
          localBoxPoints.push(
            applyAffine(world, [
              mesh.positions[i] as number,
              mesh.positions[i + 1] as number,
              mesh.positions[i + 2] as number
            ])
          )
        }
        const box = aabbFromPoints(localBoxPoints)
        if (box) worldPoints.push(...bboxCorners(box))
      }
    }

    for (const child of node.children ?? []) {
      const childIndex = walk(child, ownIndex)
      jsonNode.children = [...(jsonNode.children ?? []), childIndex]
    }
    return ownIndex
  }

  for (const root of scene.nodes) sceneNodes.nodes.push(walk(root, null))

  if (scene.metadata) {
    json.extras = {
      fastlda: {
        schema: 'fastlda.export-metadata/v1',
        revision: scene.metadata.revision ?? null,
        docHash: scene.metadata.docHash ?? null,
        appVersion: scene.metadata.appVersion ?? null,
        documentName: scene.metadata.documentName ?? null,
        includeHidden: scene.metadata.includeHidden ?? true,
        sourceUnit: 'mm',
        sourceAxis: 'z-up',
        targetUnit: 'm',
        targetAxis: 'y-up'
      }
    }
  }

  const bin = padTo(concatBytes(binaryParts), 4, 0)
  buffers.push({ byteLength: bin.byteLength })
  const jsonBytes = padTo(utf8Encode(JSON.stringify(json)), 4, 0x20)
  const totalLength = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength

  const header = new Uint8Array(12)
  writeUint32LE(header, 0, GLB_MAGIC)
  writeUint32LE(header, 4, GLB_VERSION)
  writeUint32LE(header, 8, totalLength)

  const jsonHeader = new Uint8Array(8)
  writeUint32LE(jsonHeader, 0, jsonBytes.byteLength)
  writeUint32LE(jsonHeader, 4, CHUNK_JSON)

  const binHeader = new Uint8Array(8)
  writeUint32LE(binHeader, 0, bin.byteLength)
  writeUint32LE(binHeader, 4, CHUNK_BIN)

  const bytes = concatBytes([header, jsonHeader, jsonBytes, binHeader, bin])
  const bboxMm = aabbFromPoints(worldPoints)
  const bboxM = bboxMm ? aabbFromPoints(bboxCorners(bboxMm).map((corner) => mmZUpToGltfYUp(corner))) : null

  return { bytes, nodeNames, partCount, triCount, bboxMm, bboxM, json }
}

function convertPositionsToGltf(positions: ArrayLike<number>): Float32Array {
  if (positions.length % 3 !== 0) {
    throw new Error(`E_IO_BAD_REQUEST: 顶点数组长度 ${positions.length} 不是 3 的整数倍`)
  }
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const converted = positionDesignToGltf([
      positions[i] as number,
      positions[i + 1] as number,
      positions[i + 2] as number
    ])
    out[i] = converted[0]
    out[i + 1] = converted[1]
    out[i + 2] = converted[2]
  }
  return out
}

function toUint32Indices(indices: ArrayLike<number> | undefined, vertexCount: number): Uint32Array {
  const count = indices ? indices.length : vertexCount
  if (count % 3 !== 0) throw new Error(`E_IO_BAD_REQUEST: 索引数量 ${count} 不是 3 的整数倍`)
  const out = new Uint32Array(count)
  for (let i = 0; i < count; i += 1) {
    const value = indices ? (indices[i] as number) : i
    if (!Number.isInteger(value) || value < 0 || value >= vertexCount) {
      throw new Error(`E_IO_BAD_REQUEST: 索引越界（${value}，顶点数 ${vertexCount}）`)
    }
    out[i] = value
  }
  return out
}

function copyBytes(view: Float32Array | Uint32Array): Uint8Array {
  const out = new Uint8Array(view.byteLength)
  out.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
  return out
}

function quantize(value: number): number {
  return Math.round(value * 1e9) / 1e9
}

function padTo(bytes: Uint8Array, alignment: number, fill: number): Uint8Array {
  const remainder = bytes.byteLength % alignment
  if (remainder === 0) return bytes
  const out = new Uint8Array(bytes.byteLength + alignment - remainder)
  out.set(bytes)
  out.fill(fill, bytes.byteLength)
  return out
}

function bboxCorners(box: Aabb): Vec3[] {
  const points: Vec3[] = []
  for (let i = 0; i < 8; i += 1) {
    points.push([
      i & 1 ? (box[3] as number) : (box[0] as number),
      i & 2 ? (box[4] as number) : (box[1] as number),
      i & 4 ? (box[5] as number) : (box[2] as number)
    ])
  }
  return points
}

function toMaterialJson(material: ExchangeMaterial): Record<string, unknown> {
  return {
    name: material.name ?? 'FastLDA.default',
    pbrMetallicRoughness: {
      baseColorFactor: material.baseColor ?? [0.72, 0.75, 0.78, 1],
      metallicFactor: material.metallic ?? 0.1,
      roughnessFactor: material.roughness ?? 0.6
    },
    doubleSided: true
  }
}

// ───────────── 解析与格式级校验 ─────────────

export interface GlbIssue {
  code: string
  message: string
  ruleId?: string
}

export interface GltfSummary {
  nodeNames: string[]
  meshCount: number
  primitiveCount: number
  accessorCount: number
  triCount: number
  /** glTF 系（米、Y-up） */
  bboxM: Aabb | null
  /** 设计系（mm、Z-up）；由 bboxM 逆变换得到，便于与期望值比对 */
  bboxMm: Aabb | null
  generator?: string
  fastldaExtras?: Record<string, unknown>
}

export type GlbParseResult =
  | { ok: true; issues: GlbIssue[]; json: GltfJson; bin: Uint8Array | null; summary: GltfSummary }
  | { ok: false; issues: GlbIssue[] }

/**
 * 解析并做格式级校验（CHK-FILE-02 / CHK-MESH-00）：
 * magic、version、声明长度、chunk 边界、JSON 可解析、bufferView 越界、索引数、空网格。
 */
export function parseGlb(bytes: Uint8Array): GlbParseResult {
  const issues: GlbIssue[] = []

  if (bytes.byteLength < 12) {
    return { ok: false, issues: [formatIssue('文件不足 12 字节，不是 GLB')] }
  }
  if (readUint32LE(bytes, 0) !== GLB_MAGIC) {
    return {
      ok: false,
      issues: [formatIssue(`GLB 魔数不符（期望 'glTF'，实际 '${utf8Decode(bytes.subarray(0, 4))}'）`)]
    }
  }
  const version = readUint32LE(bytes, 4)
  if (version !== GLB_VERSION) issues.push(formatIssue(`GLB 版本 ${version} 不受支持（只支持 2）`))

  const declaredLength = readUint32LE(bytes, 8)
  if (declaredLength !== bytes.byteLength) {
    issues.push(
      formatIssue(`GLB 声明长度 ${declaredLength} 与实际 ${bytes.byteLength} 不符（文件被截断或拼接）`)
    )
  }

  let cursor = 12
  let json: GltfJson | null = null
  let bin: Uint8Array | null = null
  let chunkIndex = 0
  while (cursor + 8 <= bytes.byteLength) {
    const chunkLength = readUint32LE(bytes, cursor)
    const chunkType = readUint32LE(bytes, cursor + 4)
    const dataStart = cursor + 8
    const dataEnd = dataStart + chunkLength
    if (dataEnd > bytes.byteLength) {
      issues.push(formatIssue(`第 ${chunkIndex + 1} 个 chunk 越界（length=${chunkLength}）`))
      break
    }
    const data = bytes.subarray(dataStart, dataEnd)
    if (chunkIndex === 0) {
      if (chunkType !== CHUNK_JSON) {
        issues.push(formatIssue('第一个 chunk 必须是 JSON'))
      } else {
        try {
          json = JSON.parse(utf8Decode(data)) as GltfJson
        } catch (err) {
          issues.push(
            formatIssue(`GLB 的 JSON chunk 无法解析：${err instanceof Error ? err.message : String(err)}`)
          )
        }
      }
    } else if (chunkType === CHUNK_BIN) {
      bin = data
    }
    cursor = dataEnd
    chunkIndex += 1
  }

  if (!json) {
    if (issues.length === 0) issues.push(formatIssue('GLB 缺少 JSON chunk'))
    return { ok: false, issues }
  }
  if (json.asset?.version !== '2.0') {
    issues.push(formatIssue(`glTF asset.version 必须是 2.0，实际 ${String(json.asset?.version)}`))
  }

  issues.push(...validateGltfReferences(json, bin))

  if (issues.some((issue) => issue.code === 'CHK-FILE-02' || issue.code === 'CHK-MESH-00')) {
    return { ok: false, issues }
  }
  return { ok: true, issues, json, bin, summary: summarizeGltf(json) }
}

function formatIssue(message: string): GlbIssue {
  return { code: 'CHK-FILE-02', message, ruleId: 'CHK-FILE-02' }
}

function validateGltfReferences(json: GltfJson, bin: Uint8Array | null): GlbIssue[] {
  const issues: GlbIssue[] = []
  const accessors = json.accessors ?? []
  const bufferViews = json.bufferViews ?? []
  const meshes = json.meshes ?? []

  for (const [viewIndex, view] of bufferViews.entries()) {
    const buffer = json.buffers?.[view.buffer]
    if (!buffer) {
      issues.push(meshIssue(`bufferView[${viewIndex}] 引用了不存在的 buffer ${view.buffer}`))
      continue
    }
    if (bin && view.byteOffset !== undefined && view.byteOffset + view.byteLength > bin.byteLength) {
      issues.push(meshIssue(`bufferView[${viewIndex}] 超出 BIN chunk 范围`))
    }
  }

  for (const [meshIndex, mesh] of meshes.entries()) {
    if (!mesh.primitives || mesh.primitives.length === 0) {
      issues.push(meshIssue(`meshes[${meshIndex}] 没有 primitive`))
      continue
    }
    for (const [primIndex, primitive] of mesh.primitives.entries()) {
      const positionAccessorIndex = primitive.attributes?.POSITION
      if (positionAccessorIndex === undefined) {
        issues.push(meshIssue(`meshes[${meshIndex}].primitives[${primIndex}] 缺少 POSITION`))
        continue
      }
      const positionAccessor = accessors[positionAccessorIndex]
      if (!positionAccessor) {
        issues.push(
          meshIssue(`meshes[${meshIndex}].primitives[${primIndex}] 引用了不存在的 accessor ${positionAccessorIndex}`)
        )
        continue
      }
      if (positionAccessor.count <= 0) {
        issues.push(meshIssue(`meshes[${meshIndex}].primitives[${primIndex}] 顶点数为 0`))
      }
      if (positionAccessor.min?.some((value) => !Number.isFinite(value))) {
        issues.push({
          code: 'CHK-BBOX-00',
          message: `meshes[${meshIndex}] 的 POSITION min 含非有限数`,
          ruleId: 'CHK-BBOX-00'
        })
      }
      if (primitive.indices !== undefined) {
        const indexAccessor = accessors[primitive.indices]
        if (!indexAccessor) {
          issues.push(meshIssue(`meshes[${meshIndex}].primitives[${primIndex}] 引用了不存在的索引 accessor`))
        } else if (indexAccessor.count % 3 !== 0) {
          issues.push(
            meshIssue(
              `meshes[${meshIndex}].primitives[${primIndex}] 索引数 ${indexAccessor.count} 不是 3 的倍数`
            )
          )
        }
      }
    }
  }

  return issues
}

function meshIssue(message: string): GlbIssue {
  return { code: 'CHK-MESH-00', message, ruleId: 'CHK-MESH-00' }
}

// ───────────── 汇总（4×4 世界矩阵） ─────────────

function identityMat4(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

function multiplyMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0)
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) sum += (a[k * 4 + row] as number) * (b[col * 4 + k] as number)
      out[col * 4 + row] = sum
    }
  }
  return out
}

function transformPoint4(m: readonly number[], point: Vec3): Vec3 {
  const [x, y, z] = point
  const w = m[3] * x + m[7] * y + m[11] * z + m[15]
  const divisor = w === 0 ? 1 : w
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / divisor,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / divisor,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / divisor
  ]
}

function nodeLocalMatrix(node: GltfNodeJson): number[] {
  if (node.matrix && node.matrix.length === 16) return [...node.matrix]
  const t = (node.translation ?? [0, 0, 0]) as [number, number, number]
  const q = (node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number]
  const s = (node.scale ?? [1, 1, 1]) as [number, number, number]
  const [x, y, z, w] = q
  const [sx, sy, sz] = s
  const xx = x * x
  const yy = y * y
  const zz = z * z
  const xy = x * y
  const xz = x * z
  const yz = y * z
  const wx = w * x
  const wy = w * y
  const wz = w * z
  // 列主序
  return [
    (1 - 2 * (yy + zz)) * sx,
    2 * (xy + wz) * sx,
    2 * (xz - wy) * sx,
    0,
    2 * (xy - wz) * sy,
    (1 - 2 * (xx + zz)) * sy,
    2 * (yz + wx) * sy,
    0,
    2 * (xz + wy) * sz,
    2 * (yz - wx) * sz,
    (1 - 2 * (xx + yy)) * sz,
    0,
    t[0],
    t[1],
    t[2],
    1
  ]
}

/** 汇总节点名、三角面数与包围盒（按节点世界矩阵变换 accessor 的 min/max）。 */
export function summarizeGltf(json: GltfJson): GltfSummary {
  const accessors = json.accessors ?? []
  const nodes = json.nodes ?? []
  const meshes = json.meshes ?? []

  const worldMatrices = new Map<number, number[]>()
  const visit = (index: number, parent: number[]): void => {
    const node = nodes[index]
    if (!node) return
    const world = multiplyMat4(parent, nodeLocalMatrix(node))
    worldMatrices.set(index, world)
    for (const child of node.children ?? []) visit(child, world)
  }
  const sceneIndex = json.scene ?? 0
  const sceneNodeIndices = json.scenes?.[sceneIndex]?.nodes ?? nodes.map((_, index) => index)
  for (const rootIndex of sceneNodeIndices) visit(rootIndex, identityMat4())

  const points: Vec3[] = []
  let triCount = 0
  let primitiveCount = 0
  for (const [nodeIndex, node] of nodes.entries()) {
    if (node.mesh === undefined) continue
    const mesh = meshes[node.mesh]
    if (!mesh) continue
    const world = worldMatrices.get(nodeIndex) ?? identityMat4()
    for (const primitive of mesh.primitives ?? []) {
      primitiveCount += 1
      const positionAccessorIndex = primitive.attributes?.POSITION
      if (positionAccessorIndex === undefined) continue
      const accessor = accessors[positionAccessorIndex]
      if (!accessor) continue
      const indexCount =
        primitive.indices !== undefined ? accessors[primitive.indices]?.count : undefined
      triCount += Math.floor((indexCount ?? accessor.count) / 3)
      if (accessor.min?.length === 3 && accessor.max?.length === 3) {
        for (let i = 0; i < 8; i += 1) {
          points.push(
            transformPoint4(world, [
              i & 1 ? (accessor.max[0] as number) : (accessor.min[0] as number),
              i & 2 ? (accessor.max[1] as number) : (accessor.min[1] as number),
              i & 4 ? (accessor.max[2] as number) : (accessor.min[2] as number)
            ])
          )
        }
      }
    }
  }

  const bboxM = aabbFromPoints(points)
  const bboxMm = bboxM
    ? aabbFromPoints(bboxCorners(bboxM).map((corner) => gltfYUpToMmZUp(corner)))
    : null

  return {
    nodeNames: nodes.map((node) => node.name ?? ''),
    meshCount: meshes.length,
    primitiveCount,
    accessorCount: accessors.length,
    triCount,
    bboxM,
    bboxMm,
    ...(json.asset?.generator === undefined ? {} : { generator: json.asset.generator }),
    ...(json.extras === undefined ? {} : { fastldaExtras: json.extras })
  }
}

/** 抽 JSON chunk 原文（黄金样例的结构指纹输入，05 §6.4）。 */
export function glbJsonChunkText(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 20 || readUint32LE(bytes, 0) !== GLB_MAGIC) return null
  const chunkLength = readUint32LE(bytes, 12)
  const chunkType = readUint32LE(bytes, 16)
  if (chunkType !== CHUNK_JSON) return null
  const end = 20 + chunkLength
  if (end > bytes.byteLength) return null
  return utf8Decode(bytes.subarray(20, end)).trim()
}
