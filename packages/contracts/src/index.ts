/**
 * `@fastlda/contracts` —— FastLDA 跨领域**唯一接口源**（06 §5.1）。
 *
 * 包边界（06 §4.1 R-A / R-B）：
 * - **零运行时依赖**（不用 zod / immer / nanoid：仓库无 node_modules，也不允许内核依赖第三方运行时）；
 * - 禁止 import `electron` / `react` / `react-dom` / `three` / 任何 DOM API；
 * - 禁止 I/O、时钟、随机与环境全局：时间与编号一律经 port 注入。
 *
 * 汇总出口的导出规则（**约定，勿破**）：
 * - 除下面明确标注的那一处例外，全部用**显式命名导出**，避免两处同名常量互相覆盖；
 * - **唯一例外**是 `./validation.js` 的星号转发：它是一族结构校验器与它们的返回类型
 *   （`ParseResult = ParseSuccess | ParseFailure`），整体转发才能保证"新增校验器不会漏掉公共面"。
 *   该模块当前对外只暴露 11 个名字，已核对与显式导出**零重名**：
 *   值 `contractError` / `validateComponent` / `validateDesignDocument` / `isDesignDocument` /
 *   `parseDesignDocumentJson` / `validateDesignCommand` / `validateRelationReferences` /
 *   `validateLinkReferences`；类型 `ParseSuccess` / `ParseFailure` / `ParseResult`。
 *   **禁止再加第二个 `export *`**：一旦出现就可能与显式导出撞名（TS2308），那时必须改成显式列表。
 */

// ───────────── 单位 / 轴向 / glTF（权威定义） ─────────────
export type { LengthUnit, UpAxis, Vec3 } from './units.js';
export {
  AXES,
  M_TO_MM,
  MM_TO_M,
  UNITS,
  UNIT_TO_MM,
  degToRad,
  fromMillimeters,
  gltfYUpToMmZUp,
  isFiniteVec3,
  mmZUpToGltfYUp,
  radToDeg,
  roundTo,
  roundVec3,
  toMillimeters,
  vec3ToMillimeters
} from './units.js';

// ───────────── 稳定编号（D7） ─────────────
// 注意：`IdPrefix` / `WingRole` / `ComponentType` 等类型的**唯一定义处是 `ids.ts`**；
// `design.ts` 只把它们再导出（同一符号的别名），不构成第二份定义。
export type {
  AirfoilId,
  AssetId,
  CommandId,
  ComponentId,
  ComponentType,
  DocumentId,
  EntityPrefix,
  IdFactory,
  IdPrefix,
  LinkId,
  PreviewId,
  RandomIdFactoryOptions,
  RelationId,
  SectionId,
  SequentialIdFactoryOptions,
  TransactionId,
  WingRole
} from './ids.js';
export {
  COMPONENT_ID_PATTERN,
  COMPONENT_ID_PREFIXES,
  ENTITY_ID_PATTERN,
  ID_ALPHABET,
  ULID_LENGTH,
  WING_ROLES,
  createRandomIdFactory,
  createSequentialIdFactory,
  idPrefixOf,
  isComponentType,
  isIdWithPrefix,
  isValidComponentId,
  isValidEntityId,
  nextComponentId
} from './ids.js';

// ───────────── 设计文档（`fastlda.design/v1`） ─────────────
export type {
  Airfoil,
  AirfoilPoint,
  AirfoilSource,
  ArrayRule,
  AssetCalibration,
  CoaxialRule,
  CommandRefs,
  Component,
  ComponentFrame,
  ComponentGeometry,
  ComponentMesh,
  ComponentMount,
  ComponentParams,
  ComponentTreeNode,
  DesignMeta,
  DesignSnapshot,
  FastLDADocument,
  LicenseInfo,
  Link,
  LinkEndpointFromComponent,
  LinkEndpointFromGlobal,
  LinkEndpointTo,
  MirrorRule,
  ParamScalar,
  ParamSource,
  ParamValue,
  PartAsset,
  Relation,
  RelationKind,
  RelationRule,
  TiltRule,
  WingMode,
  WingSection,
  WingSectionsParams,
  WingTemplateParams
} from './design.js';
export {
  COMMAND_SCHEMA,
  DESIGN_SCHEMA,
  DESIGN_SCHEMA_VERSION,
  PROJECT_META_FORMAT_VERSION,
  RECIPE_SCHEMA,
  RELATION_KINDS,
  SESSION_SCHEMA,
  WING_TEMPLATE_ONLY_KEYS,
  createFrame,
  getParamBoolean,
  getParamNumber,
  getParamString,
  getParamVec3,
  isParamScalar
} from './design.js';

