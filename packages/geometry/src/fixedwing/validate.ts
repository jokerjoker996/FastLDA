/**
 * 复合布局校验：把 07 §5.3 / §6.5 与 01 的结构不变量落成可测函数
 * ---------------------------------------------------------------------------
 * 检查的是**布局关系**（父子、镜像、倾转、站位安装），翼面自身的几何不变量
 * 仍由 `wing/validate.ts` 负责——这里只调用它，不重复实现阈值。
 *
 * 所有判据来自报告与 01 定稿；本文件不发明新的工程阈值。
 */

import { validateWingParams } from '../wing/validate';
import type { WingIssue } from '../wing/validate';
import { resolveWingSections } from '../wing/sections';
import { clampTiltAngle } from './tilt';
import type { CompositeLayoutDraft, TiltRuleDraft } from './types';

/** 复合布局问题码。 */
export type CompositeIssueCode =
  | 'E_COMPOSITE_DUPLICATE_KEY'
  | 'E_COMPOSITE_PARENT'
  | 'E_COMPOSITE_TILT_MEMBER'
  | 'E_COMPOSITE_TILT_RANGE'
  | 'E_COMPOSITE_MOUNT'
  | 'E_COMPOSITE_WING_PARAMS'
  | 'W_COMPOSITE_WING_PARAMS'
  | 'W_COMPOSITE_VTAIL_FRAME'
  | 'W_COMPOSITE_MOUNT_STATION'
  | 'W_COMPOSITE_ROLE_ON_NON_WING'
  | 'W_COMPOSITE_TILT_NO_PARENT'
  | 'W_COMPOSITE_MIRROR_MEMBER';

export interface CompositeIssue {
  code: CompositeIssueCode
  severity: 'error' | 'warning'
  message: string
  componentKey?: string
  relationKey?: string
}

/** 是否有阻断性错误。 */
export function hasCompositeErrors(issues: readonly CompositeIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}

/** 校验倾转规则本身（转轴非零、限位包含设计姿态、状态角在限位内）。 */
export function validateTiltRule(rule: TiltRuleDraft): CompositeIssue[] {
  const issues: CompositeIssue[] = [];
  const axis = rule.tiltAxis ?? [0, 1, 0];
  const axisLength = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(axisLength > 1e-9)) {
    issues.push({ code: 'E_COMPOSITE_TILT_RANGE', severity: 'error', message: '倾转转轴为零向量' });
  }
  if (!(rule.minDeg <= rule.maxDeg)) {
    issues.push({
      code: 'E_COMPOSITE_TILT_RANGE',
      severity: 'error',
      message: `倾转限位非法：minDeg ${rule.minDeg} > maxDeg ${rule.maxDeg}`,
    });
  }
  if (rule.tiltAngleDeg < rule.minDeg - 1e-9 || rule.tiltAngleDeg > rule.maxDeg + 1e-9) {
    issues.push({
      code: 'E_COMPOSITE_TILT_RANGE',
      severity: 'error',
      message: `设计姿态 ${rule.tiltAngleDeg}° 超出限位 [${rule.minDeg}, ${rule.maxDeg}]`,
    });
  }
  if (clampTiltAngle(rule, rule.neutralDeg) !== rule.neutralDeg) {
    issues.push({
      code: 'W_COMPOSITE_TILT_NO_PARENT',
      severity: 'warning',
      message: `中立位 ${rule.neutralDeg}° 超出限位，切换状态时会被夹紧`,
    });
  }
  for (const state of rule.states ?? []) {
    if (state.deg < rule.minDeg - 1e-9 || state.deg > rule.maxDeg + 1e-9) {
      issues.push({
        code: 'E_COMPOSITE_TILT_RANGE',
        severity: 'error',
        message: `命名姿态 ${state.name} = ${state.deg}° 超出限位 [${rule.minDeg}, ${rule.maxDeg}]`,
      });
    }
  }
  return issues;
}

