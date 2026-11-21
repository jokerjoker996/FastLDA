/**
 * 文档迁移链骨架（05 §5.1 第 2 条 / 06 §5.5 ① / R4-A11）。
 *
 * 规则（不可通融）：
 * - **只做单向升级**：旧版本读新版本必须明确拒绝（`E_SCHEMA_TOO_NEW`），不做"尽力解析"；
 * - 迁移器是纯函数：不读时钟、不读磁盘、**不改 `documentId`**、不丢未知字段；
 * - 每一级迁移都必须有黄金样例（`tests/fixtures/legacy/`），缺一个就不许升版本；
 * - 迁移失败**不得覆盖原文件**（加载顺序：解析 → 判版本 → 逐级迁移 → 校验 → 交内核）。
 */

import { isRecord, type PlainRecord } from '../util/guards'
import { CURRENT_SCHEMA_VERSION } from './types'

export interface MigrationStep {
  /** 源 `schemaVersion`（迁移执行后变为 `from + 1`） */
  from: number
  /** 迁移函数：输入输出都是普通对象，**不重建对象**（保留未知字段） */
  migrate: (document: PlainRecord) => PlainRecord
  /** 变更说明（写进加载日志与迁移测试） */
  note: string
}

/**
 * 首版没有历史版本，迁移链为空——但入口必须存在且被测试覆盖，
 * 否则"下一个 schemaVersion"到来时又会临时发明一套加载顺序。
 */
export const DEFAULT_MIGRATIONS: readonly MigrationStep[] = []

export interface MigrationOptions {
  steps?: readonly MigrationStep[]
  targetVersion?: number
}

export interface MigrationSuccess {
  ok: true
  document: PlainRecord
  /** 迁移前的版本号 */
  fromVersion: number
  /** 已应用的级数 */
  applied: number
  /** 每级变更说明（按顺序） */
  notes: string[]
}

export interface MigrationFailure {
  ok: false
  code: 'E_SCHEMA_TOO_NEW' | 'E_SCHEMA_VERSION' | 'E_SCHEMA_MIGRATION_MISSING' | 'E_SCHEMA_MIGRATION_FAILED'
  message: string
  fromVersion: number
}

export type MigrationResult = MigrationSuccess | MigrationFailure

export function migrateDocument(input: unknown, options: MigrationOptions = {}): MigrationResult {
  const targetVersion = options.targetVersion ?? CURRENT_SCHEMA_VERSION
  const steps = options.steps ?? DEFAULT_MIGRATIONS

  if (!isRecord(input)) {
    return {
      ok: false,
      code: 'E_SCHEMA_VERSION',
      message: '设计文档根节点必须是对象',
      fromVersion: 0
    }
  }

  const rawVersion = input['schemaVersion']
  if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 1) {
    return {
      ok: false,
      code: 'E_SCHEMA_VERSION',
      message: `schemaVersion 必须是 ≥1 的整数，当前为 ${String(rawVersion)}`,
      fromVersion: 0
    }
  }

  if (rawVersion > targetVersion) {
    return {
      ok: false,
      code: 'E_SCHEMA_TOO_NEW',
      message:
        `文件 schemaVersion=${rawVersion} 高于本程序支持的 ${targetVersion}：` +
        '以只读方式打开并提示升级应用（不降级、不尽力解析）',
      fromVersion: rawVersion
    }
  }

  // 深拷贝一次再迁移：迁移过程绝不触碰入参（与 DT1 同源）
  let document: PlainRecord = cloneJson(input) as PlainRecord
  const notes: string[] = []
  let applied = 0;

  for (let version = rawVersion; version < targetVersion; version += 1) {
    const step = steps.find((candidate) => candidate.from === version)
    if (!step) {
      return {
        ok: false,
        code: 'E_SCHEMA_MIGRATION_MISSING',
        message: `缺少 v${version} → v${version + 1} 的迁移函数（schemaVersion 变更必须同时提交迁移器）`,
        fromVersion: rawVersion
      }
    }
    let migrated: PlainRecord
    try {
      migrated = step.migrate(document)
    } catch (err) {
      return {
        ok: false,
        code: 'E_SCHEMA_MIGRATION_FAILED',
        message: `v${version} → v${version + 1} 迁移失败：${err instanceof Error ? err.message : String(err)}`,
        fromVersion: rawVersion
      }
    }
    if (!isRecord(migrated)) {
      return {
        ok: false,
        code: 'E_SCHEMA_MIGRATION_FAILED',
        message: `v${version} → v${version + 1} 迁移器必须返回对象`,
        fromVersion: rawVersion
      }
    }
    const documentIdBefore = document['documentId']
    if (migrated['documentId'] !== documentIdBefore) {
      return {
        ok: false,
        code: 'E_SCHEMA_MIGRATION_FAILED',
        message: '迁移器不得修改 documentId（崩溃恢复目录以它为键）',
        fromVersion: rawVersion
      }
    }
    // 版本号由链本身推进，不允许迁移器自己乱写
    migrated['schemaVersion'] = version + 1
    document = migrated
    notes.push(`v${version}→v${version + 1}: ${step.note}`)
    applied += 1
  }

  return { ok: true, document, fromVersion: rawVersion, applied, notes }
}

/** JSON 深拷贝（结构化克隆不可用时也能工作；保留 undefined 之外的所有可序列化值）。 */
export function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as unknown as T
  const out: PlainRecord = {}
  for (const [key, item] of Object.entries(value as PlainRecord)) out[key] = cloneJson(item)
  return out as unknown as T
}
