/**
 * `@fastlda/io` 公共出口：交换与校验领域（05）的全部纯逻辑 API。
 *
 * 边界（06 §4.1 R-A/R-B/R-F）：
 * - 本包**零 I/O**：不 import `node:fs`/`node:path`/`electron`/`three`，不读时钟/随机；
 * - 写盘只在 `apps/desktop/src/main/io/**`（唯一写盘者）；
 * - 渲染进程可以 import 本包做"序列化 + 校验"，把字节交给主进程写盘。
 */

// ── 错误码 ──
export {
  IO_ERROR_CODES,
  IO_INTERNAL_CODES,
  ioError,
  mapFileSystemError,
  toIoError,
  type IoError,
  type IoErrorCode,
  type IoInternalCode
} from './errors'

// ── 工具（无常驻状态） ──
export { sha256Bytes, sha256Digest, sha256Hex, sha256HexOfParts, isSha256Digest, toHex } from './util/sha256'
export { utf8Decode, utf8Encode, base64Decode, base64Encode, concatBytes, toArrayBuffer } from './util/bytes'
export {
  canonicalJson,
  stableJsonText,
  normalizeForDiff,
  normalizeForDiffText,
  quantizeNumber,
  DIFF_VOLATILE_KEYS
} from './util/canonical-json'
export {
  DEFAULT_ZIP_LIMITS,
  ZIP_LIMIT_ERROR,
  crc32,
  isSafeZipEntryPath,
  looksLikeZip,
  readZip,
  sortedZipEntries,
  writeZip,
  type ZipEntry,
  type ZipEntryInput,
  type ZipReadIssue,
  type ZipReadLimits,
  type ZipReadResult
} from './util/zip'

// ── 数学 ──
export {
  aabbCenter,
  aabbDiagonal,
  aabbFromPoints,
  aabbGap,
  aabbIntersects,
  aabbSize,
  add,
  affineToColumnMajor16,
  angleBetweenDeg,
  applyAffine,
  applyAffineDirection,
  applyMat3,
  clamp,
  composeAffine,
  cross,
  degToRad,
  determinant3,
  distancePointToAabb,
  dot,
  IDENTITY_AFFINE,
  IDENTITY_MAT3,
  isEmptyAabb,
  isPointInsideAabb,
  mergeAabb,
  mulMat3,
  normalizeVec3,
  radToDeg,
  rotationMatrixFromEulerDeg,
  scaleVec,
  sub,
  transformAabb,
  vec3Length,
  type Aabb,
  type Affine,
  type Mat3,
  type Vec3
} from './math/transform'

