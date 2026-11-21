/**
 * packages/io — 交换与校验领域的公共类型（纯逻辑，无 Electron / React / DOM / node 内置依赖）。
 *
 * 依据调研报告 05《交换校验》§5.1 §5.5 与 01《核心契约》§5.3：
 * - 文档内部单位恒为 mm、角度 deg、轴向 +X 前 / +Y 右 / +Z 上（右手系）。
 * - `frame.rotationDeg = [rx, ry, rz]`，旋转矩阵 R = Rz·Ry·Rx（01 决策 D3）。
 * - 单位与轴向的换算只允许发生在本包的 `units.ts`（05 §5.5 第 3 条、01 决策 D14）。
 */

export type Vec3 = [number, number, number];

/** 行主序 3×3 矩阵：m[0..2] 为第一行。 */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** 4×4 列主序矩阵（glTF `node.matrix` 的存储顺序），用于导出边界。 */
export type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** 刚体变换：worldPoint = r * localPoint + t。 */
export interface RigidTransform {
  r: Mat3;
  t: Vec3;
}

export interface FrameView {
  position: Vec3;
  rotationDeg: Vec3;
  scale?: Vec3;
}

/**
 * 锚点的规范化视图。
 * 05 §5.5 第 5 条：资产 `anchors` 允许 `Record<string, Vec3>`（01 口径）与
 * `Record<string, {position, direction?, role?}>`（02/05 口径）两种形式，
 * 本包统一读成这一种结构，数据不丢。
 */
export interface AnchorView {
  position: Vec3;
  direction?: Vec3;
  role?: string;
}

export interface MountIntentView {
  parentAnchor?: string;
  ownAnchor?: string;
  mode?: 'free' | 'anchored';
  toleranceMm?: number;
  unbound?: boolean;
}

/** 部件（文档 `components` 的规范化只读视图）。 */
export interface ComponentView {
  id: string;
  type: string;
  role?: string;
  name: string;
  parentId: string | null;
  order: number;
  frame: FrameView;
  params: Record<string, unknown>;
  /** 部件自带锚点（02/05 口径）；资产锚点在使用时合并，部件优先。 */
  anchors: Record<string, AnchorView>;
  assetId?: string;
  /** 05 §5.1 的 `bound`；缺省时按 mount.unbound 与 anchors.mount 是否存在推断。 */
  bound: boolean;
  mount?: MountIntentView;
  visible?: boolean;
  tags?: string[];
}

export interface AssetMeasureView {
  bboxAabbMm?: number[];
  tipPathRadiusMm?: number;
  triCount?: number;
  watertight?: boolean;
  volumeMm3?: number;
  /** 02 §5.5 第 7 条四档：exact / sum-of-bodies / hull / unavailable */
  volumeQuality?: string;
  nonManifoldEdgeCount?: number;
  degenerateTriangleCount?: number;
  boundaryEdges?: number;
  /** 02 的资产轴系声明（可缺省） */
  upAxis?: string;
}

export interface AssetLicenseView {
  name?: string;
  spdx?: string;
  author?: string;
  url?: string;
  status?: string;
  redistributable?: boolean;
  recordedAt?: string;
}

/** 资产（文档 `assets` 的规范化只读视图）。 */
export interface AssetView {
  id: string;
  category?: string;
  units?: string;
  originPolicy?: string;
  anchors: Record<string, AnchorView>;
  measure?: AssetMeasureView;
  license?: AssetLicenseView;
  /** 内容哈希（01 的 contentHash / 05 的 assetHash 两种写法都接受）。 */
  contentHash?: string;
}

/** 设计文档快照的规范化只读视图（导出/校验的唯一输入）。 */
export interface DesignSnapshot {
  schema: string;
  schemaVersion: number;
  revision: number;
  documentId: string;
  units: { length: string; angle: string };
  axes: Record<string, string>;
  meta: { name: string; appVersion?: string; createdAtMs?: number; description?: string };
  components: ComponentView[];
  assets: AssetView[];
  airfoils: Record<string, unknown>;
  relations: unknown[];
  links: unknown[];
  rootOrder: string[];
  /** 若文档自带 docHash，则原样保留，用于 CHK-VER-01。 */
  docHash?: string;
}

/** 由几何层（02/07）提供的单个部件的导出/校验几何，内部设计坐标系（mm、Z-up）。 */
export interface PartGeometry {
  componentId: string;
  /** 顶点坐标（mm，Z-up，+X 前）。 */
  positions: Float64Array | number[];
  /** 三角面索引（每 3 个一组）；缺省时按顶点顺序每 3 个一组解释。 */
  indices?: Uint32Array | number[];
  /** 可选的网格度量覆盖（否则用资产 measure 或按顶点重算包围盒）。 */
  measure?: AssetMeasureView;
}

