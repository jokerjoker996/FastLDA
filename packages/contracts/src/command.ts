/**
 * 命令与事务契约（`fastlda.command/v1`）。
 *
 * 三层命名空间**不得混用**（01 §5.6.1）：
 * 1. 命令 `type` = `<域>.<动作>`：`doc.*` / `component.*` / `relation.*` / `link.*` / `asset.*` /
 *    `wing.*` / `airfoil.*`。命令里出现 `design.` 前缀即为 `E_UNKNOWN_COMMAND`。
 * 2. AI 工具名 = `design.*`（`design.get_state`、`design.preview_commands` …），一个工具调用携带 0..N 条命令。
 * 3. 会话层操作（选择 / 隐藏 / 相机 / 撤销重做 / 接受预览）**不是命令**。
 */
import type { ComponentId, IdPrefix, PreviewId, TransactionId } from './ids.js';
import type { CommandRefs, FastLDADocument, ParamScalar } from './design.js';
import type { DesignPatch } from './patch.js';

export type CommandSource = 'user' | 'ai' | 'import' | 'system';

export const COMMAND_SOURCES: readonly CommandSource[] = ['user', 'ai', 'import', 'system'];

/**
 * 命令 = 纯数据：可 JSON 往返、可入库、可给 AI、可重放。
 * `id` / `transactionId` / `createdAtMs` 可省略，由 CommandBus 统一补齐（AI 不该编造 id）。
 */
export interface DesignCommand {
  schema: 'fastlda.command/v1';
  id?: string;
  /** `<域>.<动作>`，必须命中命令注册表。 */
  type: string;
  payload: Record<string, unknown>;
  source: CommandSource;
  /** 生成命令时所见的文档版本（必填）。 */
  baseRevision: number;
  transactionId?: TransactionId;
  createdAtMs?: number;
  /** AI 生成的命令可附意图说明，仅用于界面提示与审计，不参与执行。 */
  rationale?: string;
}

export type ErrorCode =
  | 'E_SCHEMA'
  | 'E_UNKNOWN_COMPONENT'
  | 'E_UNKNOWN_COMMAND'
  | 'E_INVALID_PARAM'
  | 'E_IMMUTABLE_FIELD'
  | 'E_CYCLE'
  | 'E_DANGLING_LINK'
  | 'E_RELATION_MEMBER_MISSING'
  | 'E_INVALID_TRANSACTION'
  | 'E_INVARIANT'
  | 'E_SCALE_NOT_ALLOWED'
  | 'E_SCALE_NOT_UNIFORM'
  | 'E_WING_MODE'
  | 'E_WING_MODE_CONFIRM'
  | 'E_SECTION_ORDER'
  | 'E_AIRFOIL_MISSING'
  | 'E_AIRFOIL_LICENSE'
  | 'E_REVISION_CONFLICT'
  | 'E_PREVIEW_STALE'
  | 'E_PREVIEW_NOT_FOUND'
  | 'E_INTERNAL';

export type WarningCode =
  | 'W_LINK_OVERRIDDEN'
  | 'W_UNBOUND_MOUNT'
  | 'W_ANCHOR_MISMATCH'
  | 'W_GENERATOR_STALE'
  | 'W_NONUNIFORM_REJECTED'
  | 'W_ASSET_LICENSE_MISSING'
  | 'W_AUTOSAVE_FAILED'
  | 'W_RELATION_KEPT_PARTIAL'
  | 'W_TEMPLATE_ONLY_PARAM';

export interface CommandWarning {
  code: WarningCode;
  message: string;
  refs?: CommandRefs;
}

export interface RevisionConflict {
  /** 调用方认为的基准版本。 */
  expectedRevision: number;
  /** 文档真实版本。 */
  currentRevision: number;
  previewId?: PreviewId;
  /** 版本不一致期间发生的改动摘要，供 AI 做最小重读（不返回整份文档）。 */
  changedComponentIds?: ComponentId[];
}

/** 错误一律"可定位 + 可程序化处理"：code 给程序，message 给人，refs 给界面跳转。 */
export interface CommandError {
  code: ErrorCode;
  message: string;
  refs?: CommandRefs;
  /** 仅 E_REVISION_CONFLICT / E_PREVIEW_STALE 携带。 */
  conflict?: RevisionConflict;
}

export interface CommandResult {
  ok: boolean;
  /** 成功后的新版本；失败时等于原版本。 */
  revision: number;
  transactionId?: TransactionId;
  /** 正向补丁（数组路径）。 */
  patches?: DesignPatch[];
  inversePatches?: DesignPatch[];
  affectedIds: ComponentId[];
  warnings: CommandWarning[];
  error?: CommandError;
  /**
   * `clientId → 新编号` 映射（`component.create` 的 `clientId`、`component.clone` 的
   * `` `${originalId}:copy` ``）。界面据此把临时引用换成真实编号，**不必猜测**。
   */
  created?: Record<string, ComponentId>;
}

export interface CommitOptions {
  source: CommandSource;
  /** 如 `拖动 前左旋翼`。 */
  label?: string;
  /** 不传则视为"以当前 revision 为基准"；AI / 后台任务必须显式传。 */
  baseRevision?: number;
  /**
   * 历史合并键（可选）。同一 mergeKey 的相邻事务在 `mergeWindowMs` 内合并为 1 个历史项。
   * 省略 = 永不合并（安全默认）。拖动**不使用** mergeKey，而用 beginDrag/commitOnce 的显式边界。
   */
  mergeKey?: string;
  /** 默认 500ms；由内核决定，UI 不得传私有阈值。 */
  mergeWindowMs?: number;
}

