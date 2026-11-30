/**
 * `@fastlda/geometry` 公共出口。
 *
 * 本包是**纯函数几何层**（02-部件几何 §1.2 边界原则：几何是参数的纯函数）：
 * - 输入：`templateId` + `params`（+ `lod`）；输出：局部系网格 + 锚点 + 度量 + 问题清单；
 * - 零运行时依赖：不 import `three` / `electron` / `react` / DOM / `node:*`；
 * - **不做任何单位换算、不做 Z-up↔Y-up 轴交换**：唯一换算点在 05 的
 *   `packages/io/src/exchange/unitAxes.ts`（AC-17 护栏）；
 * - **不存位置**：位置真相是 `Component.frame`（01 决策 D6），几何层只产出局部系数据。
 *
 * 三层入口（按使用方）：
 * - 界面(03)：`generatePart` → `GeneratedPart.mesh`（`positions`/`indices`/`groups`）+ `anchors`；
 * - 交换(05)：`measurePart` → 局部/世界 AABB、`watertight`、`volumeQuality`、`innerRadiusMm`；
 * - 核心(01)：`registerTemplate` / `PartTemplate.parameters` 与 `validateScale`；
 * - AI(04)：只读 `listTemplates()` 的参数 schema，不直接产网格。
 *
 * 固定翼/复合布局（07）的子域在文件末尾以 `export *` 合并（由其维护，本文件只做一次挂载）。
 */

// ───────────────────────────── 参数化生成门面 ─────────────────────────────

export { generatePart, measurePart, validatePart, tryGeneratePart } from './parts/generate.js'
export type { PartSpecInput, PartGeneration } from './parts/generate.js'

// ───────────────────────────── 共享内核 ─────────────────────────────

export type { Vec2, Vec3, AabbMm, FramePose } from './shared/math.js'
export {
  EPS,
  EPS_LENGTH_MM,
  SCALE_MAX,
  SCALE_MIN,
  DEG_TO_RAD,
  RAD_TO_DEG,
  v3,
  addV3,
  subV3,
  mulV3,
  negV3,
  dotV3,
  crossV3,
  lengthV3,
  distanceV3,
  normalizeV3,
  normalizeV3Or,
  lerpV3,
  isFiniteVec3,
  clamp,
  nearlyEqual,
  nearlyEqualV3,
  toRadians,
  toDegrees,
  round,
  mat3FromRows,
  mat3Mul,
  mat3MulV3,
  mat3Transpose,
  mat3Det,
  mat3FromAxisAngle,
  mat3FromEulerDeg,
  eulerDegFromMat3,
  transformPoint,
  transformDirection,
  poseFromMatrix,
  composePose,
  invertPose,
  mat3FromToDirection,
  emptyAabb,
  expandAabbByPoint,
  aabbIsEmpty,
  aabbSize,
  aabbCenter,
  aabbCorners,
  transformAabb
} from './shared/math.js'

export type { MeshData, BodyMesh, MeshDiagnostics, TopologyCounts, LoftOptions, SweepFrame } from './shared/mesh.js'
export {
  MeshBuilder,
  EMPTY_DIAGNOSTICS,
  emptyMesh,
  meshVertexCount,
  meshTriangleCount,
  meshVertexAt,
  meshTriangleAt,
  meshAabb,
  meshSignedVolume,
  meshVolume,
  meshDiagnostics,
  meshEulerCharacteristic,
  isClosedManifold,
  mergeMeshes,
  transformMesh,
  transformMeshByMatrix,
  translateMesh,
  scaleMesh,
  flipWinding,
  mirrorMeshX,
  orientOutward,
  vertexNormals,
  transformAabbByPose,
  latheClosed,
  cylinderMesh,
  torusMesh,
  roundedBoxMesh,
  loftRings,
  framesAlongPath,
  sweepProfile
} from './shared/mesh.js'

export type { ProfileFamily, ProfileOptions } from './shared/profiles.js'
export {
  DEFAULT_PROFILE_SEGMENTS,
  circleLoop,
  rectLoop,
  roundedRectLoop,
  airfoilLoop,
  profileLoop,
  dedupeLoop,
  resampleLoop,
  loopArea2d,
  loopIsCcw
} from './shared/profiles.js'

export type { Lod } from './shared/lod.js'
export { DEFAULT_LOD, segmentsForLod, normalizeLod } from './shared/lod.js'

