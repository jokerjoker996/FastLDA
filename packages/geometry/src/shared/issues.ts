/**
 * 问题码与严重级别。
 *
 * 约定（对齐 01 §5.5 的 `CommandWarning` / `CommandError` 与 02 §5.4 的
 * `geometry.validate(component) -> {issues:[{code,severity,locator,detail}]}`）：
 * - `code` 给程序判断，`locator` 给界面跳转，`detail` 给人读；
 * - 本包只**报告**问题，不改文档、不抛异常（`buildAsset` 这类"必须拒绝"的入口除外，
 *   它抛 `GeometryError`，其 `code` 取自同一枚举）。
 */

import type { WingIssueCode } from '../wing/validate'

export type IssueSeverity = 'error' | 'warning' | 'info'

export type GeometryIssueCode =
  // 模板 / 参数
  | 'TEMPLATE_UNKNOWN'
  | 'PARAM_UNKNOWN'
  | 'PARAM_TYPE_MISMATCH'
  | 'PARAM_OUT_OF_RANGE'
  | 'PARAM_REQUIRED_MISSING'
  // 锚点 / 安装
  | 'ANCHOR_MISSING'
  | 'ANCHOR_DIRECTION_DEGENERATE'
  | 'BINDING_UNBOUND'
  // 缩放（02 §5.7）
  | 'NON_UNIFORM_SCALE_FORBIDDEN'
  | 'NON_UNIFORM_SCALE_USE_PARAMETERS'
  | 'SCALE_NON_UNIFORM_ASSET'
  | 'SCALE_NON_POSITIVE'
  | 'SCALE_OUT_OF_RANGE'
  /**
   * 与 05 的 `W_SCHEMA_FRAME_SCALE` **同名同义**（交换校验 2026-11-20 的守卫）：
   * 参数化部件（有 `geometry.templateId`）却带 `frame.scale` → 尺寸存在两套真相。
   * 严重级别固定为 warning：不阻断事务，但两边的包围盒/锚点自检会因此互相矛盾。
   */
  | 'W_SCHEMA_FRAME_SCALE'
  // 网格
  | 'MESH_NOT_CLOSED'
  | 'MESH_NON_MANIFOLD'
  | 'MESH_DEGENERATE_TRIANGLES'
  | 'MESH_INCONSISTENT_WINDING'
  // 截面 / 放样
  | 'SECTION_COUNT_OUT_OF_RANGE'
  | 'SECTION_STATION_NOT_MONOTONIC'
  | 'SECTION_SIZE_NON_POSITIVE'
  | 'SECTION_RECENTERED'
  | 'CUSTOM_LOOP_INVALID'
  | 'AIRFOIL_MISSING'
  | 'LOFT_RING_MISMATCH'
  // 涵道
  | 'DUCT_PROFILE_TAPERED'
  | 'DUCT_TIPCLEARANCE_NEGATIVE'
  // 属性 / 替换
  | 'LICENSE_FIELD_MISSING'
  | 'ASSET_LICENSE_UNKNOWN'
  | 'CALIBRATION_UNCONFIRMED'
  | 'CALIBRATION_UNITS_MISSING'
  | 'CALIBRATION_NON_UNIFORM'
  | 'MEASURED_DIMENSION_MISMATCH'
  | 'ASSET_FORMAT_UNSUPPORTED'
  // 关系
  | 'MIRROR_PLANE_UNSUPPORTED'
  | 'ARRAY_COUNT_INVALID'
  | 'RELATION_MEMBER_MISSING'
  // 翼面专用校验码复用 wing/validate 的单一类型来源
  | WingIssueCode
  | 'W_WING_GEOMETRY'

export interface GeometryIssue {
  code: GeometryIssueCode
  severity: IssueSeverity
  /** 定位串，例如 `templates/rot.prop/params/bladeCount`、`anchors/mount`。 */
  locator: string
  detail: string
}

/** 供"必须拒绝"的入口使用（资产入库、导入计划）。 */
export class GeometryError extends Error {
  readonly code: GeometryIssueCode
  readonly issues: GeometryIssue[]

  constructor(code: GeometryIssueCode, detail: string, issues: GeometryIssue[] = [], locator = '') {
    super(`[${code}] ${detail}`)
    this.name = 'GeometryError'
    this.code = code
    this.issues = issues.length > 0 ? issues : [{ code, severity: 'error', locator, detail }]
  }
}

export function issue(
  code: GeometryIssueCode,
  severity: IssueSeverity,
  locator: string,
  detail: string
): GeometryIssue {
  return { code, severity, locator, detail }
}

export function hasError(issues: readonly GeometryIssue[]): boolean {
  return issues.some((i) => i.severity === 'error')
}

export function issuesByCode(issues: readonly GeometryIssue[], code: GeometryIssueCode): GeometryIssue[] {
  return issues.filter((i) => i.code === code)
}
