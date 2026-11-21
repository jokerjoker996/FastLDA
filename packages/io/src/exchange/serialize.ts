/**
 * 渲染侧序列化入口（05 §6.4 R-F 协议的"上一步"）。
 *
 * 背景（工程交付 2026 交叉核验发现的缺口）：
 * `fastlda:io.exportBinary` 的契约是"**已序列化的字节** + 快照版本"，因为主进程**不得**持有几何管线
 * （06 §4.1 R-E）。但界面侧曾经直接传 `{document, includeHidden}` → 必被拒。
 *
 * 本文件补的就是中间那一步，且**刻意不含任何几何生成**：
 * 输入是"已算好的网格"（`ExchangeScene`，来自界面侧 `buildScene(document)` 或 02 的 `GeneratedPart.mesh`），
 * 输出是**可以直接喂给导出通道的请求对象**。因此：
 * - 纯函数、零 I/O、零 three、零 clock/random → 可跑在 Worker 里；
 * - 单位/轴系换算仍只在 `unitAxes.ts` 发生（GLB 走米+Y-up，STL/OBJ 保持 mm+Z-up 并由清单声明）。
 */

import { buildGlb, type ExchangeMesh, type ExchangeNode, type ExchangeScene } from './glb'
import { writeBinaryStl, writeMergedBinaryStl } from './stl'
import { writeObj } from './obj'
import type { Aabb } from '../math/transform'
import type { ExportBinaryRequest, ExportPartFile } from '../ipc/payloads'
import type { VerifyExpected } from './verify'

export type ExportFormat = 'glb' | 'stl' | 'obj'

export interface PrepareExportOptions {
  /** 已算好的场景（顶点为**局部** mm/Z-up 时请用 `positionMm`/`rotationDeg` 表达父级变换） */
  scene: ExchangeScene
  format: ExportFormat
  /** 是否包含隐藏部件（默认 true：`H` 只是视图状态，05 §5.3） */
  includeHidden?: boolean
  /** `includeHidden:false` 时这些节点被排除（界面把隐藏部件编号放这里） */
  hiddenIds?: readonly string[]
  snapshot: { revision: number; docHash?: string }
  /** STL 默认逐部件多文件（05 §4.2 第 2 条）；显式 `false` 才合并成一个文件 */
  splitParts?: boolean
  appVersion?: string
  /** 单文件导出的建议文件名（不含目录），仅写进清单/对话框默认名 */
  fileNameBase?: string
}

export interface PreparedExport {
  /** 直接传给 `fastlda:io.exportBinary` 的完整请求（含 expected，主进程据此做语义级回读校验） */
  request: ExportBinaryRequest
  /** 供界面显示/断言用的摘要（**辅助证据**，权威判据在主进程回读校验） */
  summary: {
    format: ExportFormat
    fileCount: number
    partCount: number
    triCount: number
    /** 设计系（mm、Z-up）包围盒 */
    bboxMm: Aabb | null
    /** GLB 才有：glTF 系（米、Y-up）包围盒 */
    bboxM?: Aabb | null
    nodeNames: string[]
  }
}

/** 节点名会进文件名/清单：过滤掉路径分隔符与保留字符（与主进程 `sanitizeFileName` 同口径）。 */
function safeName(raw: string): string {
  return raw.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'part'
}

function filterHidden(scene: ExchangeScene, options: PrepareExportOptions): ExchangeNode[] {
  const includeHidden = options.includeHidden !== false
  const hidden = new Set(options.hiddenIds ?? [])
  const strip = (nodes: readonly ExchangeNode[]): ExchangeNode[] =>
    nodes.flatMap((node): ExchangeNode[] => {
      const withChildren: ExchangeNode = node.children
        ? { ...node, children: strip(node.children) }
        : node
      if (!includeHidden && hidden.has(node.name)) return []
      return [withChildren]
    })
  return strip(scene.nodes)
}