// ── 设计文档（保存 / 恢复 / 迁移） ──
export {
  CURRENT_SCHEMA_MAJOR,
  CURRENT_SCHEMA_VERSION,
  DESIGN_SCHEMA_ID,
  COMPONENT_TYPES,
  KNOWN_LENGTH_UNITS,
  ROTATING_TYPES,
  type AnchorMap,
  type AnchorValue,
  type Component,
  type DesignSnapshot,
  type DesignSnapshotInput,
  type FastLDADocument,
  type NormalizedAnchor,
  type NormalizedAnchors,
  type PartAsset,
  type PartMetrics,
  type ValidationContext
} from './design/types'
export {
  computeContentHash,
  computeDocHash,
  parseDesign,
  serializeDesign,
  type ParseDesignOptions,
  type ParseDesignOutcome,
  type ParsedDesign,
  type SerializedDesign
} from './design/codec'
export { DEFAULT_MIGRATIONS, cloneJson, migrateDocument, type MigrationResult, type MigrationStep } from './design/migrate'
export {
  asDesignDocument,
  validateDesignDocument,
  type DocumentIssue,
  type DocumentValidateOptions,
  type DocumentValidationResult
} from './design/validate-document'
export {
  COMPONENT_CSV_COLUMNS,
  componentsCsv,
  designTree,
  serializeDesignData,
  type DesignDataFormat,
  type DesignDataOutput
} from './design/data-export'
export {
  DESIGN_TREE_SCHEMA,
  designTreeToDocument,
  normalizeDesignImportText,
  type NormalizedDesignImport
} from './design/tree-import'
export {
  LlmDesignParseError,
  parseLlmDesignText,
  tryParseLlmDesignText,
  type LlmDesignMode,
  type LlmDesignParseOptions,
  type LlmDesignParseResult
} from './design/llm-text'
export {
  DESIGN_TREE_COMPILER_VERSION,
  compileDesignTreeGen,
  type DesignCompileDefault,
  type DesignCompileIssue,
  type DesignTreeCompileResult
} from './design/tree-gen-compiler'
export {
  createDesignTreeGenSchema,
  type GeneratedDesignTreeSchema
} from './design/tree-gen-schema'
export {
  CANDIDATE_ACCEPTANCE_CHECK_GUIDE,
  validateDesignCandidate,
  type CandidateCheckResult,
  type CandidateCheckStatus,
  type CandidateIssue,
  type CandidateMeasurement,
  type CandidateValidationMode,
  type DesignCandidateValidationOptions,
  type DesignCandidateValidationResult
} from './design/candidate-validation'
export {
  PARAMETRIC_EDIT_SCHEMA,
  compileParametricEdit,
  inspectParametricCandidate,
  type ParametricCandidateReport,
  type ParametricEditInput,
  type ParametricEditStatus,
  type ParametricSetParamItem
} from './design/parametric-edit'
export {
  GEOMETRY_METRICS,
  GEOMETRY_SPACES,
  MODELING_CONTEXT_INCLUDES,
  MODELING_SCOPES,
  buildAvailableRules,
  getModelingContext,
  measureGeometry,
  type AabbProjection,
  type AirfoilProjection,
  type AvailableRuleProjection,
  type GeometryMeasureInput,
  type GeometryMeasureResult,
  type GeometryMetric,
  type GeometryPartMeasurement,
  type GeometrySpace,
  type ModelingContextInclude,
  type ModelingContextInput,
  type ModelingContextResult,
  type ModelingPartProjection,
  type ModelingScope,
  type ModelingTargetInput,
  type ProjectionNotice,
  type ReadonlySessionState,
  type TemplateProjection,
  type ValidationProjection,
  type WorldFrameProjection
} from './design/modeling-readonly'

// ── 交换格式 ──
export {
  DESIGN_LENGTH_UNIT,
  GLTF_LENGTH_UNIT,
  SUSPECTED_UNIT_RATIOS,
  designRotationToGltf,
  detectUnitRatio,
  gltfRotationToDesign,
  gltfYUpToMmZUp,
  mmZUpToGltfYUp,
  positionDesignToGltf,
  positionGltfToDesign,
  quatFromMat3,
  quatToMat3,
  UNIT_TO_MM,
  type LengthUnit,
  type Quat,
  type UnitRatioSuggestion
} from './exchange/unitAxes'
export {
  GLB_MAGIC,
  GLB_VERSION,
  buildGlb,
  glbJsonChunkText,
  parseGlb,
  summarizeGltf,
  type ExchangeMesh,
  type ExchangeMetadata,
  type ExchangeNode,
  type ExchangeScene,
  type GlbBuildResult,
  type GlbIssue,
  type GlbParseResult,
  type GltfJson,
  type GltfSummary
} from './exchange/glb'
export {
  asciiStlBytes,
  checkBinaryStlSize,
  parseStl,
  stlBboxSizeMm,
  writeBinaryStl,
  writeMergedBinaryStl,
  type StlParseIssue,
  type StlParseResult,
  type StlWriteResult,
  type TriMeshInput
} from './exchange/stl'
export { objBboxSize, parseObj, writeObj, type ObjParseIssue, type ObjParseResult, type ObjWriteResult } from './exchange/obj'
export {
  formatFromExtension,
  isMeshFormat,
  sniffFormat,
  type ExchangeFormat,
  type SniffResult
} from './exchange/sniff'
export {
  EXPORT_MANIFEST_SCHEMA,
  buildExportManifest,
  manifestFileName,
  validateExportManifest,
  type BuildExportManifestInput,
  type ExportManifest,
  type ExportManifestFile,
  type ManifestValidationIssue
} from './exchange/manifest'
export {
  bboxToleranceFor,
  bboxToleranceMm,
  verifyExportBytes,
  type VerifyExpected,
  type VerifyIssue,
  type VerifyOutcome
} from './exchange/verify'
// 渲染侧序列化入口（05 §6.4 R-F 的上一步）：场景/网格 → 可直接投给 `io.exportBinary` 的请求
export {
  prepareExportPayload,
  serializeSceneToGlb,
  serializeSceneToObj,
  serializeSceneToStlParts,
  summarizeScene,
  type ExportFormat,
  type PrepareExportOptions,
  type PreparedExport
} from './exchange/serialize'

