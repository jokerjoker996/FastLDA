/**
 * 导出 / 导入 / 文件校验通道。
 *
 * 导出协议（05 §5.7 A，本文件就是它的实现）：
 *   渲染进程（Worker）序列化 → **主进程格式级回读校验** → 临时文件 → 回读 → rename → 旁车清单。
 *
 * 三条硬规则：
 * 1. 目标文件存在且未确认覆盖 → 直接失败，**不动原文件**；
 * 2. 任何一步失败都删临时文件、保留旧文件（`writeFileVerified` 保证）；
 * 3. 分部件导出时，**清单最后写**：清单存在 = 这次导出完整（否则视为残留，可安全删除）。
 */

import { basename, dirname, join } from 'node:path'
import {
  IO_ERROR_CODES,
  IO_INTERNAL_CODES,
  buildExportManifest,
  sniffFormat,
  utf8Decode,
  utf8Encode,
  validateExportManifest,
  verifyExportBytes,
  manifestFileName,
  parseGlb,
  parseObj,
  parseStl,
  type ExchangeFormat,
  type ExportBinaryRequest,
  type ExportBinaryResponse,
  type ExportManifestFile,
  type ExportPartFile,
  type ImportBinaryRequest,
  type ImportBinaryResponse,
  type IoResult,
  type VerifyFileResult,
  type VerifyFilesRequest,
  type VerifyFilesResponse
} from '@fastlda/io'
import type { AppPaths } from '../public/paths'
import type { Logger } from '../public/logger'
import { chooseOpenPath, chooseSavePath, EXPORT_FILTERS, MESH_FILTERS, type DialogFileFilter } from './dialogs'
import { describeError, pathExists, readFileLimited, writeFileVerified } from './fs-write'
import { sanitizeFileName } from './project-handlers'

export interface ExchangeHandlerDeps {
  paths: AppPaths
  logger: Logger
  appVersion: string
  now?: () => number
}

/** 单文件导出上限（与 channels.ts 的 IPC 上限保持一致） */
const MAX_EXPORT_BYTES = 64 * 1024 * 1024
const MAX_IMPORT_BYTES = 64 * 1024 * 1024

export async function handleExportBinary(
  payload: unknown,
  deps: ExchangeHandlerDeps
): Promise<IoResult<ExportBinaryResponse>> {
  const request = (payload ?? {}) as ExportBinaryRequest

  // 契约纠错（DX）：渲染侧传 `{document, includeHidden}` 是**必然被拒**的旧形状。
  // 主进程不建几何（06 §4.1 R-E），因此给出可执行的指引，而不是一句"缺少 bytes"。
  const maybeLegacy = payload as { document?: unknown; includeHidden?: unknown; bytes?: unknown }
  if (maybeLegacy?.document !== undefined && maybeLegacy.bytes === undefined && request.parts === undefined) {
    return {
      ok: false,
      error: {
        code: IO_INTERNAL_CODES.BAD_REQUEST,
        message:
          '导出通道只接受"已序列化的字节"：请在渲染进程（可放 Worker）用 `@fastlda/io` 的 ' +
          '`prepareExportPayload({ scene, format, snapshot, includeHidden })` 生成请求后再调用。' +
          '主进程不持有几何管线，不能从 document 直接导出。',
        details: { hint: 'prepareExportPayload', docs: 'packages/io/README.md §3.2' }
      }
    }
  }

  if (!request.format || !['glb', 'stl', 'obj'].includes(request.format)) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: 'format 必须是 glb/stl/obj' } }
  }
  if (!request.snapshot || typeof request.snapshot.revision !== 'number') {
    return {
      ok: false,
      error: { code: IO_ERROR_CODES.SNAPSHOT_STALE, message: '导出必须带 snapshot.revision（版本绑定）' }
    }
  }

  const isSplit = Array.isArray(request.parts) && request.parts.length > 0
  if (!isSplit && (!request.bytes || request.bytes.byteLength === 0)) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少导出字节（bytes）' } }
  }
  if (!isSplit && (request.bytes as Uint8Array).byteLength > MAX_EXPORT_BYTES) {
    return {
      ok: false,
      error: {
        code: IO_INTERNAL_CODES.FILE_TOO_LARGE,
        message: `导出内容 ${(request.bytes as Uint8Array).byteLength} 字节超过单文件上限 ${MAX_EXPORT_BYTES}，请改用分部件导出`
      }
    }
  }

  try {
    if (isSplit) {
      return await exportSplitFiles(request, request.parts as ExportPartFile[], deps)
    }
    return await exportSingleFile(request, request.bytes as Uint8Array, deps)
  } catch (err) {
    const error = describeError(err)
    deps.logger.warn('导出失败（目标文件未被修改）', { format: request.format, error })
    return { ok: false, error }
  }
}

