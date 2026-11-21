/**
 * 渲染侧导出序列化（05 §6.4 / 06 §5.4 R-F 的"上一步"）。
 *
 * 分工：
 * - **几何**来自 `@fastlda/ui` 的 `buildScene(document)` —— 与视口显示的是同一份
 *   （参数 → 几何只有一条路径，01 决策 D15）；
 * - **序列化 + 期望值**交给 `@fastlda/io` 的 `prepareExportPayload` —— 它产出可直接投给
 *   `fastlda:io.exportBinary` 的完整请求（含 `bytes`、`snapshot`、`expected`），
 *   主进程据此做语义级回读校验（AC-25 双重变换 / bbox / 节点名集合 / partCount / triCount）。
 *
 * 为什么界面只负责"顶点"这一层：主进程不得持有几何管线（R-E），渲染进程不得写盘（R-F），
 * 所以 `prepareExportPayload` 的输入必须是**已经算好的网格**。这里不做单位/轴系换算
 * （换算只在 io 的 `unitAxes.ts` 发生一次），也不重复 io 的校验逻辑。
 */

import {
  prepareExportPayload,
  type ExchangeMesh,
  type ExchangeNode,
  type ExchangeScene,
  type PreparedExport,
} from '@fastlda/io'
import { buildScene, type DocumentLike, type ScenePart } from '@fastlda/ui'

export interface GlbPrepareOptions {
  /** 是否包含隐藏部件（`H` 只是视图状态，默认 true，05 §5.3 / A-10）。 */
  includeHidden: boolean
  /** `includeHidden:false` 时被排除的部件编号（界面把 `hiddenIds` 放这里）。 */
  hiddenIds?: readonly string[]
  appVersion?: string
  /** 对话框默认文件名（不含目录）。 */
  fileNameBase?: string
}

/** 一个部件的三角网格（**世界坐标 mm、Z-up**，已扇形三角化）。 */
function meshesOfPart(part: ScenePart): ExchangeMesh[] {
  const positions: number[] = []
  const indices: number[] = []
  let vertexBase = 0
  for (const face of part.faces) {
    const points = face.points
    if (points.length < 3) continue
    for (const p of points) positions.push(p[0], p[1], p[2])
    // 面片本身是凸的（长方体面 / 桨盘 / 翼面四边形），扇形三角化即可
    for (let i = 1; i + 1 < points.length; i += 1) {
      indices.push(vertexBase, vertexBase + i, vertexBase + i + 1)
    }
    vertexBase += points.length
  }
  return indices.length >= 3 ? [{ positions, indices }] : []
}

/** 文档 → 渲染侧场景（节点名 = 部件编号，AC-01 的语义断言靠它）。 */
export function buildExchangeScene(document: DocumentLike, includeHidden: boolean): ExchangeScene {
  const scene = buildScene(document)
  const nodes: ExchangeNode[] = []
  for (const part of scene.parts) {
    const meshes = meshesOfPart(part)
    if (meshes.length === 0) continue
    nodes.push({
      name: part.id,
      meshes,
      extras: { fastldaType: part.type, fastldaName: part.name },
    })
  }
  return {
    nodes,
    generator: 'FastLDA.ui/glb',
    metadata: { revision: document.revision, documentName: document.meta.name, includeHidden },
  }
}

/**
 * 文档 → 可直接投给 `io.exportBinary` 的 GLB 请求。
 *
 * **已知简化**：节点拍平（每个部件一个顶层节点），顶点写**世界坐标**、节点不带
 * `positionMm`/`rotationDeg`。交换校验的两种来源都支持（世界坐标，或局部顶点 + 节点变换），
 * 这里刻意选世界坐标：`expected.bboxMm` 由局部顶点 × 节点变换推出，一旦这边多做或少做
 * 一次变换就会命中 `E_IO_READBACK_FAILED`（AC-25 专门抓双重变换），而在宿主里跑不了一次
 * 端到端导出时，选"零变换风险"的那条更稳。
 * 迁移点就在本函数：换成局部顶点（`invertTransform(part.transform)`）+ 填 `positionMm`/
 * `rotationDeg` 即可获得完整层级，主进程校验无需改动。
 */
export function prepareGlbExport(document: DocumentLike, options: GlbPrepareOptions): PreparedExport {
  const scene = buildExchangeScene(document, options.includeHidden)
  return prepareExportPayload({
    scene,
    format: 'glb',
    includeHidden: options.includeHidden,
    ...(options.hiddenIds === undefined ? {} : { hiddenIds: options.hiddenIds }),
    snapshot: { revision: document.revision },
    ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion }),
    fileNameBase: options.fileNameBase ?? (document.meta.name || 'fastlda-export'),
  })
}

/** 整个设计导出为一个二进制 STL，包含布尔结果网格。 */
export function prepareStlExport(document: DocumentLike, options: GlbPrepareOptions): PreparedExport {
  const scene = buildExchangeScene(document, options.includeHidden)
  return prepareExportPayload({
    scene,
    format: 'stl',
    splitParts: false,
    includeHidden: options.includeHidden,
    ...(options.hiddenIds === undefined ? {} : { hiddenIds: options.hiddenIds }),
    snapshot: { revision: document.revision },
    ...(options.appVersion === undefined ? {} : { appVersion: options.appVersion }),
    fileNameBase: options.fileNameBase ?? (document.meta.name || 'fastlda-export'),
  })
}
