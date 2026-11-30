/** 实验 STEP 单文件导出：渲染侧生成 B-Rep 字节，主进程只做校验与安全写盘。 */
import { basename } from 'node:path'
import {
  IO_ERROR_CODES, IO_INTERNAL_CODES, utf8Decode, type IoResult,
} from '@fastlda/io'
import type { ExchangeHandlerDeps } from './exchange-handlers'
import { chooseSavePath } from './dialogs'
import { describeError, pathExists, writeFileVerified } from './fs-write'

interface StepExportRequest {
  bytes?: Uint8Array
  snapshot?: { revision?: number }
  filePath?: string
  overwrite?: boolean
  fileNameBase?: string
}

export interface StepExportResponse {
  path: string
  bytes: number
  sha256: string
}

function validStep(bytes: Uint8Array): boolean {
  const text = utf8Decode(bytes)
  return text.trimStart().startsWith('ISO-10303-21;') && text.trimEnd().endsWith('END-ISO-10303-21;')
}

export async function handleExportStep(
  payload: unknown,
  deps: ExchangeHandlerDeps,
): Promise<IoResult<StepExportResponse>> {
  const request = (payload ?? {}) as StepExportRequest
  if (!request.bytes || request.bytes.byteLength === 0 || request.bytes.byteLength > 128 * 1024 * 1024) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: 'STEP 字节为空或超过 128 MB 上限；请先减少网格面数或使用精确放样' } }
  }
  if (typeof request.snapshot?.revision !== 'number') {
    return { ok: false, error: { code: IO_ERROR_CODES.SNAPSHOT_STALE, message: 'STEP 导出缺少快照版本' } }
  }
  if (!validStep(request.bytes)) {
    return { ok: false, error: { code: IO_ERROR_CODES.VALIDATE_FAILED, message: 'STEP 文件头或结束标记不完整' } }
  }
  try {
    const target = request.filePath ?? await chooseSavePath({
      title: '导出 STEP（本地实验）',
      defaultPath: `${request.fileNameBase || 'FastLDA模型'}.step`,
      filters: [{ name: 'STEP 精确交换格式', extensions: ['step', 'stp'] }],
    })
    if (!target) return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了导出' } }
    if (await pathExists(target) && request.overwrite !== true) {
      return { ok: false, error: { code: IO_ERROR_CODES.FILE_BUSY, message: `目标已存在：${basename(target)}；未覆盖原文件` } }
    }
    const written = await writeFileVerified(target, request.bytes, (readback) => ({
      ok: validStep(readback),
      issues: validStep(readback) ? [] : [{ message: 'STEP 回读格式校验失败' }],
    }))
    deps.logger.info('STEP 实验导出完成', { path: written.path, bytes: written.bytes, revision: request.snapshot.revision })
    return { ok: true, value: { path: written.path, bytes: written.bytes, sha256: written.sha256 } }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}
