/**
 * 翼型校验：把 07 §5.3 的翼型不变量与 01 I12（许可/来源）落成可测函数
 * ---------------------------------------------------------------------------
 * 供三处复用：
 * 1. 导入向导（`parse.ts` 之后再做一次出口校验）；
 * 2. `design.validate`（只读检查，03/04 直接展示）；
 * 3. 机翼校验 `wing/validate.ts`（检查 `airfoilId` 引用是否合法）。
 *
 * 所有判据都来自报告，不在此发明新的气动或工程阈值。
 */

import { computeAirfoilMetrics, interpolateY } from './normalize';
import type {
  AirfoilAssetData,
  AirfoilGeometry,
  AirfoilIssue,
  AirfoilIssueCode,
  AirfoilPoint,
} from './types';

export interface AirfoilValidationOptions {
  /** 每面最少点数，默认 3（Selig 规则）；07 §5.3 概念布局建议 12。 */
  minPointsPerSurface?: number
  /** 每面最多点数，默认 400（01 `Airfoil.upperPts` 注释）。 */
  maxPointsPerSurface?: number
  /** x 允许偏差，默认 1e-3。 */
  xTolerance?: number
  /** 后缘间隙告警阈值（相对弦长），默认 0.01。 */
  teGapWarnRatio?: number
  /** 稀疏告警阈值，默认 12（07 §5.3）。 */
  sparseWarnPoints?: number
  /** 是否检查上下表面交叉（默认 true）。 */
  checkSurfaceCrossing?: boolean
}

const DEFAULTS: Required<AirfoilValidationOptions> = {
  minPointsPerSurface: 3,
  maxPointsPerSurface: 400,
  xTolerance: 1e-3,
  teGapWarnRatio: 0.01,
  sparseWarnPoints: 12,
  checkSurfaceCrossing: true,
}

/** 单面 x 是否严格单调（允许相等，不允许回退）。 */
function isMonotonicX(points: readonly AirfoilPoint[], tolerance: number): boolean {
  for (let index = 1; index < points.length; index += 1) {
    if (points[index][0] < points[index - 1][0] - tolerance) return false;
  }
  return true;
}

/** 采集若干站位的上下表面差，用于交叉检查。 */
function surfaceGaps(upper: readonly AirfoilPoint[], lower: readonly AirfoilPoint[], samples = 41): number {
  let worst = 0;
  for (let index = 0; index < samples; index += 1) {
    const x = index / (samples - 1);
    const gap = interpolateY(upper, x) - interpolateY(lower, x);
    if (gap < worst) worst = gap;
  }
  return worst;
}