export type Severity = 'error' | 'warning' | 'info';
export type EvidenceLevel = 'geometric-verified' | 'geometric-approximate' | 'degraded' | 'skipped';

export interface CheckResult {
  ruleId: string;
  severity: Severity;
  targetIds: string[];
  paramKey: string | null;
  helpAnchor: string;
  message: string;
  /** 无测量值时为 null（03 §5.12 第 3 条：界面显示“未计算”而不是 0）。 */
  measured: Record<string, number | string | boolean | null> | null;
  unit?: string;
  suggestion?: string;
  evidenceLevel: EvidenceLevel;
  thresholdNote?: string;
}

export interface ValidateReport {
  schema: 'fastlda.validate-report/v1';
  generatedAt: string;
  snapshot: { revision: number; docHash: string; assetHashes: string[] };
  profile: string;
  profileProvenance: string;
  /** 阈值来源声明（05 §5.6.3 末段，必须随报告出现）。 */
  disclaimer: string;
  summary: { error: number; warning: number; info: number; skipped: number; passed: number };
  results: CheckResult[];
  timing: { totalMs: number; stageMs: Record<string, number> };
}

export type CheckName = 'unit' | 'range' | 'overlap' | 'disc_gap' | 'duct_gap' | 'ground';
export type ValidateLevel = 'quick' | 'commit' | 'deep';

export interface ValidateInput {
  /** 设计文档（对象形式；也接受 JSON 文本由调用方先解析）。 */
  document: unknown;
  /** 覆盖文档自带的 revision（导出/校验快照版本）。 */
  revision?: number;
  level?: ValidateLevel;
  checks?: CheckName[];
  profile?: string;
  /** 几何层提供的部件几何；缺省时退化为资产 measure / 参数包围盒。 */
  parts?: PartGeometry[];
  /** 导出前的期望包围盒（mm，世界系），用于导出回读比对。 */
  expectedBBoxMm?: number[] | null;
  generatedAt?: string;
}

// ───────────────────────── 导出 / 导入 ─────────────────────────

export interface ExportPartInput {
  componentId: string;
  /** 局部几何（mm、Z-up、部件自身原点）。 */
  positions: number[];
  indices: number[];
}

export interface GltfExportOptions {
  /** 必须为 'y-up'（glTF 2.0 约定）；为其它值即 E_INVALID_UNIT。 */
  axis?: 'y-up';
  /** 必须为 'm'（glTF 2.0 约定）。 */
  lengthUnit?: 'm';
  generator?: string;
  appVersion?: string;
  includeHidden?: boolean;
  docHash?: string;
  revision?: number;
  name?: string;
}

export interface GlbExportResult {
  bytes: Uint8Array;
  sha256: string;
  bytesLength: number;
  nodeNames: string[];
  bboxMm: number[];
  triCount: number;
  /** GLB JSON chunk 规范化后的 sha256（黄金样例结构指纹，05 §6.4）。 */
  jsonChunkSha256: string;
}

export interface GlbImportResult {
  ok: true;
  /** 每个节点的设计坐标系（mm、Z-up）世界包围盒。 */
  parts: { nodeName: string; bboxMm: number[]; triCount: number }[];
  bboxMm: number[];
  triCount: number;
  nodeNames: string[];
  generator?: string;
}

export interface StlPartInput {
  componentId: string;
  positions: number[];
  indices: number[];
}

export interface StlExportResult {
  files: { componentId: string; fileName: string; bytes: Uint8Array; sha256: string; triCount: number }[];
  manifest: ExportManifest;
  manifestBytes: Uint8Array;
  manifestSha256: string;
}

export interface ExportManifestPart {
  componentId: string;
  fileName: string;
  parentId: string | null;
  /** 世界变换（设计坐标系）：r 行主序 9 元 + t 3 元。 */
  world: { r: number[]; t: number[] };
  bboxMm: number[];
  triCount: number;
  bytes: number;
  sha256: string;
}

export interface ExportManifest {
  schema: 'fastlda.export-manifest/v1';
  generatedAt: string;
  format: 'stl' | 'glb';
  sourceUnit: string;
  axis: 'z-up';
  includeHidden: boolean;
  snapshotRevision: number;
  snapshotDocHash: string;
  appVersion?: string;
  parts: ExportManifestPart[];
  /** 未绑定安装点/未校准转轴的部件编号（05 §5.5 第 2、4 条）。 */
  unboundComponentIds: string[];
  disclaimer: string;
}

export interface ImportModelResult {
  format: 'glb' | 'stl' | 'obj' | 'unknown';
  bboxMm: number[];
  triCount: number;
  /** 尺寸比命中常见单位阶跃时给出建议系数（不自动套用，05 CHK-UNIT-02）。 */
  suggestedScale?: number;
  suggestedUnit?: string;
  nodeNames: string[];
  /** 格式级问题（CHK-FILE-01/02），存在即拒绝入库。 */
  problems: CheckResult[];
}

