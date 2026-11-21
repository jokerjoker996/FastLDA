/**
 * 翼型（airfoil）子域类型定义
 * ---------------------------------------------------------------------------
 * 归属：07-固定翼与复合布局（本领域独占文件，其他角色不要修改）。
 * 契约来源：`01-核心契约.md` 决策 D17 + 不变量 I12（§5.3 `Airfoil` 接口）。
 * 硬约束：本文件及其同目录模块 **禁止** 依赖 Electron / React / DOM / Node 内置模块，
 *         可在渲染进程与 `node` 直接运行（06-工程交付 §4.1 的纯 TS 门禁）。
 *
 * 单位与轴向约定（01 D2/D3/D14）：
 * - 翼型内部一律 **单位弦长归一化**：前缘 x = 0，后缘 x = 1，y 向上为正，弦长 = 1；
 * - 上下表面点序固定为 **前缘→后缘**（01 §5.3 `upperPts`/`lowerPts`，与 OpenVSP 内部方向一致）；
 * - 翼型本身不含长度单位；把它放到机翼上时由 `chord`（mm）缩放。
 */

/** 二维点：`[x, y]`，单位弦长归一化坐标（x∈[0,1]，y 向上为正）。 */
export type AirfoilPoint = [number, number];

/**
 * 翼型来源。01 §5.3 只列了 `selig | lednicer | naca4 | cst`，
 * 这里补 `vsp`（OpenVSP 专有 `AIRFOIL FILE` 文本格式，07 §2.2）。
 * `cst` 首版不实现，仅占位（07 §1.3）。
 */
export type AirfoilSourceFormat = 'selig' | 'lednicer' | 'vsp' | 'naca4' | 'cst';

/** 许可与署名。01：无 `source` 或无 `license` 的翼型一律拒绝入库（I12 / `E_AIRFOIL_LICENSE`）。 */
export interface AirfoilLicense {
  name: string;
  url?: string;
  attribution?: string;
}

/**
 * 规范翼型几何：`upper`/`lower` 均为 **前缘→后缘**、x 递增、单位弦长。
 * `name` 一律取文件名或用户输入，**不读文件内名称**（07 §2.2 健壮性表）。
 */
export interface AirfoilGeometry {
  name: string;
  upper: AirfoilPoint[];
  lower: AirfoilPoint[];
  metrics: AirfoilMetrics;
}

/** 翼型几何量（全部为几何量，不含任何气动含义，07 §1.4）。 */
export interface AirfoilMetrics {
  /** 最大相对厚度（= 最大 (yUpper - yLower)），弦长为 1 */
  thicknessRatio: number;
  /** 最大厚度所在弦向位置 x（0..1） */
  thicknessAt: number;
  /** 最大弯度（中弧线最大 y） */
  camberRatio: number;
  /** 最大弯度所在弦向位置 x（0..1） */
  camberAt: number;
  /** 上下后缘 y 差（相对弦长）；首版按中点闭合后为 0 */
  teGapRatio: number;
  /** 每面点数（导入后、重采样后） */
  upperPointCount: number;
  lowerPointCount: number;
}

/** 导入诊断信息（07 §2.2：所有"做了什么处理"都要能被复现与展示）。 */
export interface AirfoilOriginInfo {
  /** 源文件格式 */
  format: AirfoilSourceFormat;
  /** 原始文件名（不含路径） */
  filename?: string;
  /** 是否做过单位弦归一化（源坐标不是 0..1 时为 true） */
  normalized: boolean;
  /** 归一化时使用的 x 跨度（源坐标单位） */
  normalizationSpan?: number;
  /** 被跳过的非数字行数（注释、空行、噪声） */
  skippedLines: number;
  /** 被去掉的重复点（同一表面上相邻重复） */
  duplicatePoints: number;
  /** 后缘闭合方式 */
  teClosedBy: 'none' | 'midpoint';
  /** 是否重采样过（超过每面上限） */
  resampled: boolean;
  /** 输入原始点数 */
  inputPointCount: number;
  /** 原始点序摘要（07 §2.2：保留 raw 以备无损回写与问题复现） */
  rawOrder?: 'te_le_te' | 'le_te_upper_lower' | 'counted_blocks' | 'symmetric';
  /** 原始首行（仅作诊断，最多 120 字符） */
  headerLine?: string;
}