// ── 项目包 ──
export { PROJECT_META_SCHEMA } from '@fastlda/contracts'
export {
  PROJECT_ENTRY,
  PROJECT_FORMAT_VERSION,
  PROJECT_PACKAGE_EXTENSION,
  PROJECT_PACKAGE_SCHEMA,
  buildProjectPackage,
  isAssetRestricted,
  looksLikeProjectPackage,
  readProjectPackage,
  type BuildProjectPackageOutcome,
  type ProjectAssetLicense,
  type ProjectFileEntry,
  type ProjectMeta,
  type ProjectPackageInput,
  type ProjectPackageIssue,
  type ProjectPackageResult,
  type ReadProjectPackageOptions,
  type ReadProjectPackageOutcome
} from './project/package'

// ── 装配校验 ──
export {
  CHECK_RULES,
  ERROR_CODE_ANCHORS,
  HELP_DOMAINS,
  REGISTRY_CAPACITY,
  RESERVED_RULES,
  getRule,
  helpAnchorForErrorCode,
  helpAnchorForRule,
  helpDomainOf,
  normalizeHelpAnchor,
  registryEntries,
  type CheckSeverity,
  type HelpDomain,
  type RegistryEntry,
  type RuleRegistryEntry
} from './validate/registry'
export {
  CHECK_GROUPS,
  VALIDATE_REPORT_SCHEMA,
  buildValidateReport,
  checkResult,
  filterResultsByGroups,
  formatReportSummary,
  reportBlocksExport,
  summarizeResults,
  type CheckGroupName,
  type CheckResultInput,
  type EvidenceLevel,
  type ValidateReport,
  type ValidateReportSummary,
  type ValidateResultItem
} from './validate/report'
export {
  buildValidationModel,
  discNormal,
  discRadius,
  ductInnerRadius,
  ductInnerRadiusFromMetrics,
  isBound,
  isRotating,
  normalizeAnchors,
  type ComponentView,
  type SpinAxisSource,
  type ValidationModel
} from './validate/context'
export {
  runAxisRules,
  runBboxRules,
  runDiscRules,
  runGroundRules,
  runIntegrityRules,
  runMountRules,
  runOverlapRules,
  runUnitRules,
  type RuleOutput,
  type RuleRunOptions
} from './validate/rules'
export { exportGate, validateDesign, type ValidateDesignOptions, type ValidateDesignResult, type ValidateLevel } from './validate/validate-design'

// ── IPC 载荷契约（渲染进程/preload/主进程共用类型） ──
export {
  fail,
  isIoFailure,
  isIoSuccess,
  ok,
  unwrapIoEnvelope,
  type IpcEnvelopeLike,
  type AutosaveRequest,
  type AutosaveResponse,
  type DiscardRecoveryRequest,
  type DiscardRecoveryResponse,
  type ExportBinaryRequest,
  type ExportBinaryResponse,
  type ExportPartFile,
  type ExportedFileInfo,
  type ImportBinaryRequest,
  type ImportBinaryResponse,
  type ImportProbe,
  type IoResult,
  type ListRecoveryResponse,
  type LoadRecoveryRequest,
  type LoadRecoveryResponse,
  type OpenProjectRequest,
  type OpenProjectResponse,
  type RecoveryEntry,
  type SaveProjectRequest,
  type SaveProjectResponse,
  type ValidateDesignRequest,
  type ValidateDesignResponse,
  type VerifyFileResult,
  type VerifyFilesRequest,
  type VerifyFilesResponse
} from './ipc/payloads'