async function exportSingleFile(
  request: ExportBinaryRequest,
  bytes: Uint8Array,
  deps: ExchangeHandlerDeps
): Promise<IoResult<ExportBinaryResponse>> {
  const format = request.format
  const filters = EXPORT_FILTERS[format]

  // 预检：格式级 + 语义级（权威判据在这里，不在界面）
  const pre = verifyExportBytes(format, bytes, request.expected ?? {})
  if (!pre.ok) {
    deps.logger.warn('导出内容未通过回读校验，已中止', { issues: pre.issues })
    return {
      ok: false,
      error: {
        code: IO_ERROR_CODES.VALIDATE_FAILED,
        message: `导出的 ${format.toUpperCase()} 未通过格式校验：${pre.issues[0]?.message ?? '未知原因'}`,
        details: pre.issues
      }
    }
  }

  const target =
    request.filePath ??
    (await chooseSavePath({
      title: `导出 ${format.toUpperCase()}`,
      defaultPath: `${defaultExportName(request)}.${format}`,
      filters: filters as DialogFileFilter[]
    }))
  if (!target) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了导出' } }
  }

  if ((await pathExists(target)) && request.overwrite !== true) {
    return {
      ok: false,
      error: {
        code: IO_ERROR_CODES.FILE_BUSY,
        message: `目标文件已存在：${basename(target)}。请确认覆盖后重试（不会静默覆盖）`,
        details: { path: target }
      }
    }
  }

  const written = await writeFileVerified(target, bytes, (readback) => {
    const outcome = verifyExportBytes(format, readback, {})
    return { ok: outcome.ok, issues: outcome.issues }
  })

  const files: { path: string; bytes: number; sha256: string }[] = [
    { path: written.path, bytes: written.bytes, sha256: written.sha256 }
  ]

  let manifestPath: string | null = null
  if (request.writeManifest !== false) {
    const manifestFiles: ExportManifestFile[] = [
      {
        path: basename(written.path),
        bytes: written.bytes,
        sha256: written.sha256,
        ...(pre.measured.triCount === undefined ? {} : { triCount: pre.measured.triCount }),
        ...(pre.measured.bboxMm === undefined || pre.measured.bboxMm === null
          ? {}
          : { bboxMm: pre.measured.bboxMm })
      }
    ]
    const manifest = buildExportManifest({
      format,
      files: manifestFiles,
      snapshot: {
        revision: request.snapshot.revision,
        ...(request.snapshot.docHash === undefined ? {} : { docHash: request.snapshot.docHash })
      },
      includeHidden: request.includeHidden ?? true,
      splitParts: false,
      ...(request.appVersion === undefined ? {} : { appVersion: request.appVersion }),
      generatedAt: new Date((deps.now ?? Date.now)()).toISOString(),
      notes: [
        '本清单是 STL/OBJ 语义的唯一来源（含单位、轴向、版本与哈希）',
        '坐标系：设计系 mm + Z-up；GLB 已换算为米 + Y-up'
      ]
    })
    const target2 = join(dirname(target), manifestFileName(basename(target)))
    const manifestBytes = utf8Encode(`${JSON.stringify(manifest, null, 2)}\n`)
    const manifestWritten = await writeFileVerified(target2, manifestBytes, (readback) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(utf8Decode(readback)) as unknown
      } catch (err) {
        return { ok: false, issues: [{ message: `清单 JSON 无法解析：${String(err)}` }] }
      }
      const outcome = validateExportManifest(parsed)
      return { ok: outcome.ok, issues: outcome.issues.map((issue) => ({ message: issue.message })) }
    })
    manifestPath = manifestWritten.path
    files.push({ path: manifestWritten.path, bytes: manifestWritten.bytes, sha256: manifestWritten.sha256 })
  }

  deps.logger.info('导出完成', {
    format,
    path: written.path,
    bytes: written.bytes,
    sha256: written.sha256,
    revision: request.snapshot.revision,
    manifestPath
  })

  return {
    ok: true,
    value: {
      format,
      files,
      manifestPath,
      totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
      verification: { ok: true, issues: [] }
    }
  }
}

