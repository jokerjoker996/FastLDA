/**
 * 翼型子域公共出口（07-固定翼与复合布局）。
 *
 * 只在 `packages/geometry/src/index.ts`（由 02-部件几何 维护）里做一次
 * `export * from './airfoil'` 即可被其他包使用；本文件自身不依赖任何其他子域。
 */

export type {
  AirfoilAssetData,
  AirfoilGeometry,
  AirfoilImportOptions,
  AirfoilImportResult,
  AirfoilIssue,
  AirfoilIssueCode,
  AirfoilLicense,
  AirfoilLookup,
  AirfoilMetrics,
  AirfoilOriginInfo,
  AirfoilPoint,
  AirfoilSourceFormat,
} from './types';

export { AirfoilError } from './errors';

export {
  closeTrailingEdge,
  computeAirfoilMetrics,
  cosineSpacingStations,
  dedupeSurface,
  interpolateY,
  invertAirfoil,
  normalizeZero,
  resampleSurfaceByX,
  scaleThickness,
  sortSurfaceByXAscending,
} from './normalize';

export {
  NACA4_DEFAULT_POINT_COUNT,
  NACA4_LICENSE,
  generateNaca4,
  naca4CamberLine,
  naca4HalfThickness,
  naca4SurfacePoints,
  parseNaca4Code,
  tryParseNaca4Code,
} from './naca4';

export type { GenerateNaca4Options, Naca4Parameters } from './naca4';

export {
  DEFAULT_MAX_POINTS_PER_SURFACE,
  DEFAULT_MIN_POINTS_PER_SURFACE,
  DEFAULT_SPARSE_WARN_POINTS,
  DEFAULT_TE_GAP_WARN_RATIO,
  importAirfoilOrThrow,
  looksLikeLednicer,
  parseAirfoilFile,
  parseLednicerPoints,
  parseSeligPoints,
  parseVspAirfoilPoints,
  summarizeAirfoil,
} from './parse';

export {
  airfoilGeometryFromAsset,
  canonicalAirfoilPayload,
  computeAirfoilHash,
  fnv1a64Hex,
  toAirfoilAsset,
  toLednicerText,
  toSeligText,
} from './serialize';

export type { AirfoilHasher, ToAirfoilAssetOptions } from './serialize';

export { hasAirfoilErrors, validateAirfoilAsset, validateAirfoilGeometry } from './validate';

export type { AirfoilValidationOptions } from './validate';
