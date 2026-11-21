/**
 * 错误码 / 警告码 / 检查结果 → 界面文案（01 §5.6.5 的映射表，03 §5.12 的呈现规则）。
 *
 * 硬约束：
 * - 底栏只放**一行**、≤ 40 汉字（03 S-2）；文案格式固定为「发生了什么 + 一句怎么改」（S-7）。
 * - 详细解释一律进帮助，`helpAnchor` 用完整式 `help/<域>/<项>`；界面**不硬编码**检查项的 anchor
 *   （检查项的 anchor 只从 05 的 `checker.registry` 取），这里只放界面自己的错误码锚点与帮助页锚点。
 * - 证据分级只有四种，`degraded` / `skipped` 必须给出「降级 / 未检查」字样，禁止「通过」措辞（S-9）。
 */

import type { CheckReportLike, CommandResultLike, EvidenceLevel, Severity, WarningLike } from '../ports'

export interface MessageSpec {
  /** 底栏一行。 */
  bottomLine: string
  /** 帮助深链（包含 `help/` 前缀的完整式）。 */
  helpAnchor: string
  /** 右栏/字段旁的一句动作（可与底栏不同，允许长一点）。 */
  fieldHint?: string
}

const ERROR_MESSAGES: Record<string, MessageSpec> = {
  E_SCALE_NOT_ALLOWED: { bottomLine: '该部件不支持整体缩放', helpAnchor: 'help/params/scale-rules', fieldHint: '改用主尺寸参数（直径/长度/展长）' },
  E_SCALE_NOT_UNIFORM: { bottomLine: '只支持等比缩放', helpAnchor: 'help/params/scale-rules', fieldHint: '三个分量必须相等' },
  E_INVALID_PARAM: { bottomLine: '参数值不合法', helpAnchor: 'help/params/overview', fieldHint: '请输入合法区间内的数值' },
  E_IMMUTABLE_FIELD: { bottomLine: '该字段不可修改', helpAnchor: 'help/params/overview', fieldHint: 'id / type / schema 为只读字段' },
  E_UNKNOWN_COMPONENT: { bottomLine: '目标部件已不存在', helpAnchor: 'help/errors/overview', fieldHint: '重新选择部件' },
  E_UNKNOWN_COMMAND: { bottomLine: '内部错误：未知操作', helpAnchor: 'help/errors/overview', fieldHint: '请报告缺陷' },
  E_CYCLE: { bottomLine: '不能把部件移到自己的子级下', helpAnchor: 'help/errors/cycle', fieldHint: '换一个目标父级' },
  E_DANGLING_LINK: { bottomLine: '参数链接已失效', helpAnchor: 'help/params/links', fieldHint: '断开链接后重新建立' },
  E_RELATION_MEMBER_MISSING: { bottomLine: '布局关系成员不完整', helpAnchor: 'help/params/relations', fieldHint: '补齐成员或删除该关系' },
  E_INVALID_TRANSACTION: { bottomLine: '内部错误：事务冲突', helpAnchor: 'help/errors/overview', fieldHint: '通常可重试' },
  E_INVARIANT: { bottomLine: '设计数据不一致', helpAnchor: 'help/errors/overview', fieldHint: '撤销上一步并报告缺陷' },
  E_WING_MODE: { bottomLine: '当前翼面模式不支持该操作', helpAnchor: 'help/params/wing-mode', fieldHint: '先转为截面编辑' },
  E_WING_MODE_CONFIRM: { bottomLine: '退回模板会丢弃已改截面', helpAnchor: 'help/params/wing-mode', fieldHint: '确认后才会切换' },
  E_SECTION_ORDER: { bottomLine: '截面站位必须递增', helpAnchor: 'help/params/wing-sections', fieldHint: '调整该截面的展向站位' },
  E_AIRFOIL_MISSING: { bottomLine: '翼型缺失', helpAnchor: 'help/params/airfoil', fieldHint: '重新选择翼型' },
  E_AIRFOIL_LICENSE: { bottomLine: '该翼型缺少来源许可，无法使用', helpAnchor: 'help/license/assets', fieldHint: '换用有许可的翼型' },
  E_REVISION_CONFLICT: { bottomLine: '设计已更新，请重试', helpAnchor: 'help/errors/revision', fieldHint: '保留当前输入，重新生成预览' },
  E_PREVIEW_STALE: { bottomLine: '预览已过期', helpAnchor: 'help/errors/revision', fieldHint: '重新生成预览' },
  E_PREVIEW_NOT_FOUND: { bottomLine: '预览已失效', helpAnchor: 'help/errors/revision', fieldHint: '重新生成预览' },
  E_INTERNAL: { bottomLine: '内部错误', helpAnchor: 'help/errors/overview', fieldHint: '撤销上一步；报告缺陷并附版本号' },
  /** 传输层（IPC/主进程）失败：不是设计命令错误码，但必须同样可定位。 */
  E_IPC: { bottomLine: '与主进程通信失败', helpAnchor: 'help/errors/io', fieldHint: '检查磁盘与权限后重试' },
  E_BRIDGE_UNAVAILABLE: { bottomLine: '文件功能不可用', helpAnchor: 'help/errors/io', fieldHint: '当前环境未连接桌面主进程' },
}