async function exportSplitFiles(
  request: ExportBinaryRequest,
  parts: ExportPartFile[],
  deps: ExchangeHandlerDeps
): Promise<IoResult<ExportBinaryResponse>> {
  const format = request.format
  const targetDir =
    request.filePath ??
    (await chooseOpenPathForDirectory(`导出分部件 ${format.toUpperCase()}（选择目录）`))
  if (!targetDir) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了导出' } }
  }

  const writtenFiles: { path: string; bytes: number; sha256: string }[] = []
  const manifestFiles: ExportManifestFile[] = []

  for (const part of parts) {
    if (!part || !part.bytes || part.bytes.byteLength === 0) {
      return {
        ok: false,
        error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: `分部件 ${part?.name ?? '(未知)'} 没有字节` }
      }
    }
    const pre = verifyExportBytes(format, part.bytes, {})
    if (!pre.ok) {
      return {
        ok: false,
        error: {
          code: IO_ERROR_CODES.VALIDATE_FAILED,
          message: `分部件 ${part.name} 未通过格式校验：${pre.issues[0]?.message ?? '未知原因'}`,
          details: pre.issues
        }
      }
    }
    const safeName = sanitizeFileName(part.name || `${part.partId ?? 'part'}.${format}`)
    const target = join(targetDir, safeName)
    if ((await pathExists(target)) && request.overwrite !== true) {
      return {
        ok: false,
        error: {
          code: IO_ERROR_CODES.FILE_BUSY,
          message: `目标文件已存在：${safeName}。请确认覆盖后重试`,
          details: { path: target }
        }
      }
    }
    const written = await writeFileVerified(target, part.bytes, (readback) => {
      const outcome = verifyExportBytes(format, readback, {})
      return { ok: outcome.ok, issues: outcome.issues }
    })
    writtenFiles.push({ path: written.path, bytes: written.bytes, sha256: written.sha256 })
    manifestFiles.push({
      path: safeName,
      ...(part.partId === undefined ? {} : { partId: part.partId, nodeName: part.partId }),
      bytes: written.bytes,
      sha256: written.sha256,
      ...(pre.measured.triCount === undefined ? {} : { triCount: pre.measured.triCount }),
      ...(pre.measured.bboxMm === undefined || pre.measured.bboxMm === null ? {} : { bboxMm: pre.measured.bboxMm })
    })
  }

  let manifestPath: string | null = null
  if (request.writeManifest !== false) {
    const manifest = buildExportManifest({
      format,
      files: manifestFiles,
      snapshot: {
        revision: request.snapshot.revision,
        ...(request.snapshot.docHash === undefined ? {} : { docHash: request.snapshot.docHash })
      },
      includeHidden: request.includeHidden ?? true,
      splitParts: true,
      ...(request.appVersion === undefined ? {} : { appVersion: request.appVersion }),
      generatedAt: new Date((deps.now ?? Date.now)()).toISOString(),
      notes: [
        '分部件导出：每个文件对应一个部件编号；重建装配请使用清单里的 worldMatrix/bbox',
        'STL 不含单位与层级，单位与轴向以本清单为准（mm / z-up）'
      ]
    })
    const manifestTarget = join(targetDir, manifestFileName(`export.${format}`))
    const manifestBytes = utf8Encode(`${JSON.stringify(manifest, null, 2)}\n`)
    const manifestWritten = await writeFileVerified(manifestTarget, manifestBytes, (readback) => {
      try {
        const parsed = JSON.parse(utf8Decode(readback)) as unknown
        const outcome = validateExportManifest(parsed)
        return { ok: outcome.ok, issues: outcome.issues.map((issue) => ({ message: issue.message })) }
      } catch (err) {
        return { ok: false, issues: [{ message: `清单 JSON 无法解析：${String(err)}` }] }
      }
    })
    manifestPath = manifestWritten.path
    writtenFiles.push({ path: manifestWritten.path, bytes: manifestWritten.bytes, sha256: manifestWritten.sha256 })
  }

  deps.logger.info('分部件导出完成', {
    format,
    directory: targetDir,
    fileCount: writtenFiles.length,
    revision: request.snapshot.revision
  })

  return {
    ok: true,
    value: {
      format,
      files: writtenFiles,
      manifestPath,
      totalBytes: writtenFiles.reduce((sum, file) => sum + file.bytes, 0),
      verification: { ok: true, issues: [] }
    }
  }
}

async function chooseOpenPathForDirectory(title: string): Promise<string | null> {
  return chooseOpenPath({ title, directory: true })
}

function defaultExportName(request: ExportBinaryRequest): string {
  return `fastlda-r${request.snapshot.revision}`
}

