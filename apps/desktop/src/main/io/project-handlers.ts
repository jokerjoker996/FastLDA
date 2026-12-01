/**
 * 项目保存/打开通道（`fastlda:design.saveProject` / `fastlda:design.openProject`）。
 *
 * 不变量（05 §5.7 A、06 A21）：
 * - 保存失败**绝不影响**磁盘上的旧包（写临时文件 → 回读校验 → rename）；
 * - 打开失败**绝不修改**任何文件（只读）；
 * - 两种文件都认：ZIP 项目包（`.fastlda`）与纯 JSON 设计文档（`.json`）。
 */

import { basename } from 'node:path'
import {
  IO_ERROR_CODES,
  IO_INTERNAL_CODES,
  buildProjectPackage,
  looksLikeProjectPackage,
  readProjectPackage,
  sha256Digest,
  sniffFormat,
  normalizeDesignImportText,
  utf8Decode,
  PROJECT_PACKAGE_EXTENSION,
  type FastLDADocument,
  type IoResult,
  type OpenProjectRequest,
  type OpenProjectResponse,
  type SaveProjectRequest,
  type SaveProjectResponse
} from '@fastlda/io'
// 内容级加载（解析 → 家族/MAJOR 拒绝 → 迁移 → 结构校验 → 不变量）的**唯一**入口在 core：
// 迁移真相单源（`DESIGN_MIGRATIONS` 只在 core 一处），本领域只负责"文件容器"那一半。
import { loadDesignDocument } from '@fastlda/core'
// 不变量错误码的**权威清单在 contracts**（`INVARIANT_ERROR_CODES` + `isInvariantErrorCode`）。
// 这里刻意**不手抄**：手抄名单会漂移成两类错判——死分支（码不存在，永不命中）与
// 误报（真缺陷掉进"文件坏了"）。用清单则 core 新增不变量时本文件自动跟上，
// 而 core 一旦删码，`readonly ErrorCode[]` 会让类型检查立刻红。
import { isInvariantErrorCode } from '@fastlda/contracts'
import type { AppPaths } from '../public/paths'
import type { Logger } from '../public/logger'
import { chooseOpenPath, chooseSavePath, PROJECT_FILTERS } from './dialogs'
import { readFileLimited, writeFileVerified, describeError } from './fs-write'

/** 项目文件大小上限（CHK-FILE-00 的默认值；可配置但这里给硬上限） */
const MAX_PROJECT_BYTES = 200 * 1024 * 1024

export interface ProjectHandlerDeps {
  paths: AppPaths
  logger: Logger
  appVersion: string
}

export async function handleSaveProject(
  payload: unknown,
  deps: ProjectHandlerDeps
): Promise<IoResult<SaveProjectResponse>> {
  const request = payload as SaveProjectRequest
  if (!request || typeof request !== 'object' || !request.document) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.BAD_REQUEST, message: '缺少 document 载荷' } }
  }

  const target =
    request.filePath ??
    (await chooseSavePath({
      title: '保存 FastLDA 项目',
      defaultPath: defaultProjectFileName(request),
      filters: PROJECT_FILTERS
    }))
  if (!target) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了保存' } }
  }

  const revision =
    request.revision ??
    (typeof (request.document as { revision?: unknown }).revision === 'number'
      ? ((request.document as { revision: number }).revision as number)
      : 0)

  const built = buildProjectPackage({
    document: request.document,
    ...(request.assets === undefined ? {} : { assets: request.assets }),
    ...(request.previewPng === undefined ? {} : { previewPng: request.previewPng }),
    ...(request.uiState === undefined ? {} : { uiState: request.uiState }),
    ...(request.licenseText === undefined ? {} : { licenseText: request.licenseText }),
    revision,
    ...(request.appVersion === undefined ? {} : { appVersion: request.appVersion }),
    ...(request.shareable === undefined ? {} : { shareable: request.shareable }),
    ...(request.assetHashes === undefined ? {} : { assetHashes: request.assetHashes }),
    // core 的 docHash 指纹：只透传，本领域不生成（核心契约 2026 的分工）
    ...(request.docHash === undefined ? {} : { docHash: request.docHash })
  })

  if (!built.ok) {
    const first = built.issues[0]
    deps.logger.warn('项目保存被阻止', { issues: built.issues, target })
    return {
      ok: false,
      error: {
        code: first?.code ?? IO_ERROR_CODES.VALIDATE_FAILED,
        message: first?.message ?? '项目包构建失败',
        details: built.issues
      }
    }
  }

  try {
    const written = await writeFileVerified(target, built.value.bytes, (readback) => {
      const readbackOutcome = readProjectPackage(readback)
      if (!readbackOutcome.ok) {
        return {
          ok: false,
          issues: readbackOutcome.issues.map((issue) => ({ message: `${issue.code}: ${issue.message}` }))
        }
      }
      return { ok: true, issues: [] }
    })

    deps.logger.info('项目已保存', {
      path: written.path,
      bytes: written.bytes,
      contentHash: built.value.contentHash,
      revision
    })

    return {
      ok: true,
      value: {
        path: written.path,
        bytes: written.bytes,
        sha256: written.sha256,
        contentHash: built.value.contentHash,
        ...(built.value.docHash === undefined ? {} : { docHash: built.value.docHash }),
        warnings: built.value.warnings.map((warning) => ({ code: warning.code, message: warning.message }))
      }
    }
  } catch (err) {
    const error = describeError(err)
    deps.logger.warn('项目保存失败（旧包未被修改）', { target, error })
    return { ok: false, error }
  }
}

