/**
 * 自动保存与崩溃恢复（01 §6.6.1 / 06 §5.5② / R34）。
 *
 * 硬约束：
 * - **自动保存绝不写用户的主文件**：全部落在 `<userData>/sessions/<documentId>/` 下；
 * - 快照上限 5 份（`RECOVERY_SNAPSHOT_LIMIT`），`tmp/` 残留 24 h 由启动清理负责；
 * - 主保存成功后才调 `discardRecovery` 删快照（顺序由调用方保证，本模块只做动作）；
 * - `ui.json` 可丢弃：解析失败就重建默认，**绝不因为界面状态坏了而阻止打开项目**。
 */

import { join } from 'node:path'
import {
  IO_INTERNAL_CODES,
  parseDesign,
  serializeDesign,
  utf8Encode,
  validateDesignDocument,
  type AutosaveRequest,
  type AutosaveResponse,
  type DiscardRecoveryResponse,
  type IoResult,
  type ListRecoveryResponse,
  type LoadRecoveryRequest,
  type LoadRecoveryResponse,
  type RecoveryEntry
} from '@fastlda/io'
import { sha256Digest } from '@fastlda/io'
import {
  RECOVERY_SNAPSHOT_LIMIT,
  latestPointerPath,
  latestSnapshotPath,
  sessionDir,
  sessionTmpDir,
  snapshotPath,
  uiStatePath
} from '../public/paths'
import { writeFileAtomic } from '../public/atomic-file'
import type { AppPaths } from '../public/paths'
import type { Logger } from '../public/logger'
import {
  describeError,
  listDirectory,
  pathExists,
  readFileLimited,
  readJsonFile,
  removeFileIfExists,
  writeFileVerified
} from './fs-write'

export interface RecoveryHandlerDeps {
  paths: AppPaths
  logger: Logger
  /** 时钟注入（测试可用假时钟；生产用 Date.now） */
  now?: () => number
}

const POINTER_SCHEMA = 'fastlda.session/latest/v1'

interface RecoveryPointer {
  schema: string
  documentId: string
  revision: number
  updatedAtMs: number
  /** 恢复快照的逐字节 sha256（本领域口径；core 的 docHash 不在此保存） */
  contentHash: string
  name?: string
  documentPath?: string
}

export async function handleAutosave(
  payload: unknown,
  deps: RecoveryHandlerDeps
): Promise<IoResult<AutosaveResponse>> {
  const request = payload as AutosaveRequest
  if (!request || typeof request !== 'object' || !request.document) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少 document 载荷' } }
  }
  const document = request.document
  const documentId = String((document as { documentId?: unknown }).documentId ?? '')
  const revision = typeof (document as { revision?: unknown }).revision === 'number'
    ? ((document as { revision: number }).revision as number)
    : 0

  // 先做结构校验：**绝不把坏文档写成"可恢复快照"**（那会让崩溃恢复变成数据丢失）
  const validation = validateDesignDocument(document, { maxSchemaVersion: 2 })
  if (!validation.ok) {
    return {
      ok: false,
      error: {
        code: 'E_VALIDATE_FAILED',
        message: `当前设计结构有问题，已跳过自动保存：${validation.issues.find((issue) => issue.severity === 'error')?.message ?? ''}`,
        details: validation.issues
      }
    }
  }

  const serialized = serializeDesign(document)
  const bytes = utf8Encode(serialized.text)
  const dir = sessionDir(deps.paths, documentId)
  const tmpDir = sessionTmpDir(deps.paths, documentId)
  const snapshot = snapshotPath(deps.paths, documentId, revision)
  const latest = latestSnapshotPath(deps.paths, documentId)
  const pointer = latestPointerPath(deps.paths, documentId)

  try {
    const verify = (readback: Uint8Array): { ok: boolean; issues: { message: string }[] } => {
      const parsed = parseDesign(readback)
      if (!parsed.ok) return { ok: false, issues: [{ message: `${parsed.error.code}: ${parsed.error.message}` }] }
      return { ok: true, issues: [] }
    }

    const written = await writeFileVerified(snapshot, bytes, verify, tmpDir)
    await writeFileAtomic(latest, bytes, tmpDir)

    const pointerValue: RecoveryPointer = {
      schema: POINTER_SCHEMA,
      documentId,
      revision,
      updatedAtMs: (deps.now ?? Date.now)(),
      contentHash: serialized.contentHash,
      ...(typeof (document as { meta?: { name?: unknown } }).meta?.name === 'string'
        ? { name: (document as { meta: { name: string } }).meta.name }
        : {})
    }
    await writeFileAtomic(pointer, `${JSON.stringify(pointerValue, null, 2)}\n`, tmpDir)

    // 会话状态：失败不影响自动保存（可丢弃）
    if (request.uiState !== undefined) {
      try {
        await writeFileAtomic(uiStatePath(deps.paths, documentId), `${JSON.stringify(request.uiState, null, 2)}\n`, tmpDir)
      } catch (err) {
        deps.logger.warn('会话状态写入失败（可丢弃，不阻塞自动保存）', { error: describeError(err) })
      }
    }

    const pruned = await pruneSnapshots(dir, revision)

    return {
      ok: true,
      value: {
        documentId,
        revision,
        snapshotPath: snapshot,
        latestPath: latest,
        pointerPath: pointer,
        bytes: written.bytes,
        sha256: sha256Digest(bytes),
        pruned
      }
    }
  } catch (err) {
    const error = describeError(err)
    deps.logger.warn('自动保存失败（用户主文件未受影响）', { documentId, revision, error })
    return { ok: false, error }
  }
}

