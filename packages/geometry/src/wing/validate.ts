/**
 * 翼面校验：把 07 §5.3 的几何不变量与 01 的 I10/I11/I12/I13 落成可测函数
 * ---------------------------------------------------------------------------
 * 输出结构化问题项（`code` / `severity` / 定位信息），供：
 * - `design.validate`（只读检查，03/04 直接展示，01 §5.6.5 的码表）；
 * - 命令层提交前预检（`wing.add_section` 等）；
 * - 导入/预设生成后的自检。
 *
 * 阈值全部来自报告，不在此发明新阈值：
 * - 截面数 2–12（I11 / 07 §5.3）；
 * - `stationSpan` 严格递增（I10）；
 * - 扭转数据层 −45–+45、UI −20–+20（07 §5.3 / §6.3）；
 * - 上反累计 −30–+80（告警，不拒绝，供观察海鸥翼）；
 * - 相邻截面展向轴夹角 ≤ 45°（告警）；
 * - 弦长 ≤ 10× 相邻弦长视为可疑（告警）；
 * - 翼型每面 ≥ 12 点、x∈[0,1]±ε（07 §5.3）。
 */

import type { AirfoilPoint } from '../airfoil/types';
import { WingError } from './errors';
import { assertModeExclusive, resolveWingSections } from './sections';
import type { WingParams } from './types';

/** 翼面问题码：`E_` 阻断、`W_` 仅告警（命名与 01 错误码表一致）。 */
export type WingIssueCode =
  | 'E_WING_MODE'
  | 'E_SECTION_ORDER'
  | 'E_INVALID_PARAM'
  | 'E_AIRFOIL_MISSING'
  | 'E_AIRFOIL_LICENSE'
  | 'W_WING_TWIST_RANGE'
  | 'W_WING_DIHEDRAL_CUMULATIVE'
  | 'W_WING_ADJACENT_ANGLE'
  | 'W_WING_CHORD_RATIO'
  | 'W_WING_SECTION_COUNT'
  | 'W_WING_AIRFOIL_POINTS'
  | 'W_WING_THICKNESS_SCALE'
  | 'W_SECTION_LEOFFSET_SPAN'
  | 'W_WING_Z_DIHEDRAL_MISMATCH';

export interface WingIssue {
  code: WingIssueCode
  severity: 'error' | 'warning' | 'info'
  message: string
  /** 定位：截面 id。 */
  sid?: string
  /** 定位：参数名（供面板高亮）。 */
  param?: string
}

/** 校验用的翼型表（只取校验所需字段，避免与 contracts 耦合）。 */
export interface WingAirfoilLike {
  license?: { name?: string }
  source?: string
  upperPts?: AirfoilPoint[]
  lowerPts?: AirfoilPoint[]
}

export interface WingValidationOptions {
  /** 翼型库（`document.airfoils`）；给出时检查引用与许可（I12）。 */
  airfoils?: Record<string, WingAirfoilLike>
  minSections?: number
  maxSections?: number
  /** 数据层扭转范围（度），默认 ±45。 */
  twistDataRangeDeg?: number
  /** UI 提示阈值（度），默认 ±20。 */
  twistWarnRangeDeg?: number
  /** 上反累计告警范围（度），默认 [-30, 80]。 */
  dihedralCumulativeRangeDeg?: [number, number]
  /** 相邻截面夹角告警阈值（度），默认 45。 */
  adjacentAngleLimitDeg?: number
  /** 相邻弦长比告警阈值，默认 10。 */
  chordRatioLimit?: number
  /** 模板模式物化截面数（校验模板时使用）。 */
  sectionCount?: number
  distribution?: 'linear' | 'cosine'
}

/** 是否有阻断性错误。 */
export function hasWingErrors(issues: readonly WingIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}

