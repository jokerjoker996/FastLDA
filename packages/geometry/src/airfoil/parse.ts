/**
 * 翼型文件导入：Selig / Lednicer / OpenVSP 专有格式
 * ---------------------------------------------------------------------------
 * 依据 07-固定翼与复合布局 §2.2（源码级解析规则 + FastLDA 必须补的健壮性表）。
 *
 * 判定顺序（与 OpenVSP `FileAirfoil::ReadFile` 一致）：
 *   首行含 `AIRFOIL FILE` → VSP 专有；否则先试 Selig，失败再试 Lednicer。
 *
 * 与 OpenVSP 的差异（本模块**故意**做得更严，07 §2.2 健壮性表）：
 * - 跳过注释/空行/制表符/CRLF 并计数（OpenVSP 的 `sscanf("%f %f")` 会读入未初始化值）；
 * - 坐标不是单位弦长时显式归一化并记录（OpenVSP 不归一化，直接把点当弦长 1）；
 * - 上下表面点序颠倒时纠正并记录；
 * - 后缘未闭合时按中点闭合并记录 `teGapRatio`，> 1% 弦长告警；
 * - 前缘重复点去重并计数；
 * - 多段翼型（前缘缝翼等）检出后**拒绝**，不合成一条假曲线；
 * - 名称一律取文件名/用户输入，**不读文件内名称**（OpenVSP 取"最后读到的行"）。
 *
 * 本模块不含任何气动含义：只做坐标解析与几何规范化（07 §1.4）。
 */

import { AirfoilError } from './errors';
import {
  closeTrailingEdge,
  computeAirfoilMetrics,
  dedupeSurface,
  interpolateY,
  resampleSurfaceByX,
  sortSurfaceByXAscending,
} from './normalize';
import type {
  AirfoilGeometry,
  AirfoilImportOptions,
  AirfoilImportResult,
  AirfoilIssue,
  AirfoilIssueCode,
  AirfoilOriginInfo,
  AirfoilPoint,
  AirfoilSourceFormat,
} from './types';

/** 单面默认点数上限（01 `Airfoil.upperPts` 注释：≤ 400/边）。 */
export const DEFAULT_MAX_POINTS_PER_SURFACE = 400;
/** 单面最少点数（Selig 规则：前缘两侧各 ≥ 3 点）。 */
export const DEFAULT_MIN_POINTS_PER_SURFACE = 3;
/** 稀疏告警阈值（07 §5.3：每面 ≥ 12 点）。 */
export const DEFAULT_SPARSE_WARN_POINTS = 12;
/** 后缘间隙告警阈值（相对弦长，07 §2.2 建议 1%）。 */
export const DEFAULT_TE_GAP_WARN_RATIO = 0.01;
/** 非法输入的规模上限，防止病态文件把界面卡死。 */
const MAX_INPUT_LINES = 200_000;
const MAX_INPUT_POINTS = 20_000;

/** 数字行解析结果：`null` 表示该行不是纯数字数据行。 */
interface NumericLine {
  lineNumber: number;
  values: number[];
  raw: string;
}

/** Selig/Lednicer 共用的"原始点集"中间结果。 */
interface RawPointCloud {
  points: AirfoilPoint[];
  skippedLines: number;
  headerLine: string;
  /** 文件内声明的名称（仅诊断用，不参与命名） */
  declaredName?: string;
}

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** 把行拆成数值数组；含非数值 token 时返回 `null`（该行按注释/噪声跳过）。 */
function numbersFromLine(line: string): number[] | null {
  const trimmed = line.trim();
  if (trimmed === '') return null;
  const tokens = trimmed.split(/[\s,;\t]+/).filter((t) => t !== '');
  if (tokens.length < 2) return null;
  const values: number[] = [];
  for (const token of tokens) {
    if (!NUMBER_PATTERN.test(token)) return null;
    const value = Number(token);
    if (!Number.isFinite(value)) return null;
    values.push(value);
  }
  return values;
}