const WARNING_MESSAGES: Record<string, MessageSpec> = {
  W_LINK_OVERRIDDEN: { bottomLine: '该参数已断开链接', helpAnchor: 'help/params/links', fieldHint: '可恢复链接' },
  W_UNBOUND_MOUNT: { bottomLine: '部件未绑定安装点', helpAnchor: 'help/params/mount', fieldHint: '指定安装点' },
  W_ANCHOR_MISMATCH: { bottomLine: '与父级安装点有偏差', helpAnchor: 'help/params/mount', fieldHint: '可贴合到锚点' },
  W_GENERATOR_STALE: { bottomLine: '几何按新生成器重建', helpAnchor: 'help/params/geometry', fieldHint: '—' },
  W_NONUNIFORM_REJECTED: { bottomLine: '已按等比处理', helpAnchor: 'help/params/scale-rules', fieldHint: '只接受等比缩放' },
  W_ASSET_LICENSE_MISSING: { bottomLine: '资产缺少许可，已拒绝入库', helpAnchor: 'help/license/assets', fieldHint: '补充许可字段后重试' },
  W_AUTOSAVE_FAILED: { bottomLine: '自动保存失败', helpAnchor: 'help/errors/io', fieldHint: '请另存为' },
}

const FALLBACK_ERROR: MessageSpec = {
  bottomLine: '操作未完成',
  helpAnchor: 'help/errors/overview',
  fieldHint: '撤销上一步后重试',
}

const FALLBACK_WARNING: MessageSpec = {
  bottomLine: '已提交，但有提示',
  helpAnchor: 'help/errors/overview',
}

export function messageForError(code: string | undefined): MessageSpec {
  if (!code) return FALLBACK_ERROR
  return ERROR_MESSAGES[code] ?? FALLBACK_ERROR
}

export function messageForWarning(code: string): MessageSpec {
  return WARNING_MESSAGES[code] ?? FALLBACK_WARNING
}

/** 底栏一行：成功时给"做了什么"，失败时给"发生了什么 + 怎么看"。 */
export interface BottomMessage {
  text: string
  tone: 'info' | 'success' | 'warning' | 'error'
  /** 可点击定位的帮助锚点（不硬编码检查项 anchor）。 */
  helpAnchor?: string
  /** 可点击定位的部件（错误 refs）。 */
  componentId?: string
  param?: string
}

/** 截断到 ≤ 40 汉字（S-2），用省略号收尾。 */
export function clampBottomLine(text: string, max = 40): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

