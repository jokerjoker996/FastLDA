import { basename } from 'node:path'
import {
  IO_ERROR_CODES,
  IO_INTERNAL_CODES,
  serializeDesignData,
  utf8Decode,
  utf8Encode,
  type DesignDataFormat,
  type FastLDADocument,
  type IoResult,
} from '@fastlda/io'
import type { ExchangeHandlerDeps } from './exchange-handlers'
import { chooseSavePath, type DialogFileFilter } from './dialogs'
import { describeError, pathExists, writeFileVerified } from './fs-write'
import { sanitizeFileName } from './project-handlers'

export interface ExportDesignDataRequest {
  document: FastLDADocument
  format: DesignDataFormat
  airfoilPolars?: unknown
  filePath?: string
  overwrite?: boolean
}

export interface ExportDesignDataResponse {
  path: string
  bytes: number
  sha256: string
  format: DesignDataFormat
}

const FORMATS = new Set<DesignDataFormat>(['document-json', 'tree-json', 'components-csv', 'airfoil-polars-json'])

export async function handleExportDesignData(
  payload: unknown,
  deps: ExchangeHandlerDeps,
): Promise<IoResult<ExportDesignDataResponse>> {
  const request = (payload ?? {}) as Partial<ExportDesignDataRequest>
  if (!request.document || typeof request.format !== 'string' || !FORMATS.has(request.format as DesignDataFormat)) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '需要有效 document 和支持的设计数据／翼型极曲线格式' } }
  }
  const format = request.format as DesignDataFormat
  try {
    const output = serializeDesignData(request.document, format, request.airfoilPolars)
    const suffix = format === 'airfoil-polars-json' ? '翼型极曲线' : format === 'document-json' ? '完整设计' : format === 'tree-json' ? '设计树' : '部件参数'
    const filters: DialogFileFilter[] = [{ name: suffix, extensions: [output.extension] }]
    const target = request.filePath ?? await chooseSavePath({
      title: `导出${suffix}`,
      defaultPath: `${sanitizeFileName(request.document.meta?.name ?? '未命名设计')}-${suffix}.${output.extension}`,
      filters,
    })
    if (!target) return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了导出' } }
    if (await pathExists(target) && request.overwrite !== true) {
      return {
        ok: false,
        error: { code: IO_ERROR_CODES.FILE_BUSY, message: `目标文件已存在：${basename(target)}。请确认覆盖后重试` },
      }
    }
    const bytes = utf8Encode(output.text)
    const written = await writeFileVerified(target, bytes, readback => {
      const text = utf8Decode(readback)
      if (output.extension === 'csv') {
        return text.startsWith('\uFEFFdocumentId,projectName,revision,id,type,role,name,parentId,order,position,rotationDeg,params,geometry,tags')
          ? { ok: true, issues: [] }
          : { ok: false, issues: [{ message: 'CSV 表头回读不一致' }] }
      }
      try {
        JSON.parse(text)
        return { ok: true, issues: [] }
      } catch {
        return { ok: false, issues: [{ message: 'JSON 回读解析失败' }] }
      }
    })
    deps.logger.info('设计数据已导出', { format, path: written.path, bytes: written.bytes, revision: request.document.revision })
    return { ok: true, value: { path: written.path, bytes: written.bytes, sha256: written.sha256, format } }
  } catch (error) {
    deps.logger.warn('设计数据导出失败', { format, error: describeError(error) })
    return { ok: false, error: describeError(error) }
  }
}