export async function handleImportBinary(
  payload: unknown,
  deps: ExchangeHandlerDeps
): Promise<IoResult<ImportBinaryResponse>> {
  const request = (payload ?? {}) as ImportBinaryRequest
  const target = request.filePath ?? (await chooseOpenPath({ title: '导入三维模型', filters: MESH_FILTERS }))
  if (!target) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了导入' } }
  }

  try {
    const bytes = await readFileLimited(target, request.maxBytes ?? MAX_IMPORT_BYTES)
    const sniffed = sniffFormat(bytes, target)
    if (sniffed.format === 'unknown') {
      return {
        ok: false,
        error: {
          code: IO_INTERNAL_CODES.FORMAT_MISMATCH,
          message: `无法识别的文件格式（${sniffed.evidence}）；支持 glb/gltf/stl/obj/step`,
          details: sniffed
        }
      }
    }
    if (sniffed.extensionMismatch) {
      deps.logger.warn('文件扩展名与实际格式不一致（按实际格式处理）', { path: target, sniffed })
    }
    if (request.allowedFormats && !request.allowedFormats.includes(sniffed.format)) {
      return {
        ok: false,
        error: {
          code: IO_INTERNAL_CODES.FORMAT_MISMATCH,
          message: `不允许的格式：${sniffed.format}（允许：${request.allowedFormats.join(', ')}）`
        }
      }
    }

    const probe = probeImportedBytes(sniffed.format, bytes)
    const extension = target.slice(target.lastIndexOf('.') + 1).toLowerCase()

    deps.logger.info('导入文件已读取', {
      path: target,
      format: sniffed.format,
      bytes: bytes.byteLength,
      triCount: probe.triCount ?? null
    })

    return {
      ok: true,
      value: {
        path: target,
        extension,
        format: sniffed.format,
        bytes: bytes.byteLength,
        sha256: verifyExportBytes(sniffed.format, bytes, {}).sha256,
        data: bytes,
        probe
      }
    }
  } catch (err) {
    const error = describeError(err)
    deps.logger.warn('导入失败（未写入任何资产）', { target, error })
    return { ok: false, error }
  }
}

function probeImportedBytes(format: ExchangeFormat, bytes: Uint8Array): ImportBinaryResponse['probe'] {
  if (format === 'glb') {
    const parsed = parseGlb(bytes)
    if (!parsed.ok) return { format, valid: false, issues: parsed.issues }
    return {
      format,
      valid: true,
      issues: parsed.issues,
      bboxMm: parsed.summary.bboxMm,
      triCount: parsed.summary.triCount,
      nodeNames: parsed.summary.nodeNames.filter((name) => name.length > 0),
      unitHint: { suggestedFactor: 1000 }
    }
  }
  if (format === 'stl') {
    const parsed = parseStl(bytes)
    return {
      format,
      valid: parsed.ok,
      issues: parsed.issues,
      bboxMm: parsed.bboxMm,
      triCount: parsed.triCount
    }
  }
  if (format === 'obj') {
    const parsed = parseObj(bytes)
    return {
      format,
      valid: parsed.ok,
      issues: parsed.issues,
      bboxMm: parsed.bbox,
      vertexCount: parsed.vertexCount,
      faceCount: parsed.faceCount
    }
  }
  if (format === 'step') {
    const text = utf8Decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096)))
    const valid = text.includes('ISO-10303-21')
    return {
      format,
      valid,
      issues: valid
        ? [
            {
              code: 'E_CHANNEL_NOT_IMPLEMENTED',
              message: 'STEP 导入预览需要可选组件 occt-import-js（首版不随包分发，见 05 §6.4）'
            }
          ]
        : [{ code: 'CHK-FILE-03', message: '不是合法的 STEP（缺少 ISO-10303-21 头）', ruleId: 'CHK-FILE-03' }]
    }
  }
  return {
    format,
    valid: false,
    issues: [{ code: IO_INTERNAL_CODES.FORMAT_MISMATCH, message: `${format} 不是可导入的网格格式` }]
  }
}

export async function handleVerifyFiles(
  payload: unknown,
  deps: ExchangeHandlerDeps
): Promise<IoResult<VerifyFilesResponse>> {
  const request = (payload ?? {}) as VerifyFilesRequest
  if (!Array.isArray(request.files) || request.files.length === 0) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: 'files 不能为空' } }
  }

  const results: VerifyFileResult[] = []
  for (const file of request.files) {
    try {
      const bytes = await readFileLimited(file.path, MAX_EXPORT_BYTES)
      const format = file.format ?? sniffFormat(bytes, file.path).format
      const outcome = verifyExportBytes(format, bytes, {})
      results.push({
        path: file.path,
        format,
        ok: outcome.ok,
        bytes: outcome.bytes,
        sha256: outcome.sha256,
        issues: outcome.issues,
        ...(outcome.measured.triCount === undefined ? {} : { triCount: outcome.measured.triCount }),
        ...(outcome.measured.bboxMm === undefined ? {} : { bboxMm: outcome.measured.bboxMm })
      })
    } catch (err) {
      const error = describeError(err)
      results.push({
        path: file.path,
        format: file.format ?? 'unknown',
        ok: false,
        bytes: 0,
        sha256: '',
        issues: [{ code: error.code, message: error.message }]
      })
    }
  }

  deps.logger.info('文件校验完成', {
    total: results.length,
    failed: results.filter((result) => !result.ok).length
  })
  return { ok: true, value: { results, allOk: results.every((result) => result.ok) } }
}