export async function handleOpenProject(
  payload: unknown,
  deps: ProjectHandlerDeps
): Promise<IoResult<OpenProjectResponse>> {
  const request = (payload ?? {}) as OpenProjectRequest
  const target =
    request.filePath ??
    (await chooseOpenPath({ title: '打开 FastLDA 项目', filters: PROJECT_FILTERS }))
  if (!target) {
    return { ok: false, error: { code: IO_INTERNAL_CODES.CANCELLED, message: '用户取消了打开' } }
  }

  try {
    const bytes = await readFileLimited(target, MAX_PROJECT_BYTES)
    const sniffed = sniffFormat(bytes, target)

    if (looksLikeProjectPackage(bytes) || sniffed.format === 'zip') {
      // 容器级校验归本领域（解压/哈希/清单/条目白名单），**内容级加载归 core**：
      // 因此这里不做文档解析，只把 design.json 原文交给 `loadDesignDocument`（迁移表只在 core 一处）。
      const outcome = readProjectPackage(bytes, { skipDocumentParse: true })
      if (!outcome.ok) {
        const first = outcome.issues[0]
        return {
          ok: false,
          error: {
            code: first?.code ?? 'CHK-FILE-04',
            message: first?.message ?? '项目包损坏',
            details: outcome.issues
          }
        }
      }
      const loaded = loadViaCore(outcome.designText)
      if (!loaded.ok) return salvageFailure(target, loaded.error, outcome.designText, deps)

      deps.logger.info('项目包已打开', {
        path: target,
        revision: loaded.revision,
        files: outcome.meta.fileList.length,
        readOnly: loaded.readOnly
      })
      return {
        ok: true,
        value: {
          path: target,
          bytes: bytes.byteLength,
          sha256: sha256Digest(bytes),
          document: loaded.document,
          revision: loaded.revision,
          contentHash: outcome.contentHash,
          ...(outcome.docHash === undefined ? {} : { docHash: outcome.docHash }),
          schemaVersion: loaded.schemaVersion,
          migrationNotes: loaded.migrationNotes,
          warnings: [
            ...outcome.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
            ...loaded.warnings.map((warning) => ({ code: warning.code, message: warning.message }))
          ],
          readOnly: loaded.readOnly,
          assets: outcome.assets,
          ...(outcome.uiState === undefined ? {} : { uiState: outcome.uiState }),
          ...(outcome.previewPng === undefined ? {} : { previewPng: outcome.previewPng })
        }
      }
    }

    // 普通文档与设计树共用 core 的内容级加载；树只在此处还原为扁平部件表。
    const text = utf8Decode(bytes)
    const normalized = normalizeDesignImportText(text)
    const loaded = loadViaCore(normalized.text)
    if (!loaded.ok) return salvageFailure(target, loaded.error, text, deps)
    deps.logger.info(normalized.sourceFormat === 'design-tree' ? '设计树已打开' : '设计文档已打开', {
      path: target,
      revision: loaded.revision,
      componentCount: normalized.componentCount,
      readOnly: loaded.readOnly
    })
    return {
      ok: true,
      value: {
        path: target,
        bytes: bytes.byteLength,
        sha256: sha256Digest(bytes),
        document: loaded.document,
        revision: loaded.revision,
        // 纯 JSON 文件：内容哈希就是文件字节的 sha256；
        // core 的指纹不在此处生成，由渲染进程用 `@fastlda/core` 的 `kernelDocFingerprint()` 计算
        contentHash: sha256Digest(bytes),
        schemaVersion: loaded.schemaVersion,
        migrationNotes: loaded.migrationNotes,
        warnings: loaded.warnings,
        readOnly: loaded.readOnly
      }
    }
  } catch (err) {
    const error = describeError(err)
    deps.logger.warn('打开项目失败（未修改任何文件）', { target, error })
    return { ok: false, error }
  }
}