export interface HistoryEntry {
  transactionId: TransactionId;
  label: string;
  source: CommandSource;
  revisionBefore: number;
  revisionAfter: number;
  forwardPatches: DesignPatch[];
  inversePatches: DesignPatch[];
  affectedIds: ComponentId[];
  /** 撤销后恢复到"操作前的选择"（仅内存，不代表 selection 进入设计文档）。 */
  selectionBefore: ComponentId[];
  selectionAfter: ComponentId[];
  mergeKey?: string;
  atMs: number;
}

export interface PreviewDiffEntry {
  componentId: ComponentId;
  path: (string | number)[];
  before: unknown;
  after: unknown;
}

export interface PreviewSession {
  /** `pv_...`。由 CommandBus 签发的不透明句柄，客户端（含 AI）不得构造、不得复用。 */
  id: PreviewId;
  baseRevision: number;
  source: CommandSource;
  label: string;
  /** 预览持有的命令副本（与提交时逐字段一致；applyPreview 重放的就是它）。 */
  commands: DesignCommand[];
  affectedIds: ComponentId[];
  warnings: CommandWarning[];
  /** 字段级差异，由补丁转出，不是第二套真相。 */
  diff: PreviewDiffEntry[];
  /** 生成候选文档；视口渲染的是它，不是正式文档（决策 D13）。 */
  shadowDocument: FastLDADocument;
  createdAtMs: number;
}

/** 拖动三段式：`beginDrag → update* → commitOnce/cancel`，保证"一次拖动 = 一个历史项"。 */
export interface DragHandle {
  readonly label: string;
  /** 只更新 shadow document（正式文档的 revision、历史、自动保存都不变）。 */
  update(commands: DesignCommand[]): CommandResult;
  /** 提交且只提交一次（+1 revision、+1 历史项）。 */
  commitOnce(): CommandResult;
  /** 丢弃拖动：无任何残留。 */
  cancel(): void;
  /** 当前候选文档（视口渲染它）。 */
  shadowDocument(): FastLDADocument;
  readonly active: boolean;
}

export interface CommandBus {
  /** 只读当前已提交文档（对外只读，唯一写入口是本接口）。 */
  document(): FastLDADocument;
  revision(): number;
  /** 会话层选择（D11）：不入历史、不落盘、不写文档。 */
  selection(): ComponentId[];
  setSelection(ids: readonly ComponentId[]): void;
  /** 只生成预览：在 shadow document 上执行，不进历史、不改正式文档（D13）。 */
  preview(commands: DesignCommand[], opts: CommitOptions): PreviewSession | CommandResult;
  /** 正式提交：全或无，产生 1 个 revision 与 1 个历史项。 */
  commit(commands: DesignCommand[], opts: CommitOptions): CommandResult;
  /** 接受预览：必须同时校验 previewId 与期望版本（语义同 HTTP If-Match）。 */
  applyPreview(
    previewId: PreviewId,
    expectedRevision: number,
    opts?: { label?: string },
  ): CommandResult;
  rejectPreview(previewId: PreviewId): CommandResult;
  /** 拖动三段式。 */
  beginDrag(label: string): DragHandle;
  undo(): HistoryEntry | null;
  redo(): HistoryEntry | null;
  canUndo(): boolean;
  canRedo(): boolean;
  history(): readonly HistoryEntry[];
  /** 文档变化订阅（UI 增量重建入口）。返回取消订阅函数。 */
  subscribe(listener: (document: FastLDADocument, meta: CommandResult) => void): () => void;
  /** 只读校验：不写文档、不入历史。 */
  validate(): CommandWarning[];
}

/** 纯函数入口结果（DT1–DT5 的载体，06 §5.2 直接当断言用）。 */
export interface ApplyResult {
  ok: boolean;
  /** 新文档（ok=true 时给出）；入参 doc 保持不变。 */
  document?: FastLDADocument;
  /** = doc.revision + 1。 */
  revision?: number;
  transactionId?: TransactionId;
  patches?: DesignPatch[];
  inversePatches?: DesignPatch[];
  affectedIds?: ComponentId[];
  warnings: CommandWarning[];
  error?: CommandError;
  /** 见 `CommandResult.created`。 */
  created?: Record<string, ComponentId>;
}

export interface ApplyOptions {
  source?: CommandSource;
  /** 显式基准版本（AI / 后台必须给）。 */
  baseRevision?: number;
  /** 是否强制 `baseRevision === doc.revision`（默认 true）。 */
  strictRevision?: boolean;
  transactionId?: TransactionId;
  /** 编号生成器（默认确定性工厂）。 */
  idFactory?: (prefix: string) => string;
  /** 注入时钟（默认 0，保证可复现）。 */
  now?: () => number;
  /** 关闭不变量检查（仅供诊断；生产路径必须开启）。 */
  skipInvariants?: boolean;
  /** 端口：翼面派生函数（07 可替换）；省略则使用 core 的基线线性派生。 */
  deriveWingSections?: (params: Record<string, unknown>) => Record<string, unknown>[];
}

/** 全局变量取值（`doc.globals`）。 */
export type GlobalValue = ParamScalar;

/** 部件类型 → 是否允许 `frame.scale`（I16 的判定输入；02 提供权威清单，缺省按保守规则）。 */
export interface ScalePolicy {
  uniformOnly: boolean;
  allowed: boolean;
}

export const DEFAULT_ID_PREFIXES: readonly IdPrefix[] = [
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
  'misc',
];
