/**
 * 复合布局的变换求解：翼面站位安装 + 倾转（刚性旋转）
 * ---------------------------------------------------------------------------
 * 依据：
 * - 07 §5.1.4 / §5.5：倾转只用 `relation(kind:'tilt')` + `type:'tilt'` 纯变换父级，
 *   **不修改成员自身参数与 frame**（E3 判据：组内两点距离不变、相对姿态不变）；
 * - 07 §5.4：旋翼要挂到机翼"展向站位"（eta）而不是裸坐标；
 * - 01 §5.6.4 符号表：上反绕 +X 正、扭转/安装角绕 +Y 负。
 *
 * 所有函数是纯函数，返回新对象，不修改入参（可安全用于撤销/预览）。
 */

import {
  addVec3,
  degToRad,
  dihedralDegToRotXRad,
  eulerDegToMat3,
  mat3Apply,
  mat3Multiply,
  pitchUpDegToRotYRad,
  radToDeg,
  rotateAboutAxis,
  subVec3,
} from '../wing/angles';
import type { Mat3 } from '../wing/angles';
import { chordAtStationFromParams, resolveWingSections } from '../wing/sections';
import type { Vec3, WingParams, WingStyleOptions } from '../wing/types';
import type { FrameLocal, TiltRuleDraft, WingStationMount } from './types';

/** 单位矩阵。 */
const IDENTITY: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** 帧的方向矩阵（`Rz·Ry·Rx`）。 */
export function frameMat3(frame: FrameLocal): Mat3 {
  return eulerDegToMat3(frame.rotationDeg ?? [0, 0, 0]);
}

/** 帧矩阵 + 位置作用于点：`p' = R·p + t`。 */
export function transformFramePoint(frame: FrameLocal, point: Vec3): Vec3 {
  return addVec3(mat3Apply(frameMat3(frame), point), frame.position);
}

/** 矩阵 → 欧拉角（度，`R = Rz·Ry·Rx`）。处理万向锁（`|cos ry| ≈ 0`）。 */
export function mat3ToEulerDeg(m: Mat3): Vec3 {
  const sy = Math.max(-1, Math.min(1, -m[2][0]));
  const ry = Math.asin(sy);
  const cy = Math.cos(ry);
  if (Math.abs(cy) > 1e-8) {
    const rx = Math.atan2(m[2][1], m[2][2]);
    const rz = Math.atan2(m[1][0], m[0][0]);
    return [radToDeg(rx), radToDeg(ry), radToDeg(rz)];
  }
  // 万向锁：rz 置 0，rx 承担全部绕 Z 的旋转
  const rx = Math.atan2(-m[1][2], m[1][1]);
  return [radToDeg(rx), radToDeg(ry), 0];
}

/** 由矩阵 + 位置构造帧。 */
export function frameFromMat3(m: Mat3, position: Vec3): FrameLocal {
  return { position: [position[0], position[1], position[2]], rotationDeg: mat3ToEulerDeg(m) };
}

/**
 * 某站位处截面的局部姿态（位置 + 朝向），用于把旋翼/螺旋桨挂到机翼上。
 *
 * - 位置：前缘点 + 弦向偏移 + 法向偏移；
 * - 朝向：`[上反, −扭转, 0]`（先绕 +X 上反、再绕 +Y 消除扭转），
 *   使子部件的局部 `+Z` 与截面法向大致一致（概念布局足够，不做精确法向求解）。
 *
 * 弦向位置：`chordFraction = 0` 在前缘、`1` 在后缘（沿 −X 方向量取）。
 */