/** 问题码：`E_` 阻断导入，`W_` 仅告警（01 §5.6.5 错误码映射沿用其命名风格）。 */
export type AirfoilIssueCode =
  | 'E_AIRFOIL_FORMAT'
  | 'E_AIRFOIL_TOO_FEW_POINTS'
  | 'E_AIRFOIL_MULTI_ELEMENT'
  | 'E_AIRFOIL_LICENSE'
  | 'E_AIRFOIL_SOURCE'
  | 'E_AIRFOIL_POINTS'
  | 'W_AIRFOIL_NORMALIZED'
  | 'W_AIRFOIL_TE_GAP'
  | 'W_AIRFOIL_DUPLICATE_POINTS'
  | 'W_AIRFOIL_SKIPPED_LINES'
  | 'W_AIRFOIL_RESAMPLED'
  | 'W_AIRFOIL_SPARSE'
  | 'W_AIRFOIL_ORDER_FIXED';

export interface AirfoilIssue {
  code: AirfoilIssueCode;
  severity: 'error' | 'warning';
  message: string;
}

/** 导入结果：`ok=false` 时 `error` 必填，`geometry` 缺省。 */
export interface AirfoilImportResult {
  ok: boolean;
  geometry?: AirfoilGeometry;
  origin?: AirfoilOriginInfo;
  issues: AirfoilIssue[];
  /** 原始点集（未归一化、未重排），供无损回写与问题复现 */
  raw?: { upper: AirfoilPoint[]; lower: AirfoilPoint[] };
  error?: { code: AirfoilIssueCode; message: string };
}

/** 导入参数。 */
export interface AirfoilImportOptions {
  /** 文件名（仅用于名称与许可登记；不读文件内容里的名称） */
  filename?: string;
  /** 用户给定名称，优先于文件名 */
  name?: string;
  /** 每面点数上限，超过则重采样（07 §6.3：12–500/面） */
  maxPointsPerSurface?: number;
  /** 每面点数下限（07 §2.2：前缘两侧各 ≥ 3 点） */
  minPointsPerSurface?: number;
  /** 后缘间隙告警阈值（相对弦长，07 §2.2 建议 1%） */
  teGapWarnRatio?: number;
  /** 稀疏告警阈值（07 §5.3：每面 ≥ 12 点） */
  sparseWarnPoints?: number;
  /**
   * 是否对未闭合后缘做中点闭合，默认 `true`。
   * 07 §2.2 的约定是"记录 `teGapRatio`，默认按中点闭合"；置 `false` 时保留原始后缘
   * （仍记录间隙并在超过 `teGapWarnRatio` 时告警），供"无损回写/对比原文件"的场景使用。
   * 该字段为**增量可选**，不传即保持既有行为（不改变公共接口兼容性）。
   */
  closeTrailingEdge?: boolean;
}

/** 已经入库的翼型（`document.airfoils` 的值，01 D17）。 */
export interface AirfoilAssetData {
  id: string;
  name: string;
  source: AirfoilSourceFormat;
  license: AirfoilLicense;
  contentHash: string;
  upperPts: AirfoilPoint[];
  lowerPts: AirfoilPoint[];
  sourceUri?: string;
  generator?: { kind: 'naca4'; m: number; p: number; t: number; code?: string };
  origin?: AirfoilOriginInfo;
}

/** 翼型解析器：机翼几何只通过这个函数取翼型，避免直接依赖存储层。 */
export type AirfoilLookup = (airfoilId: string | undefined) => AirfoilGeometry | undefined;
