/**
 * 几何检查端口（界面 ← 交换校验）。
 *
 * 实现直接复用 `@fastlda/io` 的 `validateDesign`（37 条 CHK 规则 + 51 条登记表，纯函数、零 I/O）。
 *
 * 路线选择（交换校验 2026 的建议）：**全走纯函数**，不混用 `fastlda:io.validateDesign` 通道。
 * 理由：界面手上就有同一份 `buildScene(document)` 几何，纯函数最快且零 IPC；代价是
 * `CHK-VER-01`（文档指纹）会显式 `skipped`——因为没注入 `docHashOf`，这是**设计如此**，
 * 不是缺漏。全走一条路线保证"同一设计只有一份报告"。
 *
 * 界面侧只做四件事，**不重排字段语义**（03 §5.12）：
 * 1. 提供 `context.metrics`（局部系 AABB / 三角面数 / 桨尖半径）——规则只消费测量值、
 *    绝不自己猜；缺字段的规则会显式 `skipped`，界面显示「未计算」而不是 0；
 * 2. 把 `ValidateResultItem` 映射成 `CheckIssueLike`（`measured` 无数值时给 `null`）；
 * 3. 帮助锚点**一律来自 `checker.registry`**（界面不硬编码，A-32）；
 * 4. 报告版本绑定当前 `revision`。
 */

import {
  registryEntries,
  validateDesign,
  type DesignSnapshotInput,
  type PartMetrics,
  type ValidateResultItem
} from '@fastlda/io'
import { math } from '@fastlda/ui'
import { buildScene, type CheckIssueLike, type CheckPort, type CheckReportLike, type DocumentLike, type ScenePart, type Severity } from '@fastlda/ui'

function toMeasured(item: ValidateResultItem): CheckIssueLike['measured'] {
  const measured = item.measured
  if (!measured) return null
  for (const [name, value] of Object.entries(measured)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return item.unit === undefined ? { name, value } : { name, value, unit: item.unit }
    }
  }
  return null
}

function toIssue(item: ValidateResultItem): CheckIssueLike {
  return {
    ruleId: item.ruleId,
    severity: item.severity as Severity,
    targetIds: [...item.targetIds],
    paramKey: item.paramKey,
    helpAnchor: item.helpAnchor,
    message: item.message,
    measured: toMeasured(item),
    evidenceLevel: item.evidenceLevel,
  }
}

/**
 * 部件测量值（`PartMetrics` 的子集）。
 *
 * **只能提供界面真有的量**，不是的都留空——规则会把缺失项显式降级，这比编造数字安全：
 * - `bboxAabbMm`：**部件局部系** 6 元组。做法是把世界顶点用世界变换的逆映射回去；
 *   绝不把"拍平导出用的世界盒"塞进来（那会让 `CHK-BBOX-00` 报"变换约定不一致"的假警告）。
 * - `triCount` / `vertexCount`：面片扇形三角化的真实计数。
 * - `tipPathRadiusMm`：仅旋转类（`rotor`），取桨盘半径（与视口显示同源）。
 * - `watertight` / `volumeMm3` / `volumeQuality` / `nonManifoldEdgeCount` /
 *   `degenerateTriangleCount` / `spinAxis` / `anchors`：界面不计算 → 不传（对应规则降级）。
 */
function metricsOfPart(part: ScenePart): PartMetrics | null {
  const inv = math.invertTransform(part.transform)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  let triCount = 0
  let vertexCount = 0
  for (const face of part.faces) {
    const points = face.points
    if (points.length < 3) continue
    triCount += points.length - 2
    vertexCount += points.length
    for (const p of points) {
      const local = math.transformPoint(inv, p)
      if (local[0] < minX) minX = local[0]
      if (local[1] < minY) minY = local[1]
      if (local[2] < minZ) minZ = local[2]
      if (local[0] > maxX) maxX = local[0]
      if (local[1] > maxY) maxY = local[1]
      if (local[2] > maxZ) maxZ = local[2]
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null
  const metrics: PartMetrics = {
    bboxAabbMm: [minX, minY, minZ, maxX, maxY, maxZ],
    triCount,
    vertexCount,
    ...(part.kind === 'rotor' ? { tipPathRadiusMm: part.obb.half[0], spinAxis: [0, 0, 1] as [number, number, number] } : {}),
  }
  return metrics
}

function buildMetrics(document: DocumentLike): Record<string, PartMetrics> {
  const scene = buildScene(document)
  const out: Record<string, PartMetrics> = {}
  for (const part of scene.parts) {
    const metrics = metricsOfPart(part)
    if (metrics) out[part.id] = metrics
  }
  return out
}

/** `CheckPort` 实现：同步、纯函数，可在渲染进程直跑（不需要 IPC）。 */
export function createChecksPort(): CheckPort {
  return {
    run(document: DocumentLike): CheckReportLike {
      const snapshot = {
        document: document as unknown as DesignSnapshotInput['document'],
        revision: document.revision,
      }
      const result = validateDesign(snapshot, {
        context: { currentRevision: document.revision, metrics: buildMetrics(document) },
        level: 'commit',
      })
      const issues = result.report.results.map(toIssue)
      return { revision: result.report.snapshot.revision, issues, ranAtMs: Date.now() }
    },
    registry() {
      const entries = registryEntries() as unknown as {
        ruleId: string
        helpAnchor: string
        defaultSeverity?: Severity
      }[]
      return entries.map((entry) => ({
        ruleId: entry.ruleId,
        helpAnchor: entry.helpAnchor,
        ...(entry.defaultSeverity === undefined ? {} : { defaultSeverity: entry.defaultSeverity }),
      }))
    },
  }
}