export function wingStationFrame(
  params: WingParams,
  mount: Pick<WingStationMount, 'stationMm' | 'chordFraction' | 'normalOffsetMm'>,
  options: { style?: WingStyleOptions; sectionCount?: number; distribution?: 'linear' | 'cosine' } = {},
): FrameLocal {
  const sections = resolveWingSections(params, options);
  if (sections.length === 0) {
    return { position: [0, mount.stationMm, 0], rotationDeg: [0, 0, 0] };
  }
  const station = mount.stationMm;
  // 找到该站位所在的段，线性插值前缘/扭转/上反
  let low = sections[0];
  let high = sections[0];
  for (let index = 1; index < sections.length; index += 1) {
    if (station >= sections[index - 1].stationSpan && station <= sections[index].stationSpan) {
      low = sections[index - 1];
      high = sections[index];
      break;
    }
  }
  if (station <= sections[0].stationSpan) {
    low = sections[0];
    high = sections[0];
  }
  if (station >= sections[sections.length - 1].stationSpan) {
    low = sections[sections.length - 1];
    high = low;
  }
  const denom = high.stationSpan - low.stationSpan;
  const t = denom > 1e-9 ? (station - low.stationSpan) / denom : 0;
  const chord = low.chord + (high.chord - low.chord) * t;
  const leX = low.leadingEdge[0] + (high.leadingEdge[0] - low.leadingEdge[0]) * t;
  const leY = low.leadingEdge[1] + (high.leadingEdge[1] - low.leadingEdge[1]) * t;
  const leZ = low.leadingEdge[2] + (high.leadingEdge[2] - low.leadingEdge[2]) * t;
  const twist = low.twistDeg + (high.twistDeg - low.twistDeg) * t;
  const dihedral = low.dihedralDeg + (high.dihedralDeg - low.dihedralDeg) * t;
  const fraction = Math.min(1, Math.max(0, mount.chordFraction));
  const normalOffset = mount.normalOffsetMm ?? 0;

  // 弦向偏移沿 −X（后缘方向）；法向偏移沿截面法向（近似 +Z，随上反/扭转倾斜）
  const chordOffset: Vec3 = [-chord * fraction, 0, 0];
  const normalVec: Vec3 = [
    0,
    -Math.sin(dihedralDegToRotXRad(dihedral)),
    Math.cos(dihedralDegToRotXRad(dihedral)),
  ];
  const position: Vec3 = [
    leX + chordOffset[0] + normalVec[0] * normalOffset,
    leY + chordOffset[1] + normalVec[1] * normalOffset,
    leZ + chordOffset[2] + normalVec[2] * normalOffset,
  ];
  return {
    position,
    rotationDeg: [dihedral, -twist, 0],
  };
}

/** 倾转角的限位夹紧（`minDeg ≤ angle ≤ maxDeg`）。 */
export function clampTiltAngle(rule: TiltRuleDraft, deg: number): number {
  const min = Number.isFinite(rule.minDeg) ? rule.minDeg : -180;
  const max = Number.isFinite(rule.maxDeg) ? rule.maxDeg : 180;
  return Math.min(max, Math.max(min, deg));
}

/** 按命名状态取角度（找不到时回退到当前角）。 */
export function tiltAngleOfState(rule: TiltRuleDraft, stateName: string): number {
  const state = rule.states?.find((item) => item.name === stateName);
  return state ? clampTiltAngle(rule, state.deg) : clampTiltAngle(rule, rule.tiltAngleDeg);
}

/** 返回改角度后的新规则（不改入参）。 */
export function withTiltAngle(rule: TiltRuleDraft, deg: number): TiltRuleDraft {
  return { ...rule, tiltAngleDeg: clampTiltAngle(rule, deg) };
}

/**
 * 倾转的刚性旋转矩阵：绕 `tiltAxis` 过 `pivotLocal` 旋转 `angleDeg`。
 * 转轴默认为 `[0,1,0]`：`+Z`（悬停推力向上）→ `+X`（巡航推力向前）为 `+90°`。
 */
export function tiltRotation(rule: TiltRuleDraft, angleDeg = rule.tiltAngleDeg): { matrix: Mat3; pivot: Vec3; angleDeg: number } {
  const angle = clampTiltAngle(rule, angleDeg);
  // 用三次基向量旋转拼出矩阵，复用同一段 Rodrigues 实现（避免第二套符号）
  const pivot: Vec3 = [0, 0, 0];
  const ex = rotateAboutAxis([1, 0, 0], pivot, rule.tiltAxis, angle);
  const ey = rotateAboutAxis([0, 1, 0], pivot, rule.tiltAxis, angle);
  const ez = rotateAboutAxis([0, 0, 1], pivot, rule.tiltAxis, angle);
  const matrix: Mat3 = [
    [ex[0], ey[0], ez[0]],
    [ex[1], ey[1], ez[1]],
    [ex[2], ey[2], ez[2]],
  ];
  return { matrix, pivot: rule.pivotLocal ?? [0, 0, 0], angleDeg: angle };
}