export type { AnchorRole, Anchor, AnchorWorld, AnchorSet, RequiredAnchorSpec, RawAnchorLike } from './shared/anchors.js'
export {
  anchor,
  anchorPositions,
  normalizeAnchor,
  toVec3,
  validateAnchors,
  anchorToWorld,
  poseAligningAnchors
} from './shared/anchors.js'

export type { ParamMode, ParamType, ParamSpec, ParamSchema, ParamValue, ParamValues, ResolveResult } from './shared/params.js'
export type {
  ScalarParamSpec,
  EnumParamSpec,
  BoolParamSpec,
  Vec3ParamSpec,
  SectionsParamSpec
} from './shared/params.js'
export {
  resolveParams,
  defaultOf,
  defaultParams,
  readNumber,
  readInt,
  readString,
  readBoolean,
  readVec3,
  readArray,
  readNumberClamped
} from './shared/params.js'

export type { VolumeQuality, MeasureResult, MeasureOptions } from './shared/measure.js'
export { measureBodies, meshZRange } from './shared/measure.js'

export type { ScaleGroup, ScaleValidationOptions } from './shared/scale.js'
export {
  SCALE_GROUP_BY_KEY,
  SUGGESTED_PARAMS_BY_KEY,
  scaleGroupFor,
  validateScale,
  scaleIsIdentity,
  clampToUniform
} from './shared/scale.js'

export type { GeometryIssue, GeometryIssueCode, IssueSeverity } from './shared/issues.js'
export { GeometryError, issue, hasError, issuesByCode } from './shared/issues.js'

export {
  stableStringify,
  utf8Bytes,
  toByteArray,
  sha256Bytes,
  sha256BytesTag,
  sha256Hex,
  sha256Tag,
  sha256Digest,
  isSha256Digest,
  paramsHash
} from './shared/hash.js'

// ───────────────────────────── 对外契约（parts/types.ts） ─────────────────────────────

export type {
  PartType,
  PartSection,
  BodySectionFamily,
  ParamRecord,
  ParamKind,
  DeformMode,
  GenerateOptions,
  MeshGroup,
  GeometryMetrics,
  Frame,
  MountIntent,
  ComponentLike,
  BBox6
} from './parts/types.js'
export type {
  ParamSpec as ApiParamSpec,
  PartTemplate,
  GeneratedPart,
  ParamValue as ApiParamValue
} from './parts/types.js'

// ───────────────────────────── 模板定义与注册 ─────────────────────────────

export type { ClosureKind, PartBuildContext, PartBuildResult, PartDefinition } from './parts/definition.js'
export {
  createPartTemplate,
  createPartTemplates,
  generateFromDefinition,
  mergeBodyMeshes,
  toParamRecord,
  toParamSpecList
} from './parts/definition.js'

export {
  registerTemplate,
  registerTemplates,
  hasTemplate,
  getTemplate,
  requireTemplate,
  listTemplateIds,
  listTemplates,
  listTemplatesForType,
  clearRegistry
} from './parts/registry.js'

export { DEFAULT_PART_DEFINITIONS, ensureDefaultTemplates } from './parts/default-templates.js'

export {
  TEMPLATE_REQUIRED_ANCHORS,
  FALLBACK_REQUIRED_ANCHORS,
  requiredAnchorsFor,
  requiredAnchorNamesFor,
  rotorAnchors,
  motorAnchors,
  hubAnchors,
  spinAxisOf,
  armAnchors,
  bodyAnchors,
  ductAnchors,
  mountOnlyAnchors
} from './parts/mounts.js'

// ───────────────────────────── 对称 / 阵列 / 共轴 / 倾转 ─────────────────────────────

export type {
  PoseLike,
  MirrorPlane,
  MirrorRuleLike,
  ArrayRuleLike,
  CircularArrayRuleLike,
  LinearArrayRuleLike,
  CoaxialRuleLike,
  SpinDirValue,
  TiltRuleLike,
  RelationKindLike,
  RelationLike,
  ExpandResult
} from './parts/symmetry.js'
export {
  mirrorPose,
  circularArrayPoses,
  linearArrayPoses,
  coaxialPoses,
  tiltPose,
  expandRelation,
  isParamShared,
  mirroredParamOverrides,
  invertSpinDir,
  poseDistance,
  SYMMETRY_EPS_MM
} from './parts/symmetry.js'

// ───────────────────────────── 用户模型替换 ─────────────────────────────