// ───────────── 补丁与路径（D4） ─────────────
export type { DesignPatch, JsonPath } from './patch.js';
export {
  deleteAtPath,
  getAtPath,
  hasAtPath,
  pathToPointer,
  pointerToPath,
  setAtPath
} from './patch.js';

// ───────────── 命令 / 事务 / 历史 / 预览（§5.5） ─────────────
export type {
  ApplyOptions,
  ApplyResult,
  CommandBus,
  CommandError,
  CommandResult,
  CommandSource,
  CommandWarning,
  CommitOptions,
  DesignCommand,
  DragHandle,
  ErrorCode,
  GlobalValue,
  HistoryEntry,
  PreviewDiffEntry,
  PreviewSession,
  RevisionConflict,
  ScalePolicy,
  WarningCode
} from './command.js';
export { COMMAND_SOURCES, DEFAULT_ID_PREFIXES } from './command.js';

// ───────────── 错误与警告（§5.6.5） ─────────────
export type { FastLDAErrorOptions } from './errors.js';
export {
  ERROR_CODES,
  ERROR_MESSAGES,
  FastLDAError,
  INVARIANT_ERROR_CODES,
  WARNING_CODES,
  WARNING_MESSAGES,
  errorWithRefs,
  fastldaError,
  isFastLDAError,
  isInvariantErrorCode,
  toCommandError,
  warning
} from './errors.js';

// ───────────── 会话状态（`fastlda.session/v1`，D11） ─────────────
export type { SessionCamera, SessionPanel, TiltDisplayState, UiSessionState } from './session.js';
export {
  DEFAULT_CAMERA,
  applyPersistedSession,
  createDefaultSessionState,
  toPersistedSession
} from './session.js';

// ───────────── 后台任务与版本守卫（§6.7） ─────────────
export type { BackgroundJob, JobKind, JobVerdict } from './job.js';
export { JOB_DISCARD_MESSAGES, JOB_KINDS, judgeJobResult } from './job.js';

// ───────────── 配方与重放（§6.5） ─────────────
export type {
  DesignRecipe,
  RecipeReplayOptions,
  RecipeReplayOutcome,
  RecipeSkippedCommand
} from './recipe.js';
export { RECIPE_SCHEMA_VERSION, isRecipeLike } from './recipe.js';

// ───────────── 结构校验（schema 层，权威实现） ─────────────
// 校验的单一来源在 `validation.ts`；内核的 `checkInvariants` 只做跨字段不变量（I1–I16）。
export * from './validation.js';

// ───────────── 全局补充常量 ─────────────
export {
  AI_CONTEXT_SCHEMA,
  ANGLE_SIGN,
  AUTOSAVE_DEBOUNCE_MS_DEFAULT,
  EPSILON,
  HISTORY_EXPORT_SCHEMA,
  HISTORY_LIMIT_DEFAULT,
  MERGE_WINDOW_MS_DEFAULT,
  PROJECT_ENTRY,
  PROJECT_META_SCHEMA,
  RECOVERY_SNAPSHOT_LIMIT,
  applyMatrix3,
  determinant3,
  gltfTransformMatrix,
  isFiniteNumber,
  nearlyEqual
} from './common.js';

// ───────────── LLM 生成树（短引用，不替代正式设计文档） ─────────────
export {
  DESIGN_TREE_GEN_SCHEMA,
  DESIGN_TREE_GEN_SCHEMA_VERSION
} from './design-tree-gen.js';
export type {
  DesignTreeCompileContext,
  DesignTreeGenFrame,
  DesignTreeGenInput,
  DesignTreeGenNode
} from './design-tree-gen.js';
