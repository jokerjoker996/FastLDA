/**
 * 设计文档文件编解码（05 §5.1 / MVD-0）。
 *
 * 这个文件是"保存/恢复"的唯一进出口：
 * - 写出：确定性序列化（键排序 + 数字量化 + 2 空格缩进 + 结尾换行）→ 可逐字节复现；
 * - 读入：JSON 解析 → 判主版本 → 逐级迁移 → 结构校验 → 计算 `docHash`；
 * - **读入失败绝不修改任何文件**（只返回错误；写盘由主进程的原子协议负责）。
 */

import { canonicalJson, docHashInput, stableJsonText } from '../util/canonical-json'
import { utf8Decode } from '../util/bytes'
import { sha256Digest } from '../util/sha256'
import { ioError, IO_INTERNAL_CODES, type IoError } from '../errors'
import { migrateDocument, type MigrationStep } from './migrate'
import { asDesignDocument, validateDesignDocument, type DocumentIssue } from './validate-document'
import { CURRENT_SCHEMA_VERSION, type FastLDADocument } from './types'

/**
 * **内容哈希**：`sha256:<hex>`，覆盖除 `docHash` 自身外的全部规范化内容。
 *
 * 与 `@fastlda/core` 的 `docHash` **不是一回事，也不得混用字段名**（核心契约 2026 明确）：
 * - core 的 `docHash` = `fnv1a64Hex(normalizeForDiff(doc))`，16 位十六进制、**非加密指纹**、
 *   且对 `meta.appVersion` / `meta.createdAtMs` 不敏感 → 用途是"一致性/失效判定"；
 * - 本函数是真正的 sha256，用于**文件内容级校验**（项目包清单、导出回读、AC-18 不变量断言）。
 * 因此项目包/报告里：`contentHash` = 本函数，`docHash` = 由调用方（core）算好传进来的不透明串。
 */
export function computeContentHash(document: unknown): string {
  return sha256Digest(canonicalJson(docHashInput(document)))
}

/**
 * @deprecated 名字有歧义（core 也有 `docHash`，语义不同）。请改用 {@link computeContentHash}；
 * 需要 core 的指纹就由调用方注入 `docHashOf`（见 `ValidationContext`）。
 * 保留仅为兼容既有调用方，行为与 `computeContentHash` 完全一致。
 */
export function computeDocHash(document: unknown): string {
  return computeContentHash(document)
}

export interface SerializedDesign {
  /** 确定性文本（写盘与黄金样例都用它） */
  text: string
  /** `sha256:...` 内容哈希（**不是** core 的 docHash） */
  contentHash: string
  /** @deprecated 与 `contentHash` 相同的兼容别名 */
  docHash: string
}

/**
 * 序列化设计文档。
 * 注意：**不写哈希字段进文件**——哈希是"内容指纹"，
 * 存进内容里会让哈希自指（改一处 → 全文件变 → 哈希变），失去比对意义。
 */
export function serializeDesign(document: FastLDADocument | unknown): SerializedDesign {
  const text = stableJsonText(document)
  const contentHash = sha256Digest(canonicalJson(docHashInput(document)))
  return { text, contentHash, docHash: contentHash }
}

export interface ParsedDesign {
  document: FastLDADocument
  text: string
  /** `sha256:<hex>` 内容哈希（见 {@link computeContentHash}） */
  contentHash: string
  /** @deprecated 与 `contentHash` 相同的兼容别名（**不是** core 的 docHash） */
  docHash: string
  schemaVersion: number
  /** 迁移说明（空数组表示文件已是当前版本） */
  migrationNotes: string[]
  /** 结构校验问题（含 warning）；`ok===false` 时不会走到这里 */
  issues: DocumentIssue[]
  /** 文件版本高于本程序：只能只读打开（05 §5.1 第 2 条 / CHK-VER-03） */
  readOnly: boolean
  readOnlyReason?: string
}

export type ParseDesignOutcome =
  | { ok: true; value: ParsedDesign }
  | { ok: false; error: IoError; issues: DocumentIssue[] }

export interface ParseDesignOptions {
  /** 迁移链（测试可注入；默认当前链为空） */
  migrations?: readonly MigrationStep[]
  /** 允许的 schemaVersion 上限（默认当前版本） */
  targetVersion?: number
  /** 是否允许"高于本程序版本时只读打开"（默认 true） */
  allowReadOnlyNewer?: boolean
}