/** 逐行提取数字行，同时统计跳过的非数字行数。 */
function collectNumericLines(text: string): { lines: NumericLine[]; skippedLines: number; firstLine: string } {
  const rawLines = text.split(/\r\n|\r|\n/);
  if (rawLines.length > MAX_INPUT_LINES) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', `文件行数 ${rawLines.length} 超过 ${MAX_INPUT_LINES} 行上限`);
  }
  const lines: NumericLine[] = [];
  let skippedLines = 0;
  let firstLine = '';
  let sawContent = false;
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index];
    const trimmed = raw.trim();
    const values = numbersFromLine(raw);
    if (values === null) {
      // 空行不计入 skippedLines（文件尾部几乎总有空行），有内容但不是数据才计
      if (trimmed !== '') skippedLines += 1;
      if (!sawContent && trimmed !== '') {
        firstLine = trimmed;
        sawContent = true;
      }
      continue;
    }
    if (!sawContent) {
      firstLine = trimmed;
      sawContent = true;
    }
    lines.push({ lineNumber: index + 1, values, raw: trimmed });
    if (lines.length > MAX_INPUT_POINTS) {
      throw new AirfoilError('E_AIRFOIL_FORMAT', `数据点超过 ${MAX_INPUT_POINTS} 个上限，疑似不是翼型文件`);
    }
  }
  return { lines, skippedLines, firstLine };
}

/** 取前两个数值作 `[x, y]`。 */
function pairOf(line: NumericLine): AirfoilPoint {
  return [line.values[0], line.values[1]];
}

/**
 * 判定文件是否为 Lednicer 格式（07 §2.2 的计数块写法）。
 *
 * 判据（**结构判据**，不是"数值都 > 3"这类阈值启发式）：
 * 1. 首个数字行紧跟名称行（它之前最多 2 行非空内容）；
 * 2. 该行恰好两个**整数值**，且都 ≥ 2.5、< 1e6（Lednicer 的上下表面点数）；
 * 3. 其后的数字行数 ≥ 两点数之和（点数声明必须被数据支撑）。
 *
 * 这样按百分比给坐标的 Selig 文件（如第二行是 `100.0000 0.0000`、第三行 `60.0000 4.0000`）
 * 不会因为"两个数都 > 3"被误判成 Lednicer；而真正的 Lednicer（`101 101` + 202 行数据）稳定命中。
 */
export function looksLikeLednicer(text: string): boolean {
  const rawLines = text.split(/\r\n|\r|\n/);
  if (rawLines.length > MAX_INPUT_LINES) return false;
  let cursor = 0;
  let nonEmptyBefore = 0;
  while (cursor < rawLines.length) {
    if (numbersFromLine(rawLines[cursor]) !== null) break;
    if (rawLines[cursor].trim() !== '') nonEmptyBefore += 1;
    cursor += 1;
  }
  if (cursor >= rawLines.length) return false;
  const counters = numbersFromLine(rawLines[cursor]);
  if (counters === null || counters.length < 2) return false;
  const [rawUpper, rawLower] = counters;
  const integerLike =
    Math.abs(rawUpper - Math.round(rawUpper)) <= 1e-9 && Math.abs(rawLower - Math.round(rawLower)) <= 1e-9;
  if (!integerLike) return false;
  const upperCount = Math.round(rawUpper);
  const lowerCount = Math.round(rawLower);
  if (!(upperCount >= 2.5 && lowerCount >= 2.5)) return false;
  if (upperCount >= 1e6 || lowerCount >= 1e6) return false;
  if (nonEmptyBefore > 2) return false;
  let numericAfter = 0;
  for (let index = cursor + 1; index < rawLines.length; index += 1) {
    if (numbersFromLine(rawLines[index]) !== null) numericAfter += 1;
  }
  return numericAfter >= upperCount + lowerCount;
}

/**
 * Selig（UIUC 风格）解析。
 * 输入顺序假定 `后缘 → 前缘 → 后缘`；前缘 = x 最小的点；
 * 前缘索引之前（含）为一面、之后为另一面，统一改成**前缘→后缘**。
 */
