/**
 * 装配校验通道（`fastlda:io.validateDesign`）。
 *
 * 只读：返回报告，**不写文档、不进撤销历史、不写盘**（05 §5.4 / §5.8.1）。
 * 时钟在这里注入（内核不读 `Date.now()`），耗时一并记录，便于 R-09 的性能回归。
 */

import {
  IO_INTERNAL_CODES,
  validateDesign,
  type IoResult,
  type ValidateDesignRequest,
  type ValidateDesignResponse
} from '@fastlda/io'
// core 的内核指纹（`fnv1a64Hex(normalizeForDiff(doc))`）——**非加密**、无 `sha256:` 前缀，
// 与本领域的 `contentHash` 语义完全不同，不能互比。用自解释别名 `kernelDocFingerprint`，
// 一眼就能看出"这不是文件内容哈希"（若该别名尚未导出，改回 `docHash` 即可，两者同值）。
import { kernelDocFingerprint } from '@fastlda/core'
import type { Logger } from '../public/logger'

export interface ValidateHandlerDeps {
  logger: Logger
  now?: () => number
}

export async function handleValidateDesign(
  payload: unknown,
  deps: ValidateHandlerDeps
): Promise<IoResult<ValidateDesignResponse>> {
  const request = (payload ?? {}) as ValidateDesignRequest
  if (!request.snapshot || !request.snapshot.document) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少 snapshot.document' } }
  }
  if (typeof request.snapshot.revision !== 'number') {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少 snapshot.revision' } }
  }

  const now = deps.now ?? Date.now
  const startedAtMs = now()
  try {
    const result = validateDesign(
      { document: request.snapshot.document, revision: request.snapshot.revision },
      {
        context: {
          currentRevision: request.context?.currentRevision ?? request.snapshot.revision,
          // CHK-VER-01 的哈希器：注入 core 的内核指纹，报告里的指纹才与 core/界面同源。
          // 用法边界：只在"同一函数取两次"的变化检测里用（校验前/校验后），**不写进 manifest**。
          docHashOf: (document: unknown) => kernelDocFingerprint(document),
          ...(request.context?.metrics === undefined ? {} : { metrics: request.context.metrics }),
          ...(request.context?.assetHashes === undefined ? {} : { assetHashes: request.context.assetHashes }),
          ...(request.context?.expectedDocHash === undefined
            ? {}
            : { expectedDocHash: request.context.expectedDocHash }),
          ...(request.context?.groundZMm === undefined ? {} : { groundZMm: request.context.groundZMm }),
          ...(request.context?.shareable === undefined ? {} : { shareable: request.context.shareable })
        },
        ...(request.level === undefined ? {} : { level: request.level }),
        ...(request.checks === undefined ? {} : { checks: request.checks }),
        ...(request.profileName === undefined ? {} : { profileName: request.profileName }),
        generatedAt: new Date(now()).toISOString(),
        startedAtMs,
        finishedAtMs: now()
      }
    )

    deps.logger.info('装配校验完成', {
      revision: request.snapshot.revision,
      level: request.level ?? 'commit',
      summary: result.report.summary
    })

    return { ok: true, value: { report: result.report } }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    deps.logger.warn('装配校验失败', { error: message })
    return {
      ok: false,
      error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: `校验过程出错：${message}` }
    }
  }
}