const MAX_DESIGN_FILE_BYTES = 64 * 1024 * 1024

export function parseDesign(textOrBytes: string | Uint8Array, options: ParseDesignOptions = {}): ParseDesignOutcome {
  const text = typeof textOrBytes === 'string' ? textOrBytes : decodeUtf8(textOrBytes)
  if (typeof textOrBytes !== 'string' && textOrBytes.byteLength > MAX_DESIGN_FILE_BYTES) {
    return {
      ok: false,
      error: ioError(IO_INTERNAL_CODES.FILE_TOO_LARGE, `设计文档超过 ${MAX_DESIGN_FILE_BYTES} 字节上限`),
      issues: []
    }
  }
  if (text.trim().length === 0) {
    return {
      ok: false,
      error: ioError(IO_INTERNAL_CODES.FILE_EMPTY, '设计文档为空文件'),
      issues: []
    }
  }

  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return {
      ok: false,
      error: ioError(
        IO_INTERNAL_CODES.JSON_PARSE,
        `设计文档不是合法 JSON：${err instanceof Error ? err.message : String(err)}`
      ),
      issues: []
    }
  }

  const targetVersion = options.targetVersion ?? CURRENT_SCHEMA_VERSION
  const migration = migrateDocument(raw, {
    steps: options.migrations,
    targetVersion
  })

  const allowReadOnlyNewer = options.allowReadOnlyNewer !== false
  let document: unknown = raw
  let readOnly = false
  let readOnlyReason: string | undefined
  let migrationNotes: string[] = []

  if (migration.ok) {
    document = migration.document
    migrationNotes = migration.notes
  } else if (migration.code === 'E_SCHEMA_TOO_NEW' && allowReadOnlyNewer) {
    readOnly = true
    readOnlyReason = migration.message
  } else {
    return {
      ok: false,
      error: ioError(
        migration.code === 'E_SCHEMA_TOO_NEW' ? 'E_SCHEMA_TOO_NEW' : IO_INTERNAL_CODES.FORMAT_MISMATCH,
        migration.message
      ),
      issues: []
    }
  }

  // 只读打开时不再因"版本更高"拒绝，但对应问题仍以 warning 形式留在报告里
  const validation = validateDesignDocument(document, {
    maxSchemaVersion: readOnly ? Number.MAX_SAFE_INTEGER : targetVersion
  })
  const issues = readOnly
    ? [
        ...validation.issues.map((issue) =>
          issue.code === 'E_SCHEMA_TOO_NEW' ? { ...issue, severity: 'warning' as const } : issue
        ),
        // 只读打开本身就是一条 CHK-VER-03 结论：文件比程序新，写入会因为降级而丢数据
        {
          code: 'E_SCHEMA_TOO_NEW',
          severity: 'warning' as const,
          path: 'schemaVersion',
          message: readOnlyReason ?? '文件版本高于本程序，只能只读打开',
          ruleId: 'CHK-VER-03'
        }
      ]
    : validation.issues
  const hasError = issues.some((issue) => issue.severity === 'error')

  if (hasError) {
    return {
      ok: false,
      error: ioError(
        'E_VALIDATE_FAILED',
        `设计文档结构校验失败（${issues.filter((i) => i.severity === 'error').length} 个错误）：` +
          (issues.find((i) => i.severity === 'error')?.message ?? ''),
        { issues }
      ),
      issues
    }
  }

  const schemaVersion =
    typeof (document as { schemaVersion?: unknown }).schemaVersion === 'number'
      ? ((document as { schemaVersion: number }).schemaVersion as number)
      : targetVersion

  const contentHash = computeContentHash(document)
  return {
    ok: true,
    value: {
      document: asDesignDocument(document),
      text,
      contentHash,
      docHash: contentHash,
      schemaVersion,
      migrationNotes,
      issues,
      readOnly,
      ...(readOnlyReason === undefined ? {} : { readOnlyReason })
    }
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  // 设计文档一律 UTF-8；写盘不产生 BOM，但外部文件可能带，读时容忍（不因此判定损坏）
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  return utf8Decode(hasBom ? bytes.subarray(3) : bytes)
}