/** 把同一节点的多段网格合并成一份顶点/索引（STL/OBJ 是"无层级"格式）。 */
function flattenNodeMeshes(node: ExchangeNode): { positions: number[]; indices: number[]; triCount: number } | null {
  if (!node.meshes || node.meshes.length === 0) return null
  const positions: number[] = []
  const indices: number[] = []
  for (const mesh of node.meshes as ExchangeMesh[]) {
    const base = positions.length / 3
    for (let i = 0; i < mesh.positions.length; i += 1) positions.push(mesh.positions[i] as number)
    if (mesh.indices) {
      for (let i = 0; i < mesh.indices.length; i += 1) indices.push(base + (mesh.indices[i] as number))
    } else {
      const vertexCount = mesh.positions.length / 3
      for (let i = 0; i < vertexCount; i += 1) indices.push(base + i)
    }
  }
  if (indices.length === 0 || indices.length % 3 !== 0) return null
  return { positions, indices, triCount: indices.length / 3 }
}

/**
 * 场景 → 导出请求（渲染进程/Worker 内调用）。
 *
 * 注意终点是 **`window.fastlda.io.exportBinary`**（preload 按领域分组，没有顶层 `exportBinary`），
 * 而且它的返回值是 **`IpcEnvelope<IoResult<ExportBinaryResponse>>`**——两层 `ok`，别只判一层。
 *
 * @example
 * const { request } = prepareExportPayload({ scene, format: 'glb', snapshot: { revision, docHash } })
 * const env = await window.fastlda.io.exportBinary<IoResult<ExportBinaryResponse>>(request)
 * if (!env.ok) { /* 通道级失败 *\/ } else if (!isIoSuccess(env.value)) { /* 业务码 *\/ }
 */
export function prepareExportPayload(options: PrepareExportOptions): PreparedExport {
  const nodes = filterHidden(options.scene, options)
  const metadata = {
    revision: options.snapshot.revision,
    ...(options.snapshot.docHash === undefined ? {} : { docHash: options.snapshot.docHash }),
    includeHidden: options.includeHidden !== false,
    ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion })
  }
  const metadataScene: ExchangeScene = { nodes, metadata }

  if (options.format === 'glb') {
    const built = buildGlb(metadataScene)
    const nodeNames = built.nodeNames.filter((name) => !name.includes('#'))
    const expected: VerifyExpected = {
      nodeNames,
      partCount: built.partCount,
      triCount: built.triCount,
      ...(built.bboxM === null ? {} : { bboxM: built.bboxM }),
      ...(built.bboxMm === null ? {} : { bboxMm: built.bboxMm })
    }
    return {
      request: {
        format: 'glb',
        bytes: built.bytes,
        snapshot: {
          revision: options.snapshot.revision,
          ...(options.snapshot.docHash === undefined ? {} : { docHash: options.snapshot.docHash }),
          nodeNames
        },
        expected,
        includeHidden: options.includeHidden !== false,
        writeManifest: true,
        ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion }),
        ...(options.fileNameBase === undefined ? {} : {})
      },
      summary: {
        format: 'glb',
        fileCount: 1,
        partCount: built.partCount,
        triCount: built.triCount,
        bboxMm: built.bboxMm,
        bboxM: built.bboxM,
        nodeNames
      }
    }
  }

  // STL / OBJ：无层级格式 —— 默认逐部件多文件（STL），合并模式必须显式选择
  const parts: ExportPartFile[] = []
  let totalTri = 0
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  const accumulate = (box: Aabb | null): void => {
    if (!box) return
    minX = Math.min(minX, box[0])
    minY = Math.min(minY, box[1])
    minZ = Math.min(minZ, box[2])
    maxX = Math.max(maxX, box[3])
    maxY = Math.max(maxY, box[4])
    maxZ = Math.max(maxZ, box[5])
  }

  const split = options.format === 'stl' ? options.splitParts !== false : false
  const mergedMeshes: { positions: ArrayLike<number>; indices: ArrayLike<number> }[] = []

  for (const node of nodes) {
    const flat = flattenNodeMeshes(node)
    if (!flat) continue
    totalTri += flat.triCount
    if (split) {
      const written = writeBinaryStl({ positions: flat.positions, indices: flat.indices })
      accumulate(written.bboxMm)
      parts.push({
        name: `${safeName(node.name)}.stl`,
        bytes: written.bytes,
        partId: node.name
      })
    } else {
      mergedMeshes.push({ positions: flat.positions, indices: flat.indices })
    }
  }

  const snapshot = {
    revision: options.snapshot.revision,
    ...(options.snapshot.docHash === undefined ? {} : { docHash: options.snapshot.docHash }),
    nodeNames: nodes.map((node) => node.name)
  }

  if (split) {
    return {
      request: {
        format: 'stl',
        parts,
        snapshot,
        includeHidden: options.includeHidden !== false,
        writeManifest: true,
        ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion })
      },
      summary: {
        format: 'stl',
        fileCount: parts.length,
        partCount: parts.length,
        triCount: totalTri,
        bboxMm: Number.isFinite(minX) ? ([minX, minY, minZ, maxX, maxY, maxZ] as Aabb) : null,
        nodeNames: snapshot.nodeNames
      }
    }
  }

  if (mergedMeshes.length === 0) {
    throw new Error('E_IO_BAD_REQUEST: 场景里没有可导出的网格（所有节点都没有 meshes）')
  }

  const merged =
    options.format === 'stl'
      ? writeMergedBinaryStl(mergedMeshes)
      : (() => {
          const positions: number[] = []
          const indices: number[] = []
          for (const mesh of mergedMeshes) {
            const base = positions.length / 3
            for (let i = 0; i < mesh.positions.length; i += 1) positions.push(mesh.positions[i] as number)
            for (let i = 0; i < mesh.indices.length; i += 1) indices.push(base + (mesh.indices[i] as number))
          }
          const written = writeObj({ positions, indices }, options.fileNameBase ?? 'FastLDA')
          return { bytes: written.bytes, bboxMm: written.bbox as Aabb | null, triCount: written.faceCount }
        })()

  accumulate(merged.bboxMm)
  const bboxMm = Number.isFinite(minX) ? ([minX, minY, minZ, maxX, maxY, maxZ] as Aabb) : null

  return {
    request: {
      format: options.format,
      bytes: merged.bytes,
      snapshot,
      expected: {
        triCount: merged.triCount,
        ...(merged.bboxMm === null ? {} : { bboxMm: merged.bboxMm })
      },
      includeHidden: options.includeHidden !== false,
      writeManifest: true,
      ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion })
    },
    summary: {
      format: options.format,
      fileCount: 1,
      partCount: snapshot.nodeNames.length,
      triCount: merged.triCount,
      bboxMm,
      nodeNames: snapshot.nodeNames
    }
  }
}