export function bottomFromResult(result: CommandResultLike, label?: string): BottomMessage {
  if (!result.ok) {
    const spec = messageForError(result.error?.code)
    return {
      text: clampBottomLine(spec.bottomLine),
      tone: 'error',
      helpAnchor: spec.helpAnchor,
      componentId: result.error?.refs?.componentId,
      param: result.error?.refs?.param,
    }
  }
  const warnings = result.warnings ?? []
  if (warnings.length > 0) {
    const first = warnings[0] as WarningLike
    const spec = messageForWarning(first.code)
    return {
      text: clampBottomLine(warnings.length > 1 ? `${spec.bottomLine}（共 ${warnings.length} 项）` : spec.bottomLine),
      tone: 'warning',
      helpAnchor: spec.helpAnchor,
      componentId: first.refs?.componentId,
      param: first.refs?.param,
    }
  }
  return { text: clampBottomLine(label ?? `已提交，版本 ${result.revision}`), tone: 'success' }
}

// ───────────────────────────── 检查结果（05 §5.2 / 03 §5.12） ─────────────────────────────

export const EVIDENCE_LABEL: Record<EvidenceLevel, { badge: string; allowed: string; forbidden: string }> = {
  'geometric-verified': { badge: '已验证（几何）', allowed: '已验证', forbidden: '' },
  'geometric-approximate': { badge: '近似（几何）', allowed: '近似判定', forbidden: '已验证、合格' },
  degraded: { badge: '降级', allowed: '输入不足，判定已降级', forbidden: '通过、合格、已验证' },
  skipped: { badge: '未检查', allowed: '该项未执行', forbidden: '通过' },
}

export const SEVERITY_LABEL: Record<Severity, string> = {
  error: '错误',
  warning: '警告',
  info: '提示',
}

export interface CheckSummary {
  /** 底栏一行（含降级/未检查字样，A-24）。 */
  text: string
  tone: 'info' | 'warning' | 'error'
  errorCount: number
  warningCount: number
  infoCount: number
  degradedCount: number
  skippedCount: number
}

export function summarizeChecks(report: CheckReportLike | null): CheckSummary {
  if (!report) {
    return { text: '尚未检查', tone: 'info', errorCount: 0, warningCount: 0, infoCount: 0, degradedCount: 0, skippedCount: 0 }
  }
  let errorCount = 0
  let warningCount = 0
  let infoCount = 0
  let degradedCount = 0
  let skippedCount = 0
  for (const issue of report.issues) {
    if (issue.severity === 'error') errorCount += 1
    else if (issue.severity === 'warning') warningCount += 1
    else infoCount += 1
    if (issue.evidenceLevel === 'degraded') degradedCount += 1
    if (issue.evidenceLevel === 'skipped') skippedCount += 1
  }
  const total = report.issues.length
  if (total === 0) {
    return { text: '检查通过，0 项', tone: 'info', errorCount: 0, warningCount: 0, infoCount: 0, degradedCount: 0, skippedCount: 0 }
  }
  const top = errorCount > 0 ? '错误' : warningCount > 0 ? '警告' : '提示'
  const topCount = errorCount > 0 ? errorCount : warningCount > 0 ? warningCount : infoCount
  const extras: string[] = []
  if (degradedCount > 0) extras.push(`含降级 ${degradedCount} 项`)
  if (skippedCount > 0) extras.push(`含未检查 ${skippedCount} 项`)
  const text = `${top} ${topCount} 项，共 ${total} 项${extras.length > 0 ? `（${extras.join('，')}）` : ''}`
  const tone: CheckSummary['tone'] = errorCount > 0 ? 'error' : warningCount > 0 ? 'warning' : 'info'
  return { text: clampBottomLine(text, 40), tone, errorCount, warningCount, infoCount, degradedCount, skippedCount }
}

/** `measured: null` 必须显示「未计算」，绝不显示 0（05 A-31 / 03 A-31）。 */
export function formatMeasured(measured: { name: string; value: number; unit?: string } | null): string {
  if (!measured) return '未计算'
  const unit = measured.unit ?? ''
  const value = Number.isFinite(measured.value) ? Math.round(measured.value * 1000) / 1000 : null
  if (value === null) return '未计算'
  return `${measured.name} ${value}${unit ? ` ${unit}` : ''}`
}