export type {
  AssetLicense,
  AssetLicenseStatus,
  AssetNormalization,
  AssetMetrics,
  AssetBinding,
  AssetSource,
  AssetRecord,
  SourceUnits,
  CalibrationInput,
  CalibrationProbe,
  CalibrationPlan,
  BuildAssetResult,
  ReplaceOptions,
  ReplaceResult
} from './parts/asset-replace.js'
export {
  SUPPORTED_ASSET_FORMATS,
  UNSUPPORTED_ASSET_FORMATS,
  normalizeFormat,
  isFormatSupported,
  validateLicense,
  planCalibration,
  validateNormalization,
  buildAsset,
  replaceComponentAsset,
  revertComponentToTemplate,
  deriveScaleToMm,
  bboxSizeDifference,
  frameSnapshot,
  paramsKeys
} from './parts/asset-replace.js'

// ───────────────────────────── 旋翼 / 螺旋桨 ─────────────────────────────

export {
  ROTOR_PROP_TEMPLATE_ID,
  ROTOR_DISK_TEMPLATE_ID,
  ROTOR_GENERATOR_VERSION,
  rotorPropSchema,
  rotorDiskSchema,
  buildRotorProp,
  buildRotorDisk,
  rotorPropDefinition,
  rotorDiskDefinition,
  rotorDefinitions
} from './rotor/rotor.js'

export type {
  BladeShape,
  SpinDir,
  RotorDisplay,
  BladeStation,
  BladeDistributionInput,
  BuildBladeInput,
  BuildPropellerInput,
  PropellerAssembly
} from './propeller/index.js'
export {
  pitchAngleDeg,
  chordRatioAt,
  thicknessRatioAt,
  bladeStations,
  buildBladeMesh,
  buildPropellerAssembly,
  buildDiscMesh,
  DEFAULT_ROTOR_ANCHOR_DIRECTION
} from './propeller/index.js'

// ───────────────────────────── 机体结构 ─────────────────────────────

export type { ArmSection } from './airframe/arm.js'
export {
  ARM_TEMPLATE_ID,
  ARM_GENERATOR_VERSION,
  armSchema,
  armVector,
  armProfile,
  buildArm,
  armDefinition
} from './airframe/arm.js'

export type { ParsedSections } from './airframe/body.js'
export {
  BODY_TEMPLATE_ID,
  BODY_GENERATOR_VERSION,
  bodySchema,
  parseSections,
  buildBody,
  bodyDefinition
} from './airframe/body.js'
export { normalizeCustomLoop, rectangularBodySections, customSectionAt } from './airframe/custom-sections.js'

export {
  MOTOR_TEMPLATE_ID,
  MOTOR_GENERATOR_VERSION,
  motorSchema,
  buildMotor,
  motorDefinition
} from './airframe/motor.js'

export type { DuctLipType, DuctProfileResult } from './parts/duct.js'
export {
  DUCT_TEMPLATE_ID,
  DUCT_GENERATOR_VERSION,
  ductSchema,
  ductProfile,
  buildDuct,
  ductDefinition
} from './parts/duct.js'

export {
  HUB_TEMPLATE_ID,
  HUB_GENERATOR_VERSION,
  ENVELOPE_TEMPLATE_ID,
  ENVELOPE_GENERATOR_VERSION,
  FRAME_RING_TEMPLATE_ID,
  FRAME_RING_GENERATOR_VERSION,
  CANOPY_TEMPLATE_ID,
  CANOPY_GENERATOR_VERSION,
  hubSchema,
  envelopeSchema,
  frameRingSchema,
  canopySchema,
  buildHub,
  buildEnvelope,
  buildFrameRing,
  buildCanopy,
  hubDefinition,
  envelopeDefinition,
  frameRingDefinition,
  canopyDefinition
} from './parts/standard-parts.js'

// ───────────────────────────── 07 子域（固定翼 / 翼型 / 复合布局） ─────────────────────────────
// 由 07-固定翼与复合布局 维护；本文件只做一次挂载，避免两处各自维护出口清单。
// 显式导出优先于 `export *`，因此 `Vec3`/`Vec2` 等基础类型以本包的共享内核为准（结构完全相同）。

export * from './wing/index.js'
export * from './airfoil/index.js'
export * from './fixedwing/index.js'

// `normalizeZero` 是翼型坐标的标量归零；另以别名导出，便于调用方按语义选择。
export { normalizeZero as normalizeAirfoilZero } from './airfoil/index.js'