/** 只保留最新的 `RECOVERY_SNAPSHOT_LIMIT` 份 `design.<rev>.json`。 */
async function pruneSnapshots(dir: string, currentRevision: number): Promise<number> {
  const entries = await listDirectory(dir)
  const snapshots = entries
    .filter((entry) => entry.isFile && /^design\.\d+\.json$/.test(entry.name))
    .map((entry) => ({ ...entry, revision: Number(/^design\.(\d+)\.json$/.exec(entry.name)?.[1] ?? -1) }))
    .filter((entry) => entry.revision >= 0)
    .sort((a, b) => b.revision - a.revision)

  let pruned = 0
  // 当前版本必定保留（即使它比别的旧：写它就是"最新状态"）
  const keep = new Set<number>([currentRevision])
  for (const snapshot of snapshots) {
    if (keep.size >= RECOVERY_SNAPSHOT_LIMIT) break
    keep.add(snapshot.revision)
  }
  for (const snapshot of snapshots) {
    if (keep.has(snapshot.revision)) continue
    if (await removeFileIfExists(join(dir, snapshot.name))) pruned += 1
  }
  return pruned
}

export async function handleListRecovery(
  payload: unknown,
  deps: RecoveryHandlerDeps
): Promise<IoResult<ListRecoveryResponse>> {
  try {
    const dirs = await listDirectory(deps.paths.sessions)
    const entries: RecoveryEntry[] = []
    for (const dir of dirs) {
      if (!dir.isFile) {
        const documentId = dir.name
        const pointer = await readJsonFile<RecoveryPointer>(latestPointerPath(deps.paths, documentId))
        if (pointer && typeof pointer.revision === 'number') {
          entries.push({
            documentId,
            revision: pointer.revision,
            updatedAtMs: pointer.updatedAtMs ?? dir.mtimeMs,
            ...(pointer.name === undefined ? {} : { name: pointer.name }),
            path: snapshotPath(deps.paths, documentId, pointer.revision),
            ...(pointer.documentPath === undefined ? {} : { documentPath: pointer.documentPath })
          })
          continue
        }
        // 指针丢了但快照还在：退化成"从 design.latest.json 里读一次版本"
        const latestPath = latestSnapshotPath(deps.paths, documentId)
        if (await pathExists(latestPath)) {
          const parsed = parseDesign(await readFileLimited(latestPath, 64 * 1024 * 1024))
          if (parsed.ok) {
            const revision = (parsed.value.document as { revision?: number }).revision ?? 0
            entries.push({
              documentId,
              revision,
              updatedAtMs: dir.mtimeMs,
              path: latestPath
            })
          }
        }
      }
    }
    entries.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return { ok: true, value: { entries } }
  } catch (err) {
    const error = describeError(err)
    deps.logger.warn('列出可恢复快照失败', { error })
    return { ok: false, error }
  }
}

