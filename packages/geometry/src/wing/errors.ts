/**
 * 翼面错误类型
 * ---------------------------------------------------------------------------
 * `code` 直接取 01 §5.6.5 的错误码（`E_WING_MODE` / `E_SECTION_ORDER` /
 * `E_AIRFOIL_MISSING` / `E_AIRFOIL_LICENSE` / `E_INVALID_PARAM` / `E_INVARIANT`），
 * 这样界面既能显示，也能按码做跳转与按钮（"转为截面编辑"等）。
 */

import type { WingRole } from './types';

/** 翼面错误码（01 §5.6.5 的闭合集合中与翼面相关的部分）。 */
export type WingErrorCode =
  | 'E_WING_MODE'
  | 'E_WING_MODE_CONFIRM'
  | 'E_SECTION_ORDER'
  | 'E_INVALID_PARAM'
  | 'E_AIRFOIL_MISSING'
  | 'E_AIRFOIL_LICENSE'
  | 'E_INVARIANT';

/** 翼面子域异常。 */
export class WingError extends Error {
  readonly code: WingErrorCode;
  /** 界面定位信息（部件/参数/截面）。 */
  readonly refs?: { componentId?: string; param?: string; sid?: string };

  constructor(code: WingErrorCode, message: string, refs?: WingError['refs']) {
    super(message);
    this.name = 'WingError';
    this.code = code;
    this.refs = refs;
  }
}

/** 角色默认值（角色只影响默认参数与 UI 分组，不影响几何算法，07 §5.1.1）。 */
export interface WingRoleDefaults {
  role: WingRole;
  label: string;
  span: number;
  rootChord: number;
  tipChord: number;
  sweepDeg: number;
  dihedralDeg: number;
  twistDeg: number;
  incidenceDeg: number;
  /** 垂尾需要 `frame.rotationDeg = [90,0,0]` 把展向轴转到 +Z（01 §5.6.4）。 */
  frameRotationDeg: [number, number, number];
  /** 垂尾默认上下翻转翼型（厚度方向朝 +Y）。 */
  airfoilInvert: boolean;
}

/** 首版默认值（07 §6.3 + 01 §5.6.4 的垂尾约定）。 */
export const WING_ROLE_DEFAULTS: Record<WingRole, WingRoleDefaults> = {
  main_wing: {
    role: 'main_wing',
    label: '主翼',
    span: 3000,
    rootChord: 800,
    tipChord: 480,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    frameRotationDeg: [0, 0, 0],
    airfoilInvert: false,
  },
  h_tail: {
    role: 'h_tail',
    label: '平尾',
    span: 1200,
    rootChord: 420,
    tipChord: 260,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    frameRotationDeg: [0, 0, 0],
    airfoilInvert: false,
  },
  v_tail: {
    role: 'v_tail',
    label: '垂尾',
    span: 900,
    rootChord: 520,
    tipChord: 300,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    // 展向 +Y → +Z：绕 X 轴 90°（右手定则：+Y 转向 +Z）
    frameRotationDeg: [90, 0, 0],
    airfoilInvert: true,
  },
  canard: {
    role: 'canard',
    label: '鸭翼',
    span: 900,
    rootChord: 380,
    tipChord: 220,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    frameRotationDeg: [0, 0, 0],
    airfoilInvert: false,
  },
  winglet: {
    role: 'winglet',
    label: '翼梢小翼',
    span: 500,
    rootChord: 260,
    tipChord: 120,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    // 小翼通常是竖直/大上反片，装到主翼翼尖后由用户调整
    frameRotationDeg: [0, 0, 0],
    airfoilInvert: false,
  },
  strut: {
    role: 'strut',
    label: '撑杆',
    span: 1400,
    rootChord: 120,
    tipChord: 80,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    frameRotationDeg: [0, 0, 0],
    airfoilInvert: false,
  },
};