/** 校验规范翼型几何（`upper`/`lower` 已归一化、前缘→后缘）。 */
export function validateAirfoilGeometry(
  geometry: Pick<AirfoilGeometry, 'upper' | 'lower'>,
  options: AirfoilValidationOptions = {},
): AirfoilIssue[] {
  const opts = { ...DEFAULTS, ...options };
  const issues: AirfoilIssue[] = [];
  const { upper, lower } = geometry;

  if (!upper || !lower || upper.length === 0 || lower.length === 0) {
    issues.push({
      code: 'E_AIRFOIL_POINTS',
      severity: 'error',
      message: '翼型缺少上/下表面点集',
    });
    return issues;
  }

  if (upper.length < opts.minPointsPerSurface || lower.length < opts.minPointsPerSurface) {
    issues.push({
      code: 'E_AIRFOIL_TOO_FEW_POINTS',
      severity: 'error',
      message: `每面至少 ${opts.minPointsPerSurface} 点（上 ${upper.length} / 下 ${lower.length}）`,
    });
  }
  if (upper.length > opts.maxPointsPerSurface || lower.length > opts.maxPointsPerSurface) {
    issues.push({
      code: 'E_AIRFOIL_POINTS',
      severity: 'error',
      message: `每面最多 ${opts.maxPointsPerSurface} 点（上 ${upper.length} / 下 ${lower.length}）；请重采样`,
    });
  }
  if (upper.length < opts.sparseWarnPoints || lower.length < opts.sparseWarnPoints) {
    issues.push({
      code: 'W_AIRFOIL_SPARSE',
      severity: 'warning',
      message: `点数偏少（上 ${upper.length} / 下 ${lower.length}）；概念布局建议每面 ≥ ${opts.sparseWarnPoints} 点`,
    });
  }

  // x 范围与单调性
  for (const [label, points] of [
    ['上表面', upper],
    ['下表面', lower],
  ] as const) {
    let minX = Infinity;
    let maxX = -Infinity;
    let nonFinite = 0;
    for (const point of points) {
      if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
        nonFinite += 1;
        continue;
      }
      if (point[0] < minX) minX = point[0];
      if (point[0] > maxX) maxX = point[0];
    }
    if (nonFinite > 0) {
      issues.push({
        code: 'E_AIRFOIL_POINTS',
        severity: 'error',
        message: `${label}含 ${nonFinite} 个非有限坐标（NaN/Infinity）`,
      });
      continue;
    }
    if (minX < -opts.xTolerance || maxX > 1 + opts.xTolerance) {
      issues.push({
        code: 'E_AIRFOIL_POINTS',
        severity: 'error',
        message: `${label} x 超出 [0,1]（实测 ${minX.toFixed(4)} – ${maxX.toFixed(4)}）`,
      });
    }
    if (!isMonotonicX(points, opts.xTolerance)) {
      issues.push({
        code: 'E_AIRFOIL_POINTS',
        severity: 'error',
        message: `${label} x 非单调递增；规范点序要求前缘→后缘`,
      });
    }
  }

  // 后缘闭合
  const teGap = Math.abs(upper[upper.length - 1][1] - lower[lower.length - 1][1]);
  if (teGap > opts.teGapWarnRatio) {
    issues.push({
      code: 'W_AIRFOIL_TE_GAP',
      severity: 'warning',
      message: `后缘间隙 ${(teGap * 100).toFixed(2)}% 弦长超过 ${(opts.teGapWarnRatio * 100).toFixed(1)}% 阈值`,
    });
  }

  // 上下表面交叉（自交的常见形态）
  if (opts.checkSurfaceCrossing) {
    const worst = surfaceGaps(upper, lower);
    if (worst < -Math.max(opts.xTolerance, 1e-4)) {
      issues.push({
        code: 'E_AIRFOIL_POINTS',
        severity: 'error',
        message: `上下表面交叉（最大负间隙 ${worst.toFixed(5)} 弦长），疑似自交`,
      });
    }
  }

  // 厚度为 0 的退化翼型
  const metrics = computeAirfoilMetrics(upper, lower, teGap);
  if (!(metrics.thicknessRatio > 1e-4)) {
    issues.push({
      code: 'E_AIRFOIL_POINTS',
      severity: 'error',
      message: '翼型相对厚度接近 0（上下表面重合），无法放样',
    });
  }

  return issues;
}

/** 校验任一"可入库翼型"：许可/来源/哈希/坐标（01 I12 + 07 §5.3）。 */
export function validateAirfoilAsset(asset: AirfoilAssetData, options: AirfoilValidationOptions = {}): AirfoilIssue[] {
  const issues: AirfoilIssue[] = [];
  const push = (code: AirfoilIssueCode, message: string): void => {
    issues.push({ code, severity: 'error', message });
  };
  if (!asset || typeof asset !== 'object') {
    push('E_AIRFOIL_POINTS', '翼型对象为空');
    return issues;
  }
  if (!asset.license || !String(asset.license.name ?? '').trim()) {
    push('E_AIRFOIL_LICENSE', '翼型缺少许可字段（license.name）；按 01 I12 拒绝入库');
  }
  if (!asset.source) {
    push('E_AIRFOIL_SOURCE', '翼型缺少 source（selig/lednicer/naca4/cst）；按 01 I12 拒绝入库');
  }
  if (!asset.contentHash || !/^[a-z0-9]+:.+$/i.test(asset.contentHash)) {
    push('E_AIRFOIL_SOURCE', '翼型缺少合法的 contentHash（应为 `<算法>:<摘要>`）');
  }
  if (!asset.id) push('E_AIRFOIL_SOURCE', '翼型缺少 id');
  issues.push(...validateAirfoilGeometry({ upper: asset.upperPts ?? [], lower: asset.lowerPts ?? [] }, options));
  return issues;
}

/** 是否有阻断性错误（供命令层决定是否拒绝入库）。 */
export function hasAirfoilErrors(issues: readonly AirfoilIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}
