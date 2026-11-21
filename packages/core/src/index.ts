/**
 * `@fastlda/core` —— FastLDA 内核（01-核心契约）。
 *
 * 职责边界（06 §4.1 R-A / R-B）：
 * - **零 Electron / 零 React / 零 DOM / 零 I/O**；可被 `node` 直接 import 跑测试；
 * - 唯一的文档写入口是 `createCommandBus(...)` / `applyCommands(...)`；
 * - 时钟与编号全部经参数注入（`now` / `idFactory`），因此同一操作序列可逐字节复现。
 *
 * 分层（对应报告 §4.1 的第 1–4 层）：
 * ```
 * 文档层   document / tree / transform / structural / patches
 * 规则层   invariants / links / relations / wing
 * 内核层   commands/*  →  transaction  →  history / guard
 * 任务层   bus（CommandBus + 拖动三段式）/ replay / persistence
 * ```
 */

// ───────────── 结构化工具（确定性契约的地基） ─────────────
export type { NormalizeOptions } from './structural.js';
export {
  compareStrings,
  deepClone,
  deepEqual,
  definedKeys,
  describeUnknown,
  docHash,
  fnv1a64Hex,
  isPlainObject,
  kernelDocFingerprint,
  normalizeForDiff,
  sortedDefinedKeys,
  stableStringify
} from './structural.js';

// ───────────── 补丁引擎（无 immer 的等价实现） ─────────────
export type { ProduceResult } from './patches.js';
export {
  applyPatches,
  diffValues,
  produce,
  produceWithPatches,
  revertWithPatches
} from './patches.js';

// ───────────── 变换数学（Rz·Ry·Rx） ─────────────
export type { Mat3, WorldTransform } from './transform.js';
export {
  IDENTITY_MAT3,
  addVec3,
  applyMat3,
  axisAngleToEulerDeg,
  axisAngleToMat3,
  composeLocal,
  dotVec3,
  eulerDegToMatrix,
  lengthVec3,
  matrixToEulerDeg,
  multiplyMat3,
  negateVec3,
  normalizeAngle,
  normalizeAngles,
  normalizeVec3,
  roundPosition,
  scaleVec3,
  subVec3,
  transposeMat3
} from './transform.js';

// ───────────── 部件树（扁平表 + parentId 派生） ─────────────
export {
  allComponentIds,
  ancestorIdsOf,
  buildComponentTree,
  childIdsOf,
  compactOrder,
  compareComponents,
  descendantIdsOf,
  getComponent,
  hasChildren,
  hasComponent,
  isDescendantOf,
  listChildren,
  nextOrderIn,
  reconcileRootOrder,
  requireComponent,
  snapshotSubtree,
  subtreeIdsOf,
  topLevelComponents,
  worldPositionOf,
  worldTransformOf,
  wouldCreateCycle
} from './tree.js';

// ───────────── 设计文档（构造与参数命名） ─────────────
export type { CreateDocumentOptions, DocumentDigest } from './document.js';
export {
  DEFAULT_APP_VERSION,
  DEFAULT_PARAM_SOURCE,
  IMMUTABLE_COMPONENT_FIELDS,
  NON_POSITIVE_LENGTH_PARAMS,
  PARAM_NAMESPACE_PREFIXES,
  POSITIVE_LENGTH_PARAMS,
  booleanParam,
  cloneDocument,
  createEmptyDocument,
  digestOf,
  frameAt,
  isEmptyDocument,
  isPositiveLengthParam,
  linkSource,
  manualSource,
  numericParam,
  position,
  ruleSource,
  snapshotOf,
  stringParam
} from './document.js';

// ───────────── 翼型（NACA4 生成 + 许可校验） ─────────────
export type { Naca4Params } from './airfoil.js';
export {
  AIRFOIL_DEFAULT_POINTS,
  AIRFOIL_MAX_POINTS_PER_SIDE,
  AIRFOIL_SOURCES,
  airfoilContentHash,
  assertAirfoilUsable,
  createNaca4Airfoil,
  generateNaca4Airfoil,
  validateAirfoilShape
} from './airfoil.js';

// ───────────── 内置模板 ─────────────
export type { TemplateContext, TemplateId, TemplateInfo } from './template.js';
export {
  QUAD_X_ARM_LENGTH_MM,
  QUAD_X_PROP_DIAMETER_MM,
  TEMPLATE_IDS,
  TEMPLATE_INFOS,
  applyTemplate,
  insertComponent
} from './template.js';

// ───────────── 翼面两模式（D16） ─────────────
export type { DerivedWingSection, WingTemplateScalars } from './wing.js';
export {
  WING_AIRFOIL_KEY,
  WING_MODE_KEY,
  WING_SECTION_KEY,
  WING_SECTIONS_MODE_KEYS,
  assignSectionIds,
  deriveSectionsFromTemplate,
  deriveTemplateScalarsFromSections,
  findSectionIndex,
  materializeTemplateSections,
  readTemplateScalars,
  readWingMode,
  readWingSections,
  requireSection,
  requireSectionsMode,
  requireTemplateMode,
  revertToTemplateMode,
  sectionOrderProblem,
  sortSections,
  stripSectionKeys,
  stripTemplateScalars
} from './wing.js';