export function parseSeligPoints(
  text: string,
): { upper: AirfoilPoint[]; lower: AirfoilPoint[]; skippedLines: number; headerLine: string } {
  const { lines, skippedLines, firstLine } = collectNumericLines(text);
  if (lines.length === 0) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', '文件里没有可解析的数字数据行');
  }
  if (lines.length < 5) {
    throw new AirfoilError(
      'E_AIRFOIL_TOO_FEW_POINTS',
      `Selig 至少需要 5 个点（当前 ${lines.length} 个）；前缘两侧各需 ≥ 3 点`,
    );
  }
  // 格式判别不在这里做：Lednicer 的判据（整数计数行 + 点数足够）由
  // `looksLikeLednicer()` 在 `parseAirfoilFile` 入口统一完成，避免"两个数都 > 3"
  // 这类启发式误杀按百分比给坐标（x∈[0,100]）的合法 Selig 文件（07 §2.2 健壮性表）。

  const points = lines.map(pairOf);
  let leIndex = 0;
  for (let index = 1; index < points.length; index += 1) {
    if (points[index][0] < points[leIndex][0]) leIndex = index;
  }
  if (leIndex < 2 || points.length - 1 - leIndex < 2) {
    throw new AirfoilError(
      'E_AIRFOIL_TOO_FEW_POINTS',
      `前缘两侧各需要 ≥ 3 点（前缘位于第 ${leIndex + 1} 个点）`,
    );
  }

  // 前缘之前（含前缘）逆序 → 前缘→后缘；之后保持原序 → 前缘→后缘
  const surfaceA = points.slice(0, leIndex + 1).reverse();
  const surfaceB = points.slice(leIndex);
  return { upper: surfaceA, lower: surfaceB, skippedLines, headerLine: firstLine };
}

/** Lednicer 解析：第 1 行名称、第 2 行两个计数、随后"上表面 N 行 / 空行 / 下表面 M 行"。 */
export function parseLednicerPoints(
  text: string,
): {
  upper: AirfoilPoint[];
  lower: AirfoilPoint[];
  skippedLines: number;
  headerLine: string;
  declaredName?: string;
} {
  const rawLines = text.split(/\r\n|\r|\n/);
  if (rawLines.length > MAX_INPUT_LINES) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', `文件行数 ${rawLines.length} 超过上限`);
  }
  let cursor = 0;
  let skippedLines = 0;
  let declaredName: string | undefined;
  let headerLine = '';

  // 第 1 行：名称（可能为空）
  while (cursor < rawLines.length && rawLines[cursor].trim() === '') cursor += 1;
  if (cursor >= rawLines.length) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', 'Lednicer 文件为空');
  }
  declaredName = rawLines[cursor].trim() || undefined;
  headerLine = rawLines[cursor].trim();
  cursor += 1;

  // 第 2 行：两个计数（都 ≥ 2.5 且 < 1e6；通常为整数）
  let counters: number[] | null = null;
  while (cursor < rawLines.length) {
    counters = numbersFromLine(rawLines[cursor]);
    if (counters !== null) break;
    if (rawLines[cursor].trim() !== '') skippedLines += 1;
    cursor += 1;
  }
  if (counters === null || counters.length < 2) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', 'Lednicer 缺少上/下表面计数行');
  }
  const upperCount = Math.floor(counters[0]);
  const lowerCount = Math.floor(counters[1]);
  if (!(upperCount >= 2.5 && lowerCount >= 2.5) || upperCount >= 1e6 || lowerCount >= 1e6) {
    throw new AirfoilError(
      'E_AIRFOIL_FORMAT',
      `Lednicer 计数行非法：上 ${counters[0]} / 下 ${counters[1]}`,
    );
  }
  cursor += 1;

  const readBlock = (count: number, label: string): AirfoilPoint[] => {
    const out: AirfoilPoint[] = [];
    while (cursor < rawLines.length && out.length < count) {
      const values = numbersFromLine(rawLines[cursor]);
      if (values === null) {
        if (rawLines[cursor].trim() !== '') skippedLines += 1;
        cursor += 1;
        continue;
      }
      out.push([values[0], values[1]]);
      cursor += 1;
    }
    if (out.length !== count) {
      throw new AirfoilError(
        'E_AIRFOIL_TOO_FEW_POINTS',
        `Lednicer ${label}表面声明 ${count} 点，实际只读到 ${out.length} 点`,
      );
    }
    return out;
  };

  const upper = readBlock(upperCount, '上');
  const lower = readBlock(lowerCount, '下');
  return { upper, lower, skippedLines, headerLine, declaredName };
}