export async function handleLoadRecovery(
  payload: unknown,
  deps: RecoveryHandlerDeps
): Promise<IoResult<LoadRecoveryResponse>> {
  const request = (payload ?? {}) as LoadRecoveryRequest
  if (!request.documentId) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少 documentId' } }
  }
  const documentId = request.documentId
  const candidates: string[] = []
  if (typeof request.revision === 'number') candidates.push(snapshotPath(deps.paths, documentId, request.revision))
  const pointer = await readJsonFile<RecoveryPointer>(latestPointerPath(deps.paths, documentId))
  if (pointer && typeof pointer.revision === 'number') {
    candidates.push(snapshotPath(deps.paths, documentId, pointer.revision))
  }
  candidates.push(latestSnapshotPath(deps.paths, documentId))

  for (const candidate of candidates) {
    if (!(await pathExists(candidate))) continue
    try {
      const bytes = await readFileLimited(candidate, 64 * 1024 * 1024)
      // TODO(单源迁移)：恢复快照与 `design.json` 是同一内容格式，按 核心契约 2026 的分工，
      // 这里也应改走 `@fastlda/core` 的 `loadDesignDocument`（迁移表只在 core 一处）。
      // 当前仍用本领域的 `parseDesign`（内容级完整性检查），属已知偏差：
      // 差异只在"需要迁移的旧快照"上体现——届时会缺 `migratedFrom` 与内核不变量校验。
      const parsed = parseDesign(bytes)
      if (!parsed.ok) {
        deps.logger.warn('恢复快照解析失败，尝试下一个候选', { candidate, code: parsed.error.code })
        continue
      }
      const revision = (parsed.value.document as { revision?: number }).revision ?? 0
      // 降级可见（核心契约 2026 要求）：当前恢复只做**结构校验**，未接内核迁移与不变量校验，
      // 因此显式标注 `structural-only`，让界面与日志都能说明"这次恢复校验较弱"，而不是默认等价。
      deps.logger.warn('恢复快照仅通过结构校验（未经内核不变量校验）', {
        documentId,
        revision,
        path: candidate
      })
      return {
        ok: true,
        value: {
          documentId,
          revision,
          document: parsed.value.document,
          contentHash: parsed.value.contentHash,
          path: candidate,
          updatedAtMs: pointer?.updatedAtMs ?? 0,
          validation: 'structural-only',
          degradedValidation: true,
          warnings: [
            {
              code: 'W_RECOVERY_STRUCTURAL_ONLY',
              message: '该恢复快照只做了结构校验（未接内核迁移与不变量校验），不等价于完整加载'
            },
            ...parsed.value.issues
              .filter((issue) => issue.severity === 'warning')
              .map((issue) => ({ code: issue.code, message: `${issue.path}: ${issue.message}` }))
          ]
        }
      }
    } catch (err) {
      deps.logger.warn('读取恢复快照失败', { candidate, error: describeError(err) })
    }
  }

  return {
    ok: false,
    error: {
      code: IO_INTERNAL_CODES.FILE_NOT_FOUND,
      message: `没有找到 ${documentId} 的可用恢复快照`
    }
  }
}

export async function handleDiscardRecovery(
  payload: unknown,
  deps: RecoveryHandlerDeps
): Promise<IoResult<DiscardRecoveryResponse>> {
  const request = (payload ?? {}) as { documentId?: string }
  if (!request.documentId) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少 documentId' } }
  }
  const dir = sessionDir(deps.paths, request.documentId)
  let removed = 0
  const entries = await listDirectory(dir)
  for (const entry of entries) {
    if (!entry.isFile) continue
    const name = entry.name
    if (/^design\.\d+\.json$/.test(name) || name === 'design.latest.json' || name === 'latest.json' || name === 'ui.json') {
      if (await removeFileIfExists(join(dir, name))) removed += 1
    }
  }
  deps.logger.info('已丢弃恢复快照（主保存成功后）', { documentId: request.documentId, removed })
  return { ok: true, value: { documentId: request.documentId, removed } }
}