/** 校验翼面参数（模板/截面两模式都支持）。**不抛异常**：错误进返回值。 */
export function validateWingParams(params: WingParams, options: WingValidationOptions = {}): WingIssue[] {
  const issues: WingIssue[] = [];
  const push = (
    code: WingIssueCode,
    severity: WingIssue['severity'],
    message: string,
    extra: { sid?: string; param?: string } = {},
  ): void => {
    issues.push({ code, severity, message, ...extra });
  };

  if (!params || (params.wingMode !== 'template' && params.wingMode !== 'sections')) {
    push('E_INVALID_PARAM', 'error', '翼面 params 缺少合法的 wingMode（template|sections）', {
      param: 'wingMode',
    });
    return issues;
  }

  // ① 模式互斥（I13）
  try {
    assertModeExclusive(params);
  } catch (error) {
    if (error instanceof WingError) {
      push('E_WING_MODE', 'error', error.message, { param: 'wingMode' });
    } else {
      throw error;
    }
  }

  // ② 安装角（两模式共有，属 params、由生成器施加）
  const incidence = params.incidenceDeg;
  if (typeof incidence !== 'number' || !Number.isFinite(incidence)) {
    push('E_INVALID_PARAM', 'error', `安装角必须是有限数（收到 ${String(incidence)}）`, {
      param: 'incidenceDeg',
    });
  } else if (Math.abs(incidence) > 10) {
    push('E_INVALID_PARAM', 'error', `安装角 ${incidence}° 超出首版数据层范围 ±10°（07 §6.3）`, {
      param: 'incidenceDeg',
    });
  }

  // ③ 翼型引用（I12）
  if (!params.airfoilId || String(params.airfoilId).trim() === '') {
    push('E_AIRFOIL_MISSING', 'error', '翼面缺少默认翼型 airfoilId（01 I12）', { param: 'airfoilId' });
  } else if (options.airfoils) {
    checkAirfoilReference(params.airfoilId, options.airfoils, push, 'airfoilId');
  }

  // ④ 截面模式的原始站位顺序（不被 resolve 的排序掩盖，I10 必须对**文档顺序**成立）
  if (params.wingMode === 'sections') {
    const raw = params.sections ?? [];
    for (let index = 1; index < raw.length; index += 1) {
      const previous = raw[index - 1];
      const current = raw[index];
      if (!(current.stationSpan > previous.stationSpan)) {
        push(
          'E_SECTION_ORDER',
          'error',
          `截面站位必须严格递增：${current.sid}(${current.stationSpan}) ≤ ${previous.sid}(${previous.stationSpan})`,
          { sid: current.sid, param: 'stationSpan' },
        );
      }
    }
  }

  // ⑤ 模板标量范围（07 §6.3）
  if (params.wingMode === 'template') {
    const span = params.span;
    if (!(span > 0)) {
      push('E_INVALID_PARAM', 'error', `半展长 span 必须为正（收到 ${span}）`, { param: 'span' });
    } else if (span < 100 || span > 20000) {
      push('W_WING_SECTION_COUNT', 'warning', `半展长 ${span} mm 超出常见范围 100–20000 mm`, {
        param: 'span',
      });
    }
    if (!(params.rootChord > 0)) {
      push('E_INVALID_PARAM', 'error', `根弦 rootChord 必须为正（收到 ${params.rootChord}）`, {
        param: 'rootChord',
      });
    } else if (params.rootChord < 50 || params.rootChord > 5000) {
      push('W_WING_CHORD_RATIO', 'warning', `根弦 ${params.rootChord} mm 超出常见范围 50–5000 mm`, {
        param: 'rootChord',
      });
    }
    if (!(params.tipChord > 0)) {
      push('E_INVALID_PARAM', 'error', `梢弦 tipChord 必须为正（收到 ${params.tipChord}）`, {
        param: 'tipChord',
      });
    }
    if (Math.abs(params.sweepDeg) > 60) {
      push('E_INVALID_PARAM', 'error', `后掠角 ${params.sweepDeg}° 超出数据层范围 ±45–60°（07 §6.3）`, {
        param: 'sweepDeg',
      });
    }
    if (Math.abs(params.dihedralDeg) > 10) {
      push('W_WING_DIHEDRAL_CUMULATIVE', 'warning', `单段上反 ${params.dihedralDeg}° 超出 −10–+15° 常用范围`, {
        param: 'dihedralDeg',
      });
    }
    if (params.taper !== undefined && !(params.taper > 0 && params.taper <= 1)) {
      push('E_INVALID_PARAM', 'error', `梯形比 taper 必须在 (0,1]（收到 ${params.taper}）`, {
        param: 'taper',
      });
    }
  }

  // ⑤ 截面几何（I10/I11 + 07 §5.3）
  let sections: ReturnType<typeof resolveWingSections> = [];
  try {
    sections = resolveWingSections(params, {
      sectionCount: options.sectionCount,
      distribution: options.distribution,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    push('E_INVALID_PARAM', 'error', `截面无法解析：${message}`);
    return issues;
  }

  const minSections = options.minSections ?? 2;
  const maxSections = options.maxSections ?? 12;
  if (sections.length < minSections || sections.length > maxSections) {
    push(
      'W_WING_SECTION_COUNT',
      'error',
      `截面数必须在 ${minSections}–${maxSections} 之间（当前 ${sections.length}，01 I11）`,
      { param: 'sections' },
    );
  }

  const seenSid = new Set<string>();
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index];
    if (seenSid.has(section.sid)) {
      push('E_INVALID_PARAM', 'error', `截面 sid 重复：${section.sid}`, { sid: section.sid, param: 'sid' });
    }
    seenSid.add(section.sid);

    if (index > 0) {
      const previous = sections[index - 1];
      if (!(section.stationSpan > previous.stationSpan)) {
        push(
          'E_SECTION_ORDER',
          'error',
          `截面站位必须严格递增：${section.sid}(${section.stationSpan}) ≤ ${previous.sid}(${previous.stationSpan})`,
          { sid: section.sid, param: 'stationSpan' },
        );
      }
      if (index === 1 && !(section.stationSpan > 0)) {
        push('E_SECTION_ORDER', 'error', `非首截面的站位必须 > 0（当前 ${section.stationSpan}）`, {
          sid: section.sid,
          param: 'stationSpan',
        });
      }
      const chordRatio =
        previous.chord > 1e-9 && section.chord > 1e-9
          ? Math.max(section.chord / previous.chord, previous.chord / section.chord)
          : Infinity;
      if (chordRatio > (options.chordRatioLimit ?? 10)) {
        push(
          'W_WING_CHORD_RATIO',
          'warning',
          `相邻截面弦长比 ${chordRatio.toFixed(1)} 超过 ${options.chordRatioLimit ?? 10}×，几何可能失真`,
          { sid: section.sid, param: 'chord' },
        );
      }
      const dy = section.stationSpan - previous.stationSpan;
      const dz = section.leadingEdge[2] - previous.leadingEdge[2];
      const segmentAngle = (Math.atan2(Math.abs(dz), Math.max(1e-9, Math.abs(dy))) * 180) / Math.PI;
      if (segmentAngle > (options.adjacentAngleLimitDeg ?? 45)) {
        push(
          'W_WING_ADJACENT_ANGLE',
          'warning',
          `相邻截面展向轴夹角 ${segmentAngle.toFixed(1)}° 超过 ${options.adjacentAngleLimitDeg ?? 45}°，可能自交`,
          { sid: section.sid, param: 'dihedralDeg' },
        );
      }
    }

    if (!(section.chord > 0)) {
      push('E_INVALID_PARAM', 'error', `截面 ${section.sid} 弦长必须为正（收到 ${section.chord}）`, {
        sid: section.sid,
        param: 'chord',
      });
    }
    const twistDataRange = options.twistDataRangeDeg ?? 45;
    if (Math.abs(section.twistDeg) > twistDataRange) {
      push(
        'E_INVALID_PARAM',
        'error',
        `截面 ${section.sid} 扭转 ${section.twistDeg}° 超出数据层范围 ±${twistDataRange}°`,
        { sid: section.sid, param: 'twistDeg' },
      );
    } else if (Math.abs(section.twistDeg) > (options.twistWarnRangeDeg ?? 20)) {
      push(
        'W_WING_TWIST_RANGE',
        'warning',
        `截面 ${section.sid} 扭转 ${section.twistDeg}° 超出界面常用范围 ±${options.twistWarnRangeDeg ?? 20}°`,
        { sid: section.sid, param: 'twistDeg' },
      );
    }
    if (section.thicknessScale < 0.6 - 1e-9 || section.thicknessScale > 1.6 + 1e-9) {
      push(
        'W_WING_THICKNESS_SCALE',
        'warning',
        `截面 ${section.sid} 厚度缩放 ${section.thicknessScale} 超出 0.6–1.6`,
        { sid: section.sid, param: 'thicknessScale' },
      );
    }
  }

  // ⑥ 累计上反（告警，不拒绝）
  if (sections.length >= 2) {
    const rootZ = sections[0].leadingEdge[2];
    const tipZ = sections[sections.length - 1].leadingEdge[2];
    const span = sections[sections.length - 1].stationSpan - sections[0].stationSpan;
    const cumulative = (Math.atan2(tipZ - rootZ, Math.max(1e-9, span)) * 180) / Math.PI;
    const range = options.dihedralCumulativeRangeDeg ?? [-30, 80];
    if (cumulative < range[0] || cumulative > range[1]) {
      push(
        'W_WING_DIHEDRAL_CUMULATIVE',
        'warning',
        `累计上反 ${cumulative.toFixed(2)}° 超出 ${range[0]}–${range[1]}° 观察范围（海鸥翼常见，仅提示）`,
        { param: 'dihedralDeg' },
      );
    }
  }

  // ⑦ 逐截面翼型引用 + leOffset 展向残差
  for (const section of sections) {
    if (section.airfoilId && options.airfoils) {
      checkAirfoilReference(section.airfoilId, options.airfoils, push, 'airfoilId', section.sid);
    }
    const spanResidual = section.leadingEdge[1] - section.stationSpan;
    if (Math.abs(spanResidual) > 1e-6) {
      push(
        'W_SECTION_LEOFFSET_SPAN',
        'warning',
        `截面 ${section.sid} 的 leOffset[1] 非零（${spanResidual.toFixed(3)} mm），展向位置会叠加到 stationSpan`,
        { sid: section.sid, param: 'leOffset' },
      );
    }
  }

  return issues;
}

