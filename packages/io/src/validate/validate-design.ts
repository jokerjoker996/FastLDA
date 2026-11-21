/**
 * 装配校验编排（`design.validate` 的纯逻辑实现，05 §5.4 / §5.6 / §6.2）。
 *
 * 调用约定：
 * - 输入是**不可变快照**（`{document, revision}`）+ 由调用方提供的测量/哈希上下文；
 * - 输出是 `fastlda.validate-report/v1` 对象，**不写文档、不进撤销历史**；
 * - 时钟与耗时由调用方注入（内核不读 `Date.now()`，06 R-B）。
 */

import { buildValidationModel, type ValidationModel } from './context'
import { buildValidateReport, filterResultsByGroups, type ValidateReport, type ValidateResultItem } from './report'
import {
  runAxisRules,
  runBboxRules,
  runDiscRules,
  runGroundRules,
  runIntegrityRules,
  runMountRules,
  runOverlapRules,
  runUnitRules
} from './rules'
import type { DesignSnapshotInput, ValidationContext } from '../design/types'

export type ValidateLevel = 'quick' | 'commit' | 'deep'

export interface ValidateDesignOptions {
  context: ValidationContext
  level?: ValidateLevel
  /** 只跑这些分组（`design.validate` 的 6 个对外名字：unit/range/overlap/disc_gap/duct_gap/ground） */
  checks?: readonly string[]
  /** ISO 时间（注入） */
  generatedAt?: string
  /** 开始/结束的毫秒时间（注入；用于 `timing`） */
  startedAtMs?: number
  finishedAtMs?: number
  /** 规则包名（写进报告 provenance） */
  profileName?: string
}

export interface ValidateDesignResult {
  report: ValidateReport
  model: ValidationModel
}

const DEFAULT_PROFILE = 'concept-default'

export function validateDesign(
  snapshot: DesignSnapshotInput,
  options: ValidateDesignOptions
): ValidateDesignResult {
  const level = options.level ?? 'commit'
  const context: ValidationContext = { ...options.context }
  if (context.currentRevision === undefined) context.currentRevision = snapshot.revision

  const model = buildValidationModel(snapshot.document, context.metrics)
  const runOptions = { level, context }

  const results: ValidateResultItem[] = []
  results.push(...runUnitRules(model, runOptions).results)
  results.push(...runAxisRules(model, runOptions).results)
  results.push(...runMountRules(model, runOptions).results)
  results.push(...runBboxRules(model, runOptions).results)
  results.push(...runDiscRules(model, runOptions).results)
  results.push(...runGroundRules(model, runOptions).results)
  if (level !== 'quick' || options.checks?.includes('overlap')) {
    results.push(...runOverlapRules(model, runOptions).results)
  }
  results.push(...runIntegrityRules(model, runOptions).results)

  const filtered = filterResultsByGroups(results, options.checks)
  const profileName = options.profileName ?? context.profileName ?? DEFAULT_PROFILE

  const timing =
    options.startedAtMs !== undefined && options.finishedAtMs !== undefined
      ? { totalMs: Math.max(0, options.finishedAtMs - options.startedAtMs) }
      : undefined

  const report = buildValidateReport({
    results: filtered,
    snapshot: {
      revision: snapshot.revision,
      ...(context.expectedDocHash === undefined ? {} : { docHash: context.expectedDocHash }),
      ...(context.assetHashes === undefined ? {} : { assetHashes: Object.values(context.assetHashes) })
    },
    profileName,
    ...(options.generatedAt === undefined ? {} : { generatedAt: options.generatedAt }),
    ...(timing === undefined ? {} : { timing })
  })

  return { report, model }
}

/**
 * 导出前的门禁：只回答"能不能写目标文件"，**不修改设计**。
 *
 * 05 §5.7 A 第 5 条要求导出前做回读校验；本函数是"校验侧门禁"，
 * 与格式级回读（`exchange/verify.ts`）互补。
 */
export function exportGate(
  report: ValidateReport,
  options: { allowErrors?: boolean } = {}
): { allowed: boolean; reason?: string } {
  if (report.summary.error === 0) return { allowed: true }
  if (options.allowErrors) return { allowed: true }
  return {
    allowed: false,
    reason: `校验发现 ${report.summary.error} 个错误，导出已中止（可先修复或选择"仍然导出"）`
  }
}