/**
 * 把成员（相对 `type:'tilt'` 父级的局部帧）放到世界/父级坐标系。
 *
 * `world = TiltParent ∘（绕 pivot 旋转 angle）∘ memberLocal`
 * 成员自身的 `frame` 与 `params` **不变**（E3 判据）。
 */
export function computeTiltedMemberFrame(
  tiltParent: FrameLocal,
  rule: TiltRuleDraft,
  member: FrameLocal,
  angleDeg = rule.tiltAngleDeg,
): FrameLocal {
  const { matrix, pivot } = tiltRotation(rule, angleDeg);
  const parentMat = frameMat3(tiltParent);
  // 成员位置：先绕 pivot 旋转，再由 tilt 父级变换
  const rotated = addVec3(mat3Apply(matrix, subVec3(member.position, pivot)), pivot);
  const position = addVec3(mat3Apply(parentMat, rotated), tiltParent.position);
  const rotation = mat3Multiply(parentMat, mat3Multiply(matrix, frameMat3(member)));
  return frameFromMat3(rotation, position);
}

/** 一组成员的倾转结果（不修改入参）。 */
export function computeTiltedMemberFrames(
  tiltParent: FrameLocal,
  rule: TiltRuleDraft,
  members: Readonly<Record<string, FrameLocal>>,
  angleDeg = rule.tiltAngleDeg,
): Record<string, FrameLocal> {
  const out: Record<string, FrameLocal> = {};
  for (const [key, frame] of Object.entries(members)) {
    out[key] = computeTiltedMemberFrame(tiltParent, rule, frame, angleDeg);
  }
  return out;
}

/** 两点距离。 */
function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * 刚性检查（07 §7.3 E3 判据）：切换倾转角后，成员两两距离的最大变化量。
 * 正确实现应为 0（浮点噪声量级）；返回 `{ maxDeviation, ok }`。
 */
export function checkTiltRigidity(
  tiltParent: FrameLocal,
  rule: TiltRuleDraft,
  members: Readonly<Record<string, FrameLocal>>,
  angleA = rule.neutralDeg,
  angleB = rule.tiltAngleDeg,
): { maxDeviation: number; ok: boolean } {
  const atA = computeTiltedMemberFrames(tiltParent, rule, members, angleA);
  const atB = computeTiltedMemberFrames(tiltParent, rule, members, angleB);
  const keys = Object.keys(members);
  let maxDeviation = 0;
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      const a = keys[i];
      const b = keys[j];
      const before = distance(atA[a].position, atA[b].position);
      const after = distance(atB[a].position, atB[b].position);
      maxDeviation = Math.max(maxDeviation, Math.abs(before - after));
    }
  }
  return { maxDeviation, ok: maxDeviation <= 1e-6 };
}

/**
 * 倾转轴方向的世界向量（供 04-AI 只读空间查询与 05 导出使用）。
 * @returns 单位向量（在 tilt 父级坐标系下旋转后的方向）
 */
export function tiltAxisWorld(tiltParent: FrameLocal, rule: TiltRuleDraft): Vec3 {
  const rotated = mat3Apply(frameMat3(tiltParent), rule.tiltAxis);
  const len = Math.hypot(rotated[0], rotated[1], rotated[2]);
  if (!(len > 1e-12)) return [0, 1, 0];
  return [rotated[0] / len, rotated[1] / len, rotated[2] / len];
}

/** 站位处的弦长（mm），供 UI 显示与 02 的机臂端点对齐。 */
export function wingChordAt(params: WingParams, stationMm: number): number {
  return chordAtStationFromParams(params, stationMm);
}

/** 倾转的符号自检：绕 +Y 正转 90° 后，成员局部 `+Z` 必须变成 `+X`（07 §5.1.4）。 */
export function tiltUnitZ(tiltParent: FrameLocal, rule: TiltRuleDraft, angleDeg = rule.tiltAngleDeg): Vec3 {
  const frame = computeTiltedMemberFrame(tiltParent, rule, { position: [0, 0, 0], rotationDeg: [0, 0, 0] }, angleDeg);
  return mat3Apply(frameMat3(frame), [0, 0, 1]);
}

/** 便于测试/调试：把度折算成弧度（保持与 wing/angles 同一常量）。 */
export const degToRadLocal = degToRad;
export const identityMat3 = IDENTITY;