/** 校验整份复合布局草稿。 */
export function validateCompositeLayout(layout: CompositeLayoutDraft): CompositeIssue[] {
  const issues: CompositeIssue[] = [];
  const keys = new Set<string>();
  const byKey = new Map<string, CompositeLayoutDraft['components'][number]>();

  for (const component of layout.components) {
    if (!component.key) {
      issues.push({ code: 'E_COMPOSITE_DUPLICATE_KEY', severity: 'error', message: '草稿部件缺少 key' });
      continue;
    }
    if (keys.has(component.key)) {
      issues.push({
        code: 'E_COMPOSITE_DUPLICATE_KEY',
        severity: 'error',
        message: `草稿部件 key 重复：${component.key}`,
        componentKey: component.key,
      });
    }
    keys.add(component.key);
    byKey.set(component.key, component);
  }

  // ① 父子引用 + 类型/参数一致性
  for (const component of layout.components) {
    if (component.parentKey !== null && !byKey.has(component.parentKey)) {
      issues.push({
        code: 'E_COMPOSITE_PARENT',
        severity: 'error',
        message: `部件 ${component.key} 的父级 ${component.parentKey} 不存在`,
        componentKey: component.key,
      });
    }
    if (component.type === 'wing') {
      if (!component.wingParams) {
        issues.push({
          code: 'E_COMPOSITE_WING_PARAMS',
          severity: 'error',
          message: `翼面部件 ${component.key} 缺少 wingParams`,
          componentKey: component.key,
        });
      } else {
        const wingIssues: WingIssue[] = validateWingParams(component.wingParams);
        for (const wingIssue of wingIssues) {
          issues.push({
            code: wingIssue.severity === 'error' ? 'E_COMPOSITE_WING_PARAMS' : 'W_COMPOSITE_WING_PARAMS',
            severity: wingIssue.severity === 'error' ? 'error' : 'warning',
            message: `翼面 ${component.key}：${wingIssue.message}`,
            componentKey: component.key,
          });
        }
      }
      // 垂尾：展向轴必须转到 +Z（01 §5.6.4）
      if (component.role === 'v_tail') {
        const rotation = component.frame?.rotationDeg ?? [0, 0, 0];
        if (Math.abs(rotation[0] - 90) > 1e-6) {
          issues.push({
            code: 'W_COMPOSITE_VTAIL_FRAME',
            severity: 'warning',
            message: `垂尾 ${component.key} 的 frame.rotationDeg[0] = ${rotation[0]}°，通常应为 90°（展向 +Y → +Z）`,
            componentKey: component.key,
          });
        }
      }
    } else if (component.wingParams) {
      issues.push({
        code: 'W_COMPOSITE_ROLE_ON_NON_WING',
        severity: 'warning',
        message: `非翼面部件 ${component.key} 不应带 wingParams`,
        componentKey: component.key,
      });
    }
    if (component.role && component.type !== 'wing') {
      issues.push({
        code: 'W_COMPOSITE_ROLE_ON_NON_WING',
        severity: 'warning',
        message: `role 只能出现在 type:'wing' 上（01 不变量 I14），但 ${component.key} 是 ${component.type}`,
        componentKey: component.key,
      });
    }
  }

  // ② 关系：成员存在、倾转规则合法、镜像成员有效
  for (const relation of layout.relations) {
    if (relation.memberKeys.length === 0) {
      issues.push({
        code: 'E_COMPOSITE_TILT_MEMBER',
        severity: 'error',
        message: `关系 ${relation.key} 没有成员`,
        relationKey: relation.key,
      });
    }
    for (const memberKey of relation.memberKeys) {
      if (!byKey.has(memberKey)) {
        issues.push({
          code: relation.kind === 'mirror' ? 'W_COMPOSITE_MIRROR_MEMBER' : 'E_COMPOSITE_TILT_MEMBER',
          severity: relation.kind === 'mirror' ? 'warning' : 'error',
          message: `关系 ${relation.key} 的成员 ${memberKey} 不存在`,
          relationKey: relation.key,
        });
      }
    }
    if (relation.kind === 'tilt') {
      const rule = relation.rule as unknown as TiltRuleDraft;
      if (!rule || !Array.isArray(rule.tiltAxis)) {
        issues.push({
          code: 'E_COMPOSITE_TILT_RANGE',
          severity: 'error',
          message: `倾转关系 ${relation.key} 缺少 tiltAxis`,
          relationKey: relation.key,
        });
      } else {
        for (const tiltIssue of validateTiltRule(rule)) {
          issues.push({ ...tiltIssue, relationKey: relation.key });
        }
      }
      // 成员是否挂在 type:'tilt' 父级下（01 §5.6.4 第 3 条）
      const hasTiltParent = relation.memberKeys.some((key) => byKey.get(key)?.type === 'tilt');
      if (!hasTiltParent) {
        issues.push({
          code: 'W_COMPOSITE_TILT_NO_PARENT',
          severity: 'warning',
          message: `倾转关系 ${relation.key} 没有 type:'tilt' 纯变换父级成员`,
          relationKey: relation.key,
        });
      }
    }
  }

  // ③ 站位安装：目标翼面存在、站位在展长范围内
  for (const component of layout.components) {
    if (!component.mount) continue;
    const wing = byKey.get(component.mount.wingKey);
    if (!wing || wing.type !== 'wing' || !wing.wingParams) {
      issues.push({
        code: 'E_COMPOSITE_MOUNT',
        severity: 'error',
        message: `部件 ${component.key} 的 mount 指向不存在的翼面 ${component.mount.wingKey}`,
        componentKey: component.key,
      });
      continue;
    }
    const sections = resolveWingSections(wing.wingParams);
    const halfSpan = sections[sections.length - 1]?.stationSpan ?? 0;
    if (component.mount.stationMm < 0 || component.mount.stationMm > halfSpan + 1e-6) {
      issues.push({
        code: 'W_COMPOSITE_MOUNT_STATION',
        severity: 'warning',
        message: `部件 ${component.key} 的站位 ${component.mount.stationMm} mm 超出翼面单侧展长 ${halfSpan} mm`,
        componentKey: component.key,
      });
    }
    if (component.mount.chordFraction < 0 || component.mount.chordFraction > 1) {
      issues.push({
        code: 'E_COMPOSITE_MOUNT',
        severity: 'error',
        message: `部件 ${component.key} 的 chordFraction ${component.mount.chordFraction} 超出 [0,1]`,
        componentKey: component.key,
      });
    }
  }

  return issues;
}