/** 翼型引用与许可检查（I12）+ 点数检查（07 §5.3）。 */
function checkAirfoilReference(
  airfoilId: string,
  airfoils: Record<string, WingAirfoilLike>,
  push: (
    code: WingIssueCode,
    severity: WingIssue['severity'],
    message: string,
    extra?: { sid?: string; param?: string },
  ) => void,
  param: string,
  sid?: string,
): void {
  const airfoil = airfoils[airfoilId];
  if (!airfoil) {
    push('E_AIRFOIL_MISSING', 'error', `翼型 ${airfoilId} 不在翼型库中（01 I12 E_AIRFOIL_MISSING）`, {
      sid,
      param,
    });
    return;
  }
  if (!airfoil.license || !String(airfoil.license.name ?? '').trim()) {
    push('E_AIRFOIL_LICENSE', 'error', `翼型 ${airfoilId} 缺少许可字段（01 I12 E_AIRFOIL_LICENSE）`, {
      sid,
      param,
    });
  }
  const upperCount = airfoil.upperPts?.length ?? 0;
  const lowerCount = airfoil.lowerPts?.length ?? 0;
  if (upperCount < 12 || lowerCount < 12) {
    push(
      'W_WING_AIRFOIL_POINTS',
      'warning',
      `翼型 ${airfoilId} 点数偏少（上 ${upperCount} / 下 ${lowerCount}）；07 §5.3 建议每面 ≥ 12 点`,
      { sid, param },
    );
  }
}
