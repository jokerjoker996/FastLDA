/**
 * 复合布局子域公共出口（07-固定翼与复合布局）。
 *
 * 由 02-部件几何 在 `packages/geometry/src/index.ts` 里加一行
 * `export * from './fixedwing'` 即可对外。
 */

export {
  COMPOSITE_LAYOUT_DISCLAIMER,
  DEFAULT_TILT_RULE,
} from './types';

export type {
  CompositeComponentDraft,
  CompositeComponentType,
  CompositeLayoutDraft,
  FrameLocal,
  LayoutRelationDraft,
  TiltRuleDraft,
  WingStationMount,
} from './types';

export {
  checkTiltRigidity,
  clampTiltAngle,
  computeTiltedMemberFrame,
  computeTiltedMemberFrames,
  degToRadLocal,
  frameFromMat3,
  frameMat3,
  identityMat3,
  mat3ToEulerDeg,
  tiltAngleOfState,
  tiltAxisWorld,
  tiltRotation,
  tiltUnitZ,
  transformFramePoint,
  wingChordAt,
  wingStationFrame,
  withTiltAngle,
} from './tilt';

export {
  COMPOSITE_LAYOUT_PRESETS,
  WING_ROLES_REQUIRING_FRAME_ROTATION,
  compositeLayoutPreset,
  findComponent,
  propulsorComponents,
  summarizeCompositeLayout,
  wingComponents,
} from './layout';

export type {
  CompositeLayoutPresetId,
  CompositeLayoutSummary,
  LayoutPresetOptions,
} from './layout';

export {
  hasCompositeErrors,
  validateCompositeLayout,
  validateTiltRule,
} from './validate';

export type { CompositeIssue, CompositeIssueCode } from './validate';

export {
  TAIL_CONFIGURATIONS,
  tailConfigurationDrafts,
  tailConfigurationLayout,
} from './tails';

export type {
  TailConfigurationId,
  TailConfigurationOptions,
  TailConfigurationResult,
} from './tails';
