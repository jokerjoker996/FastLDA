/**
 * 设计文档与资产类型：**单一 import 点**。
 *
 * 为什么把 `@fastlda/contracts` 的引用集中在一个文件（06 §5.1「唯一接口源」）：
 * 1. 并行开发期 contracts 的导出面会变；改一个文件即可全仓跟随；
 * 2. `packages/io` 其余模块只依赖本文件的类型，内核纯度扫描时边界清楚；
 * 3. 需要"结构容忍读取"的地方（旧文件、外部导入）可以在这里加窄化函数，
 *    而不是在每个检查规则里各写一遍。
 */

import type {
  Airfoil,
  AssetCalibration,
  Component,
  ComponentFrame,
  ComponentMount,
  DesignSnapshot,
  FastLDADocument,
  LicenseInfo,
  Link,
  PartAsset,
  Relation,
  Vec3
} from '@fastlda/contracts'

export type {
  Airfoil,
  AssetCalibration,
  Component,
  ComponentFrame,
  ComponentMount,
  DesignSnapshot,
  FastLDADocument,
  LicenseInfo,
  Link,
  PartAsset,
  Relation,
  Vec3
}

/** 当前程序支持的文档主版本（`schema: fastlda.design/v1` 的 v1）。 */
export const CURRENT_SCHEMA_MAJOR = 1

/** 当前程序支持的文档小版本（`schemaVersion`，迁移链的键）。 */
export const CURRENT_SCHEMA_VERSION = 1

export const DESIGN_SCHEMA_ID = 'fastlda.design/v1'

/** 部件类型全集（与 01 D7 / `contracts/ids.ts` 同源；未知类型只告警，权威判定在 contracts）。 */
export const COMPONENT_TYPES = [
  'asm',
  'body',
  'arm',
  'wing',
  'rot',
  'prop',
  'duct',
  'motor',
  'power',
  'gear',
  'load',
  'tilt',
  'misc'
] as const

/** 旋转类部件：缺 `shaft` 锚点时装配不成立（05 CHK-AXIS-03）。 */
export const ROTATING_TYPES = ['rot', 'prop', 'duct'] as const

/** 文档内部长度单位白名单（CHK-UNIT-00）。 */
export const KNOWN_LENGTH_UNITS = ['mm', 'cm', 'm', 'in'] as const

/**
 * 锚点：兼容两种落盘形态。
 * - 01 的 `PartAsset.anchors` 是 `Record<string, Vec3>`（保守、简单）；
 * - 05 / 02 需要 `{position, direction, role}`（转轴语义必需）。
 * 本领域两者都读，写入时按 05 的对象形式（见 `normalizeAnchors`），**不丢数据**。
 */
export type AnchorValue = Vec3 | { position: Vec3; direction?: Vec3; role?: string }

export type AnchorMap = Record<string, AnchorValue>

export interface NormalizedAnchor {
  position: Vec3
  direction?: Vec3
  role?: string
}

/** 归一化后的锚点表（检查规则只认这一种形态）。 */
export type NormalizedAnchors = Record<string, NormalizedAnchor>

/**
 * 部件几何测量结果（02 `geometry.measure()` 的输出子集）。
 *
 * **本领域不自己算几何**：所有包围盒/体积/桨尖半径都由 02 提供，
 * 这里只声明"我消费哪些字段"。缺失字段时对应规则降级为 `skipped`/`degraded`，
 * 并在报告里写明原因（05 §5.2 `evidenceLevel`）——**绝不静默通过**。
 */