interface CoreLoadOk {
  ok: true
  document: FastLDADocument
  revision: number
  schemaVersion: number
  migrationNotes: string[]
  warnings: { code: string; message: string }[]
  readOnly: boolean
}
type CoreLoadResult = CoreLoadOk | {
  ok: false
  error: {
    code: string
    message: string
    details?: unknown
    /**
     * 失败性质（核心契约 2026 权威分类，三类）：
     * - `unsupported-version`：文件由**更高 MAJOR** 生成（如 `fastlda.design/v2`）——
     *   原文件**没坏**，应提示升级应用，**不做抢救**（抢救是给"内容不可解析"用的）；
     * - `invalid-file`：`E_SCHEMA` 且非版本问题（损坏 / 未知家族 / 结构不符）；
     * - `invariant-defect`：**程序缺陷**（01 §6.3 明确"不是用户输入问题"）。
     */
    kind: 'invalid-file' | 'invariant-defect' | 'unsupported-version'
  }
}

/**
 * 调 `@fastlda/core` 的内容级加载（解析 → 家族/MAJOR 拒绝 → 迁移 → 结构校验 → 不变量）。
 *
 * **"程序缺陷"分类不在这里手写名单**——权威集合在 `@fastlda/contracts`：
 * `INVARIANT_ERROR_CODES`（12 条，逐条标注对应不变量）与 `isInvariantErrorCode(code)`。
 * 历史教训（核心契约 2026 两次抓到手抄名单的后果）：
 * ① **死分支**——抄了不存在的码（如 `E_AIRFOIL_INVALID`），该分支永不命中；
 * ② **误报**——漏抄真实存在的码（如 `E_AIRFOIL_LICENSE`、`E_SCALE_NOT_ALLOWED`），
 * 于是"设计里有程序缺陷"被报成"文件坏了"，真实缺陷被当成用户问题忽略。
 *
 * 用**结构化窄化**而不是直接相信返回类型：core 的 `loadDesignDocument` 与本文档是并行开发的，
 * 这里只依赖它"返回带 ok/document/readOnly/error 的对象"这一最小契约，避免签名微调时把宿主打崩。
 */
function loadViaCore(text: string): CoreLoadResult {
  const raw = loadDesignDocument(text) as unknown
  const bag = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const ok = bag['ok'] === true
  if (!ok) {
    const error = (typeof bag['error'] === 'object' && bag['error'] !== null ? bag['error'] : {}) as Record<
      string,
      unknown
    >
    const code = typeof error['code'] === 'string' ? (error['code'] as string) : 'E_SCHEMA'
    // 版本问题优先判（core 2026 已把"更高 MAJOR"从文案匹配升级为结构化信号 `unsupportedVersion`）：
    // 这类文件**没坏**，只是本程序读不了，所以既不抢救、也不该报"文件损坏"。
    const kind: 'invalid-file' | 'invariant-defect' | 'unsupported-version' =
      bag['unsupportedVersion'] === true
        ? 'unsupported-version'
        : isInvariantErrorCode(code)
          ? 'invariant-defect'
          : 'invalid-file'
    return {
      ok: false,
      error: {
        code,
        message: typeof error['message'] === 'string' ? (error['message'] as string) : '设计文档结构不合法',
        kind,
        // 不变量失败时 `violations` 会同时非空；两类信息都带上，抢救界面才能一次说清
        ...(bag['violations'] === undefined && error['refs'] === undefined
          ? {}
          : { details: { violations: bag['violations'] ?? null, refs: error['refs'] ?? null } })
      }
    }
  }
  const document = bag['document'] as FastLDADocument
  const revision =
    typeof (document as { revision?: unknown }).revision === 'number'
      ? ((document as { revision: number }).revision as number)
      : 0
  const schemaVersion =
    typeof (document as { schemaVersion?: unknown }).schemaVersion === 'number'
      ? ((document as { schemaVersion: number }).schemaVersion as number)
      : 1
  const migratedFrom = bag['migratedFrom']
  const warnings: { code: string; message: string }[] = []
  for (const item of Array.isArray(bag['warnings']) ? bag['warnings'] : []) {
    const entry = item as Record<string, unknown>
    warnings.push({
      code: typeof entry['code'] === 'string' ? (entry['code'] as string) : 'W_SCHEMA',
      message: typeof entry['message'] === 'string' ? (entry['message'] as string) : String(item)
    })
  }
  for (const item of Array.isArray(bag['violations']) ? bag['violations'] : []) {
    const entry = item as Record<string, unknown>
    warnings.push({
      code: typeof entry['code'] === 'string' ? (entry['code'] as string) : 'W_INVARIANT',
      message: typeof entry['message'] === 'string' ? (entry['message'] as string) : String(item)
    })
  }
  const readOnly = bag['readOnly'] === true || bag['newerMinorVersion'] === true
  if (readOnly) {
    warnings.unshift({
      code: 'CHK-VER-03',
      message: '文件的小版本高于本程序：以只读方式打开（不降级、不尽力解析、不允许覆盖保存）'
    })
  }
  return {
    ok: true,
    document,
    revision,
    schemaVersion,
    migrationNotes:
      typeof migratedFrom === 'number' ? [`v${migratedFrom} → v${schemaVersion}（由 @fastlda/core 迁移）`] : [],
    warnings,
    readOnly
  }
}