// ───────────── 参数链接（安全表达式求值，禁用 eval） ─────────────
export type { ExprScope, LinkEvaluation, LinkResolution } from './links.js';
export {
  ExpressionError,
  evaluateExpression,
  evaluateLink,
  freezeParamAsManual,
  isParamLinked,
  linksControllingParam,
  linksReadingParam,
  readLinkSource,
  removeLinksTouching,
  resolveLinks
} from './links.js';

// ───────────── 布局关系（规则保存，不展开副本） ─────────────
export type { RelationApplyResult } from './relations.js';
export {
  applyAllRelations,
  applyRelation,
  detachMembersFromRelations,
  mirrorPosition,
  mirrorRotationDeg,
  relationsOfMember,
  releaseRelationMembers,
  shareableParamsOf,
  syncInstanceParams
} from './relations.js';

// ───────────── 不变量（I1–I16） ─────────────
export type {
  DocumentValidation,
  InvariantOptions,
  InvariantViolation,
  ScalePolicyPort
} from './invariants.js';
export {
  CONSERVATIVE_SCALE_POLICY,
  assertInvariants,
  checkInvariants,
  childrenOf,
  collectWarnings,
  validateDocument
} from './invariants.js';

// ───────────── 命令注册表（闭合 23 个 type / 报告 20 行） ─────────────
export type {
  AnyCommandSpec,
  CommandContext,
  CommandSpec,
  ComponentClonePayload,
  ComponentCreatePayload,
  ComponentDeletePayload,
  ComponentRenamePayload,
  ComponentReparentPayload,
  ComponentSetFramePayload,
  ComponentSetMountPayload,
  ComponentSetParamPayload,
  DocInitPayload,
  SectionInput,
  SetParamItem,
  WingAddSectionPayload,
  WingRemoveSectionPayload,
  WingSetModePayload,
  WingUpdateSectionPayload
} from './commands/index.js';
export {
  COMMAND_SPECS,
  COMMAND_TYPES,
  COMMAND_TYPES_BY_DOMAIN,
  componentsReferencingAirfoil,
  describeCommand,
  docInitFromTemplate,
  getCommandSpec,
  isKnownCommand
} from './commands/index.js';
export { canInitFromTemplate } from './commands/doc.js';
export { describeRelationRule, mirroredPositionOf } from './commands/relation.js';
export { describeLinkSource } from './commands/link.js';
export { assetIsUsable, componentsUsingAsset } from './commands/asset.js';

// ───────────── 事务（纯函数主入口） ─────────────
export type { NormalizedCommand } from './transaction.js';
export {
  applyCommands,
  assertMutableField,
  checkTransactionInvariants,
  componentIdsFromPatches,
  mergeWarnings,
  normalizeCommands
} from './transaction.js';

// ───────────── 历史栈 ─────────────
export type { HistoryPushOptions } from './history.js';
export { HistoryStack } from './history.js';

// ───────────── 版本守卫与预览 ─────────────
export type { ConflictContext } from './guard.js';
export {
  ChangeLedger,
  PreviewRegistry,
  assertPreviewFresh,
  assertRevision,
  makeConflict,
  previewDiff,
  previewNotFound
} from './guard.js';

// ───────────── 命令总线（唯一写入口） ─────────────
export type { CommandBusOptions, FastLDACommandBus } from './bus.js';
export { createCommandBus } from './bus.js';

// ───────────── 配方重放 ─────────────
export type { ReplayRecipeOptions } from './replay.js';
export {
  createRecipe,
  groupCommandsByTransaction,
  replayErrorOf,
  replayRecipe
} from './replay.js';

// ───────────── 加载 / 迁移 / 序列化（零 I/O） ─────────────
export type { DesignMigration, DocumentLoadResult } from './persistence.js';
export {
  DESIGN_MIGRATIONS,
  checkDesignDocumentShape,
  loadDesignDocument,
  migrateDesignDocument,
  projectMetaFormatVersion,
  serializeDesignDocument
} from './persistence.js';

// ───────────── 后台任务判定（纯函数，供 AI/导出/界面共用） ─────────────
export { JOB_DISCARD_MESSAGES, JOB_KINDS, judgeJobResult } from '@fastlda/contracts';
export type { BackgroundJob, JobKind, JobVerdict } from '@fastlda/contracts';

// ───────────── 错误码清单（权威集合的唯一真相，供宿主/适配层取用） ─────────────
// 其他包**不要手抄**这些名单：手抄错一个就会产生"死分支"或把真缺陷误报成文件损坏。
export {
  ERROR_CODES,
  INVARIANT_ERROR_CODES,
  WARNING_CODES,
  isInvariantErrorCode
} from '@fastlda/contracts';