/** OpenVSP 专有格式：`AIRFOIL FILE` / 名称 / 对称标志 + 上/下点数 / 点集。 */
export function parseVspAirfoilPoints(text: string): {
  upper: AirfoilPoint[];
  lower: AirfoilPoint[];
  skippedLines: number;
  headerLine: string;
  declaredName?: string;
} {
  const rawLines = text.split(/\r\n|\r|\n/);
  // 首行必须是 `AIRFOIL FILE`（允许前缀空白）
  const titleIndex = rawLines.findIndex((line) => line.trim() !== '');
  if (titleIndex < 0 || !/AIRFOIL\s+FILE/i.test(rawLines[titleIndex])) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', '不是 VSP 翼型文件（首行缺少 AIRFOIL FILE）');
  }
  let cursor = titleIndex + 1;
  // 名称行
  while (cursor < rawLines.length && rawLines[cursor].trim() === '') cursor += 1;
  const declaredName = rawLines[cursor]?.trim() || undefined;
  cursor += 1;
  // 对称标志 + 上/下点数
  let header: number[] | null = null;
  while (cursor < rawLines.length) {
    header = numbersFromLine(rawLines[cursor]);
    if (header !== null) break;
    cursor += 1;
  }
  if (header === null || header.length < 3) {
    throw new AirfoilError('E_AIRFOIL_FORMAT', 'VSP 翼型缺少"对称标志 + 上下点数"行');
  }
  const symmetric = header[0] !== 0;
  const upperCount = Math.floor(header[1]);
  const lowerCount = symmetric ? 0 : Math.floor(header[2]);
  cursor += 1;

  const readPoints = (count: number): AirfoilPoint[] => {
    const out: AirfoilPoint[] = [];
    while (cursor < rawLines.length && out.length < count) {
      const values = numbersFromLine(rawLines[cursor]);
      if (values === null) {
        cursor += 1;
        continue;
      }
      out.push([values[0], values[1]]);
      cursor += 1;
    }
    return out;
  };

  const upper = readPoints(upperCount);
  const lower = symmetric ? upper.map((p) => [p[0], -p[1]] as AirfoilPoint) : readPoints(lowerCount);
  if (upper.length < 3 || lower.length < 3) {
    throw new AirfoilError('E_AIRFOIL_TOO_FEW_POINTS', 'VSP 翼型点集不足（每面至少 3 点）');
  }
  return { upper, lower, skippedLines: 0, headerLine: rawLines[titleIndex].trim(), declaredName };
}

/** 某表面 x 是否单调不减（容差内）；返回违反点的最大回退量。 */
function xRegression(points: readonly AirfoilPoint[]): number {
  let worst = 0;
  for (let index = 1; index < points.length; index += 1) {
    const delta = points[index - 1][0] - points[index][0];
    if (delta > worst) worst = delta;
  }
  return worst;
}

/** 平均 y，用于判断哪一面是上表面。 */
function meanY(points: readonly AirfoilPoint[]): number {
  if (points.length === 0) return 0;
  return points.reduce((sum, p) => sum + p[1], 0) / points.length;
}

/** 归一化到单位弦长（x∈[0,1]、前缘 x=0、后缘 x=1）。返回是否做过归一化。 */
function normalizeToUnitChord(upper: AirfoilPoint[], lower: AirfoilPoint[]): {
  upper: AirfoilPoint[];
  lower: AirfoilPoint[];
  normalized: boolean;
  span: number;
} {
  const all = [...upper, ...lower];
  if (all.length === 0) return { upper, lower, normalized: false, span: 1 };
  let minX = Infinity;
  let maxX = -Infinity;
  for (const point of all) {
    if (point[0] < minX) minX = point[0];
    if (point[0] > maxX) maxX = point[0];
  }
  const rawSpan = maxX - minX;
  const alreadyUnit = Math.abs(minX) <= 2e-2 && Math.abs(maxX - 1) <= 2e-2;
  if (alreadyUnit || !(rawSpan > 1e-6)) {
    return { upper, lower, normalized: false, span: rawSpan > 1e-6 ? rawSpan : 1 };
  }
  const scale = 1 / rawSpan;
  const map = (points: AirfoilPoint[]): AirfoilPoint[] =>
    points.map((point) => [(point[0] - minX) * scale, point[1] * scale] as AirfoilPoint);
  return { upper: map(upper), lower: map(lower), normalized: true, span: rawSpan };
}

/** 强制首末点落在 x=0 / x=1，消掉浮点噪声（黄金用例比较需要）。 */
function clampEndpoints(points: AirfoilPoint[]): AirfoilPoint[] {
  if (points.length === 0) return points;
  const out = points.map((p) => [p[0], p[1]] as AirfoilPoint);
  out[0] = [0, out[0][1]];
  out[out.length - 1] = [1, out[out.length - 1][1]];
  return out;
}