/** 便捷：GLB 单文件（最常见路径）。 */
export function serializeSceneToGlb(
  scene: ExchangeScene,
  options: Omit<PrepareExportOptions, 'scene' | 'format'>
): PreparedExport {
  return prepareExportPayload({ ...options, scene, format: 'glb' })
}

/** 便捷：STL 逐部件多文件（05 §4.2 第 2 条的默认形态）。 */
export function serializeSceneToStlParts(
  scene: ExchangeScene,
  options: Omit<PrepareExportOptions, 'scene' | 'format' | 'splitParts'>
): PreparedExport {
  return prepareExportPayload({ ...options, scene, format: 'stl', splitParts: true })
}

/** 便捷：OBJ 合并单文件（可选出口）。 */
export function serializeSceneToObj(
  scene: ExchangeScene,
  options: Omit<PrepareExportOptions, 'scene' | 'format' | 'splitParts'>
): PreparedExport {
  return prepareExportPayload({ ...options, scene, format: 'obj', splitParts: false })
}

/** 只算摘要、不产字节（界面做"导出前预览/体积提示"用）。 */
export function summarizeScene(scene: ExchangeScene): {
  partCount: number
  triCount: number
  nodeNames: string[]
} {
  let triCount = 0
  const nodeNames: string[] = []
  for (const node of scene.nodes) {
    if (!node.meshes || node.meshes.length === 0) continue
    nodeNames.push(node.name)
    for (const mesh of node.meshes) {
      triCount += (mesh.indices ? mesh.indices.length : mesh.positions.length) / 3
    }
  }
  return { partCount: nodeNames.length, triCount, nodeNames }
}
