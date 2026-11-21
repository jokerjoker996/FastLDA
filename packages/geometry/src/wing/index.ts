/**
 * 翼面子域公共出口（07-固定翼与复合布局）。
 *
 * 由 02-部件几何 在 `packages/geometry/src/index.ts` 里加一行
 * `export * from './wing'` 即可对外；本文件只导出本领域文件，不碰其他角色文件。
 */

export type {
  BBox,
  ResolvedWingSection,
  Vec3,
  WingCapStyle,
  WingFrame,
  WingMode,
  WingParams,
  WingRole,
  WingSection,
  WingSectionsParams,
  WingStyleOptions,
  WingSurface,
  WingTemplateParams,
} from './types';

export { WingError, WING_ROLE_DEFAULTS } from './errors';
export type { WingErrorCode, WingRoleDefaults } from './errors';

export {
  DEG_TO_RAD,
  PI,
  RAD_TO_DEG,
  addVec3,
  crossVec3,
  degToRad,
  dihedralDegToRotXRad,
  dotVec3,
  eulerDegToMat3,
  lengthVec3,
  mat3Apply,
  mat3Multiply,
  mat3RotX,
  mat3RotY,
  mat3RotZ,
  normalizeDeg,
  normalizeVec3,
  pitchUpDegToRotYRad,
  radToDeg,
  rotateAboutAxis,
  rotateAboutX,
  rotateAboutY,
  rotateAboutZ,
  scaleVec3,
  subVec3,
  transformPoint,
} from './angles';
export type { Mat3 } from './angles';

export {
  DEFAULT_SWEEP_LOCATION,
  DEFAULT_THICKNESS_SCALE,
  MAX_WING_SECTIONS,
  MIN_WING_SECTIONS,
  chordAtStation,
  dihedralElevations,
  leadingEdgeOffsetAt,
  materializeSections,
  quarterChordXAt,
  stationFractions,
  sweepLocationOf,
  templateDerived,
  tipChordOf,
} from './materialize';
export type { MaterializeOptions, WingTemplateDerived } from './materialize';

export {
  assertModeExclusive,
  assertSectionGeometry,
  chordAtStationFromParams,
  defaultAirfoilId,
  findSectionBySid,
  insertSection,
  isSectionsParams,
  isTemplateParams,
  nextSectionSid,
  removeSection,
  resolveWingSections,
  toSectionsMode,
  toTemplateMode,
  updateSection,
} from './sections';
export type { ResolveOptions } from './sections';

export {
  DEFAULT_CHORDWISE_POINTS,
  applyIncidenceAndFrame,
  buildWingSurface,
  computeBBox,
  computeVertexNormals,
  fallbackAirfoil,
  resolveSectionAirfoil,
  sectionRingPoints,
  wingLeadingEdgeLine,
  wingQuarterChordLine,
  wingRingAtStation,
  wingTrailingEdgeLine,
} from './geometry';
export type { BuildWingSurfaceInput } from './geometry';

export {
  WING_GEOMETRY_DISCLAIMER,
  combineWingMetrics,
  computeWingMetrics,
  wingMeanAerodynamicChord,
  wingPlanformAreaHalf,
} from './metrics';
export type { WingGeometryMetrics, WingMetricsOptions, WingSetMetrics } from './metrics';

export { hasWingErrors, validateWingParams } from './validate';
export type { WingAirfoilLike, WingIssue, WingIssueCode, WingValidationOptions } from './validate';

export {
  WING_PLANFORM_PRESETS,
  buildSectionsFromSpec,
  crankedSections,
  createWingTemplate,
  ellipticSections,
  gullSections,
  presetSections,
  wingPreset,
} from './presets';
export type {
  WingPlanformPresetId,
  WingPresetOverrides,
  WingPresetResult,
} from './presets';

export { DEFAULT_VSP_SCRIPT_NAME, MM_TO_M, buildVspPython, buildVspPythonForLayout } from './exportVsp';
export type { VspScriptOptions, VspWingSpec } from './exportVsp';