interface AssembleOptions extends AirfoilImportOptions {
  format: AirfoilSourceFormat;
  filename?: string;
  name: string;
  declaredName?: string;
  rawOrder: AirfoilOriginInfo['rawOrder'];
}

/** 把原始两面点集加工成规范翼型（排序、去重、闭合、重采样、几何量）。 */
function assembleAirfoil(
  upperInput: readonly AirfoilPoint[],
  lowerInput: readonly AirfoilPoint[],
  skippedLines: number,
  options: AssembleOptions,
): AirfoilImportResult {
  const issues: AirfoilIssue[] = [];
  let upper = upperInput.map((p) => [p[0], p[1]] as AirfoilPoint);
  let lower = lowerInput.map((p) => [p[0], p[1]] as AirfoilPoint);

  // ① 单位弦归一化
  const normalizedResult = normalizeToUnitChord(upper, lower);
  upper = normalizedResult.upper;
  lower = normalizedResult.lower;
  if (normalizedResult.normalized) {
    issues.push({
      code: 'W_AIRFOIL_NORMALIZED',
      severity: 'warning',
      message: `坐标不是单位弦（x 跨度 ${normalizedResult.span.toFixed(4)}），已按 x 跨度归一化`,
    });
  }

  // ② 上下表面颠倒纠正
  let surfacesFlipped = false;
  if (meanY(upper) < meanY(lower)) {
    const swapped = upper;
    upper = lower;
    lower = swapped;
    surfacesFlipped = true;
    issues.push({
      code: 'W_AIRFOIL_ORDER_FIXED',
      severity: 'warning',
      message: '上下表面点序颠倒（上表面平均高度更低），已交换并记录',
    });
  }

  // ③ 多段翼型检出：单段闭合翼型每个面的 x 必须单调不减
  const upperRegression = xRegression(upper);
  const lowerRegression = xRegression(lower);
  const multiElementLimit = 0.02;
  if (upperRegression > multiElementLimit || lowerRegression > multiElementLimit) {
    const issue: AirfoilIssue = {
      code: 'E_AIRFOIL_MULTI_ELEMENT',
      severity: 'error',
      message: `检测到多段翼型/非单调点序（上表面回退 ${upperRegression.toFixed(3)}、下表面回退 ${lowerRegression.toFixed(
        3,
      )} 弦长）；首版只接受单段闭合翼型`,
    };
    return { ok: false, issues: [issue], error: { code: issue.code, message: issue.message } };
  }
  if (upperRegression > 0 || lowerRegression > 0) {
    upper = sortSurfaceByXAscending(upper);
    lower = sortSurfaceByXAscending(lower);
    issues.push({
      code: 'W_AIRFOIL_ORDER_FIXED',
      severity: 'warning',
      message: '点序存在轻微回退，已按 x 递增重排',
    });
  }

  // ④ 前缘附近重复点去重
  const dedupeUpper = dedupeSurface(upper);
  const dedupeLower = dedupeSurface(lower);
  upper = dedupeUpper.points;
  lower = dedupeLower.points;
  const dedupedLeadingEdge = dedupeUpper.removed + dedupeLower.removed;
  if (dedupedLeadingEdge > 0) {
    issues.push({
      code: 'W_AIRFOIL_DUPLICATE_POINTS',
      severity: 'warning',
      message: `去掉 ${dedupedLeadingEdge} 个相邻重复点`,
    });
  }

  // ⑤ 点数下限
  const minPoints = options.minPointsPerSurface ?? DEFAULT_MIN_POINTS_PER_SURFACE;
  if (upper.length < minPoints || lower.length < minPoints) {
    const issue: AirfoilIssue = {
      code: 'E_AIRFOIL_TOO_FEW_POINTS',
      severity: 'error',
      message: `每面至少 ${minPoints} 点（上 ${upper.length} / 下 ${lower.length}）`,
    };
    return { ok: false, issues: [...issues, issue], error: { code: issue.code, message: issue.message } };
  }

  // ⑥ 后缘闭合（按中点），记录闭合前间隙
  const closeTe = options.closeTrailingEdge !== false;
  const teResult = closeTe
    ? closeTrailingEdge(upper, lower)
    : { upper, lower, teGapRatio: Math.abs(upper[upper.length - 1][1] - lower[lower.length - 1][1]), closedBy: 'none' as const };
  upper = teResult.upper;
  lower = teResult.lower;
  const teGapWarn = options.teGapWarnRatio ?? DEFAULT_TE_GAP_WARN_RATIO;
  if (teResult.teGapRatio > teGapWarn) {
    issues.push({
      code: 'W_AIRFOIL_TE_GAP',
      severity: 'warning',
      message: `后缘间隙 ${(teResult.teGapRatio * 100).toFixed(2)}% 弦长超过 ${(teGapWarn * 100).toFixed(1)}% 阈值`,
    });
  }

  // ⑦ 标记端点 + 点数上限重采样
  upper = clampEndpoints(upper);
  lower = clampEndpoints(lower);
  const maxPoints = options.maxPointsPerSurface ?? DEFAULT_MAX_POINTS_PER_SURFACE;
  let resampled = false;
  if (upper.length > maxPoints) {
    upper = resampleSurfaceByX(upper, maxPoints);
    resampled = true;
  }
  if (lower.length > maxPoints) {
    lower = resampleSurfaceByX(lower, maxPoints);
    resampled = true;
  }
  if (resampled) {
    issues.push({
      code: 'W_AIRFOIL_RESAMPLED',
      severity: 'warning',
      message: `点数超过每面 ${maxPoints} 上限，已按 x 余弦分布重采样`,
    });
  }

  const sparseWarn = options.sparseWarnPoints ?? DEFAULT_SPARSE_WARN_POINTS;
  if (upper.length < sparseWarn || lower.length < sparseWarn) {
    issues.push({
      code: 'W_AIRFOIL_SPARSE',
      severity: 'warning',
      message: `点数偏少（上 ${upper.length} / 下 ${lower.length}）；概念布局建议每面 ≥ ${sparseWarn} 点`,
    });
  }
  if (skippedLines > 0) {
    issues.push({
      code: 'W_AIRFOIL_SKIPPED_LINES',
      severity: 'warning',
      message: `跳过 ${skippedLines} 行非数字内容（注释/表头/噪声）`,
    });
  }

  // ⑧ 规范化后做几何量
  const metrics = computeAirfoilMetrics(upper, lower, teResult.teGapRatio);
  const geometry: AirfoilGeometry = {
    name: options.name,
    upper,
    lower,
    metrics,
  };

  const origin: AirfoilOriginInfo = {
    format: options.format,
    filename: options.filename,
    normalized: normalizedResult.normalized,
    normalizationSpan: normalizedResult.normalized ? normalizedResult.span : undefined,
    skippedLines,
    duplicatePoints: dedupedLeadingEdge,
    teClosedBy: teResult.closedBy,
    resampled,
    inputPointCount: upperInput.length + lowerInput.length,
    rawOrder: options.rawOrder,
    headerLine: undefined,
  };

  return { ok: true, geometry, origin, issues };
}