export interface PartMetrics {
  /** 局部系 AABB（mm，`[minX,minY,minZ,maxX,maxY,maxZ]`） */
  bboxAabbMm?: readonly [number, number, number, number, number, number]
  /**
   * 世界系 AABB（mm）：**只有调用方传了 frame 才有值，否则为 null**（02 明确"不猜"）。
   * 本领域用它做一次"变换约定自检"：我用文档 frame 推出的世界 AABB 必须**包含**它。
   */
  bboxWorldAabbMm?: readonly [number, number, number, number, number, number] | null
  /** 桨尖轨迹半径（mm）；旋翼/螺旋桨必填，其余为 null/缺省 */
  tipPathRadiusMm?: number
  /**
   * 涵道内半径（mm）：**只有 duct 有值，其余为 null**（02 的输出口径）。
   * 缺失/为 null 时 `CHK-DUCT-01` 必须降级为"未计算"，不得用 `params` 猜。
   */
  innerRadiusMm?: number | null
  /** 三角面数 */
  triCount?: number
  /** 顶点数 */
  vertexCount?: number
  /** 网格是否闭合（决定穿插检查证据级别） */
  watertight?: boolean
  /** 体积（mm³）；非闭合输入时 02 给 `null`（不是 0） */
  volumeMm3?: number | null
  /**
   * 体积可信度（05 §5.5 第 7 条）：
   * `exact` 单一闭合体 / `sum-of-bodies` 复合体求和 / `hull` 凸包兜底 / `unavailable` 片体。
   * 注：02 目前只产出 `exact | sum-of-bodies | unavailable`；`hull` 保留给将来其它来源，
   * 本领域对它的处理是"只可用于排除"（05 §5.6.4）。
   */
  volumeQuality?: 'exact' | 'sum-of-bodies' | 'hull' | 'unavailable'
  /** 非流形边数（02 提供；>0 与 `watertight=false` 同源，用作 `measured` 细节） */
  nonManifoldEdgeCount?: number
  /** 边界边数（02 实测值；>0 即网格有开口） */
  boundaryEdgeCount?: number
  /** 绕序不一致的三角形数（02 实测值；>0 时法向/体积判定不可靠，但**不影响**包围盒） */
  inconsistentWindingCount?: number
  /** 亏格（实心体 = 0，涵道实心环 = 1）；供报告与深检参考 */
  genus?: number
  /** 退化三角形数（面积为 0/极小）；全退化即 `CHK-BBOX-01` 错误 */
  degenerateTriangleCount?: number
  /** 转轴方向（部件局部系单位向量）；**只认声明值，禁止从网格反推**（05 §5.5 第 2 条） */
  spinAxis?: Vec3
  /** 部件几何自带的锚点（优先于资产锚点）；02 的形态是 `{position,direction,role}` */
  anchors?: AnchorMap
  /** 用户导入资产的实际字节哈希（用于 CHK-VER-02 比对；口径 `sha256:<hex>`） */
  contentHash?: string
}

/** 一次校验/导出所针对的**不可变快照**（05 §5.4.1 第 ① 条）。 */
export interface DesignSnapshotInput {
  document: FastLDADocument
  revision: number
}

/** 校验上下文：由调用方（主进程/界面）提供，纯逻辑层不自己取。 */
export interface ValidationContext {
  /** 当前设计版本；省略时取快照 revision；与快照不同即 CHK-VER-00 */
  currentRevision?: number
  /** 部件测量结果（02 输出）；缺失即降级 */
  metrics?: Record<string, PartMetrics>
  /** 资产字节哈希（用于 CHK-VER-02）；缺失即跳过 */
  assetHashes?: Record<string, string>
  /** 期望文档哈希（用于 CHK-VER-01）；缺失即跳过 */
  expectedDocHash?: string
  /**
   * 文档指纹函数：由调用方注入 `@fastlda/core` 的 `docHash`（`fnv1a64Hex`，非加密）。
   *
   * **未注入时 CHK-VER-01 显式 `skipped`，绝不拿本领域的 `sha256` 去比 core 的指纹**——
   * 两者算法与语义都不同（核心契约 2026 明确），混比会产出必然失败的假错误。
   */
  docHashOf?: (document: unknown) => string
  /** 规则包名（报告里显示来源，05 §5.6.3 阈值来源声明） */
  profileName?: string
  /** 地面高度（mm，默认 0） */
  groundZMm?: number
  /** 是否处于"对外分享"打包流程（CHK-LIC-01 从 ⚠ 升级为 ✖） */
  shareable?: boolean
}