/**
 * 加载失败时**显式**处理，**绝不静默回落到另一套解析器继续当正常文档用**
 * （那会把迁移真相重新分叉，且排障无从下手）。
 *
 * 三类失败分开说（核心契约 2026 的权威分类），因为对用户是三件事：
 * - `unsupported-version`（文档 MAJOR 更高）：文件**没坏** → 提示升级应用，**不抢救**、不改原文件；
 * - `invalid-file`（`E_SCHEMA` 且非版本问题）：提示"无法按当前版本解析" → 只读抢救 + 导出原始 JSON；
 * - `invariant-defect`（12 个不变量码）：**程序缺陷**（01 §6.3 明确不是用户输入问题）→
 *   提示"设计数据不一致"，请用户附 `revision` 与 `design.json` 报缺陷，并写一条含 dump 的错误日志。
 * 后两类都只读抢救、都不写盘、都不建可编辑文档。
 */
function salvageFailure(
  target: string,
  error: {
    code: string
    message: string
    details?: unknown
    kind: 'invalid-file' | 'invariant-defect' | 'unsupported-version'
  },
  rawText: string,
  deps: ProjectHandlerDeps
): { ok: false; error: { code: string; message: string; details?: unknown } } {
  const isDefect = error.kind === 'invariant-defect'
  const isNewer = error.kind === 'unsupported-version'

  if (isDefect) {
    // 缺陷型失败要能复现：日志里带码、路径、长度与首尾摘录（不含绝对路径之外的环境信息）
    deps.logger.error('设计文档不变量校验失败（疑似程序缺陷）', {
      path: target,
      code: error.code,
      bytes: rawText.length,
      head: rawText.slice(0, 200),
      tail: rawText.slice(-200),
      violations: error.details ?? null
    })
  } else if (isNewer) {
    deps.logger.warn('设计文档由更高 MAJOR 版本生成，本程序读不了（原文件未改动）', {
      path: target,
      code: error.code
    })
  } else {
    deps.logger.warn('设计文档结构不合法，进入只读抢救模式（不写盘、不建可编辑文档）', {
      path: target,
      code: error.code
    })
  }

  // 三分文案（核心契约 2026 的权威分类）：
  // `unsupported-version` 的文件**没坏**，所以不给"抢救"这个动作（抢救是给"内容不可解析"用的），
  // 只提示升级应用；另两类才进只读抢救（原始 JSON 随 details 返回，可导出留档）。
  if (isNewer) {
    return {
      ok: false,
      error: {
        code: error.code,
        message:
          '该设计由更新版本的 FastLDA 生成（文档 MAJOR 更高）：请升级应用后再打开。' +
          '文件本身未被修改，也未被降级重写。',
        details: { kind: error.kind, path: target, salvageable: false }
      }
    }
  }

  const head = isDefect
    ? '设计数据不一致（程序缺陷，不是你的输入问题）'
    : '文件无法按当前版本解析'

  const action = isDefect
    ? '请把 `design.json` 与设计版本号（revision）一并反馈，这是需要修复的程序问题'
    : '可只读抢救：原始 JSON 已随 details 返回，可导出留档'

  return {
    ok: false,
    error: {
      code: error.code,
      message: `${head}：${error.message}（${action}；未创建可编辑文档）`,
      details: {
        salvageable: true,
        kind: error.kind,
        path: target,
        rawText,
        violations: error.details ?? null
      }
    }
  }
}

function defaultProjectFileName(request: SaveProjectRequest): string {
  const name = (request.document as { meta?: { name?: unknown } }).meta?.name
  const safe = typeof name === 'string' && name.trim().length > 0 ? name.trim() : '未命名设计'
  return `${sanitizeFileName(safe)}${PROJECT_PACKAGE_EXTENSION}`
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
}

export function projectBaseName(filePath: string): string {
  return basename(filePath)
}

/** 供恢复/自动保存复用的路径保护：拒绝把设计写进 sessions 目录之外的地方。 */
export function assertInsideSessions(sessionsRoot: string, target: string): void {
  const normalizedRoot = sessionsRoot.replace(/\\/g, '/').toLowerCase()
  const normalizedTarget = target.replace(/\\/g, '/').toLowerCase()
  if (!normalizedTarget.startsWith(normalizedRoot)) {
    throw new Error(`E_ACCESS_DENIED: 恢复文件必须位于 ${sessionsRoot} 内`)
  }
}

export { IO_ERROR_CODES }