// ───────────────────────── 项目文件 / 项目包 ─────────────────────────

export interface ParseDocumentResult {
  ok: boolean;
  /** 规范化后的文档对象（未知字段原样保留）。 */
  document?: Record<string, unknown>;
  /** 结构化错误码（E_SCHEMA / E_SCHEMA_TOO_NEW）。 */
  error?: { code: string; message: string; refs?: Record<string, string> };
  /** 只读打开（schemaVersion 高于当前程序），05 CHK-VER-03。 */
  readOnly?: boolean;
  docHash?: string;
  migratedFrom?: number;
}

export interface ProjectPackageFile {
  path: string;
  bytes: Uint8Array;
}

export interface ProjectPackageInput {
  /** 设计文档对象（含未知字段，原样写入 design.json）。 */
  document: Record<string, unknown>;
  /** 资产文件（路径相对包根，如 `assets/ast_x.glb`）。 */
  assets?: ProjectPackageFile[];
  thumbnails?: ProjectPackageFile[];
  licenses?: ProjectPackageFile[];
  appVersion?: string;
  /** 用户勾选“对外分享”时，redistributable=false 的资产阻断（CHK-LIC-01）。 */
  forSharing?: boolean;
  generatedAt?: string;
}

export interface ProjectPackageResult {
  bytes: Uint8Array;
  manifest: ProjectPackageManifest;
  manifestSha256: string;
  /** 打包前校验产生的告警（许可告警等）。 */
  warnings: CheckResult[];
}

export interface ProjectPackageManifestEntry {
  path: string;
  bytes: number;
  sha256: string;
}

export interface ProjectPackageManifest {
  schema: 'fastlda.project/v1';
  appVersion?: string;
  schemaVersion: number;
  docHash: string;
  revision: number;
  generatedAt: string;
  fileList: ProjectPackageManifestEntry[];
  assetLicenses: {
    assetId: string;
    name?: string;
    spdx?: string;
    status?: string;
    redistributable?: boolean;
  }[];
  /** 显式声明项目包内不含任何密钥/服务配置（05 §5.7 B）。 */
  secretsIncluded: false;
  disclaimer: string;
}

export interface OpenPackageResult {
  ok: boolean;
  manifest?: ProjectPackageManifest;
  document?: Record<string, unknown>;
  files: ProjectPackageFile[];
  errors: CheckResult[];
  readOnly?: boolean;
}

// ───────────────────────── 原子写盘（由主进程注入 port） ─────────────────────────

export interface FileStatInfo {
  size: number;
  mtimeMs: number;
}

/**
 * 内核唯一允许的文件系统接口（06 §4.1 R-B：内核零 I/O、零环境全局，全部经 port 注入）。
 * 具体实现只在 `apps/desktop/src/main/io/nodeFsPort.ts`。
 */
export interface FileSystemPort {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<FileStatInfo | null>;
  mkdirp(path: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
}

export interface IoClock {
  now(): number;
  uuid(): string;
}

/** 导出/保存失败原因码（05 §5.4 / §5.7 A 第 8 条）。 */
export type IoErrorCode =
  | 'E_DISK_FULL'
  | 'E_ACCESS_DENIED'
  | 'E_FILE_BUSY'
  | 'E_VALIDATE_FAILED'
  | 'E_SNAPSHOT_STALE'
  | 'E_ASSET_CHANGED'
  | 'E_OOM'
  | 'E_INVALID_UNIT'
  | 'E_ZIP_LIMIT'
  | 'E_EXPORT_FAILED';

export interface IoFailure {
  ok: false;
  code: IoErrorCode;
  message: string;
  helpAnchor: string;
  cause?: string;
}

export interface IoSuccess<T> {
  ok: true;
  value: T;
}

export type IoResult<T> = IoSuccess<T> | IoFailure;

export interface AtomicWriteOptions {
  /** 目标文件的绝对路径（不含临时后缀）。 */
  targetPath: string;
  data: Uint8Array;
  /** 提交前回读校验；抛错或返回失败即中止并删除临时文件。 */
  verify?: (bytes: Uint8Array, targetPath: string) => Promise<IoResult<void>> | IoResult<void>;
  /** 同目录旁车文件（如 STL 清单）；与主文件同批次提交。 */
  siblings?: { targetPath: string; data: Uint8Array }[];
  /** 覆盖已有文件；默认 true。false 时目标存在即失败。 */
  overwrite?: boolean;
}

export interface AtomicWriteReceipt {
  targetPath: string;
  sha256: string;
  bytes: number;
  tempCleaned: boolean;
  siblings: { targetPath: string; sha256: string; bytes: number }[];
}