/** 判定文件格式并解析。**不抛异常**：失败时返回 `ok:false` 与问题列表。 */
export function parseAirfoilFile(text: string, options: AirfoilImportOptions = {}): AirfoilImportResult {
  const filename = options.filename;
  const name =
    options.name?.trim() ||
    (filename ? filename.replace(/\.[^./\\]+$/, '') : '') ||
    '导入翼型';

  try {
    if (typeof text !== 'string' || text.trim() === '') {
      const issue: AirfoilIssue = { code: 'E_AIRFOIL_FORMAT', severity: 'error', message: '文件为空' };
      return { ok: false, issues: [issue], error: { code: issue.code, message: issue.message } };
    }
    const firstLine = text.split(/\r\n|\r|\n/).find((line) => line.trim() !== '') ?? '';

    // ① VSP 专有格式
    if (/AIRFOIL\s+FILE/i.test(firstLine)) {
      const parsed = parseVspAirfoilPoints(text);
      return assembleAirfoil(parsed.upper, parsed.lower, parsed.skippedLines, {
        ...options,
        format: 'vsp',
        filename,
        name,
        declaredName: parsed.declaredName,
        rawOrder: 'symmetric',
      });
    }

    // ② 格式判别：结构判据命中 Lednicer 时优先按"计数块"读取。
    //    判据见 looksLikeLednicer()：整数计数行 + 后面的点数足够支撑该声明。
    //    这样既不会把按百分比给坐标的 Selig 误判成 Lednicer，也不会把 Lednicer 的
    //    计数行（`101 101`）当成一个数据点喂给 Selig。
    const lednicerCandidate = looksLikeLednicer(text);
    let lednicerError: AirfoilError | undefined;
    if (lednicerCandidate) {
      try {
        const parsed = parseLednicerPoints(text);
        return assembleAirfoil(parsed.upper, parsed.lower, parsed.skippedLines, {
          ...options,
          format: 'lednicer',
          filename,
          name,
          declaredName: parsed.declaredName,
          rawOrder: 'counted_blocks',
        });
      } catch (error) {
        lednicerError = error as AirfoilError;
      }
    }

    // ③ Selig
    let seligError: AirfoilError | undefined;
    try {
      const parsed = parseSeligPoints(text);
      return assembleAirfoil(parsed.upper, parsed.lower, parsed.skippedLines, {
        ...options,
        format: 'selig',
        filename,
        name,
        rawOrder: 'te_le_te',
      });
    } catch (error) {
      seligError = error as AirfoilError;
      // 多段翼型是"确实读懂了但不受支持"，不再退化去试 Lednicer
      if (seligError.code === 'E_AIRFOIL_MULTI_ELEMENT') {
        return {
          ok: false,
          issues: [{ code: 'E_AIRFOIL_MULTI_ELEMENT', severity: 'error', message: seligError.message }],
          error: { code: 'E_AIRFOIL_MULTI_ELEMENT', message: seligError.message },
        };
      }
    }

    // ④ 兜底：结构判据未命中时再试 Lednicer（07 §2.2：先试 Selig，失败再试 Lednicer）
    if (!lednicerCandidate) {
      try {
        const parsed = parseLednicerPoints(text);
        return assembleAirfoil(parsed.upper, parsed.lower, parsed.skippedLines, {
          ...options,
          format: 'lednicer',
          filename,
          name,
          declaredName: parsed.declaredName,
          rawOrder: 'counted_blocks',
        });
      } catch (error) {
        lednicerError = error as AirfoilError;
      }
    }

    // 两种格式都失败时，优先报告"点数不足"——它比"格式无法识别"更能指导用户修数据
    const tooFew =
      seligError?.code === 'E_AIRFOIL_TOO_FEW_POINTS' || lednicerError?.code === 'E_AIRFOIL_TOO_FEW_POINTS';
    const code: AirfoilIssueCode = tooFew ? 'E_AIRFOIL_TOO_FEW_POINTS' : 'E_AIRFOIL_FORMAT';
    const message = `无法识别的翼型文件。Selig 判定：${seligError?.message ?? '未知'}；Lednicer 判定：${
      lednicerError?.message ?? '未知'
    }`;
    return {
      ok: false,
      issues: [{ code, severity: 'error', message }],
      error: { code, message },
    };
  } catch (error) {
    if (error instanceof AirfoilError) {
      return {
        ok: false,
        issues: [{ code: error.code, severity: 'error', message: error.message }],
        error: { code: error.code, message: error.message },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      issues: [{ code: 'E_AIRFOIL_FORMAT', severity: 'error', message }],
      error: { code: 'E_AIRFOIL_FORMAT', message },
    };
  }
}

/** 便捷：只取几何（解析失败抛 `AirfoilError`，供内核/工具层使用）。 */
export function importAirfoilOrThrow(text: string, options: AirfoilImportOptions = {}): AirfoilGeometry {
  const result = parseAirfoilFile(text, options);
  if (!result.ok || !result.geometry) {
    const first = result.issues.find((issue) => issue.severity === 'error');
    throw new AirfoilError(first?.code ?? 'E_AIRFOIL_FORMAT', first?.message ?? '翼型解析失败');
  }
  return result.geometry;
}

/** 诊断用：两条曲线在若干站位的厚度/弯度摘要（导入预览里显示，不做气动判断）。 */
export function summarizeAirfoil(geometry: AirfoilGeometry, samples = 21): { x: number; thickness: number; camber: number }[] {
  const out: { x: number; thickness: number; camber: number }[] = [];
  for (let index = 0; index < samples; index += 1) {
    const x = index / (samples - 1);
    const yu = interpolateY(geometry.upper, x);
    const yl = interpolateY(geometry.lower, x);
    out.push({ x, thickness: yu - yl, camber: (yu + yl) / 2 });
  }
  return out;
}
