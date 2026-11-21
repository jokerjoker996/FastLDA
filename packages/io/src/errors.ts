/**
 * 交换与校验领域的稳定错误码（05 §5.7 A 第 8 条 / §5.9.2）。
 *
 * 规则：**界面按码分支、不按文案分支**；每个码都有 helpAnchor，
 * 帮助菜单里必须存在对应节点（05 §5.9.3 死链门禁）。
 */

export const IO_ERROR_CODES = {
  REVISION_CONFLICT: 'E_REVISION_CONFLICT',
  EXPORT_FAILED: 'E_EXPORT_FAILED',
  DISK_FULL: 'E_DISK_FULL',
  ACCESS_DENIED: 'E_ACCESS_DENIED',
  FILE_BUSY: 'E_FILE_BUSY',
  VALIDATE_FAILED: 'E_VALIDATE_FAILED',
  SNAPSHOT_STALE: 'E_SNAPSHOT_STALE',
  ASSET_CHANGED: 'E_ASSET_CHANGED',
  OOM: 'E_OOM',
  INVALID_UNIT: 'E_INVALID_UNIT',
  ZIP_LIMIT: 'E_ZIP_LIMIT'
} as const

export type IoErrorCode = (typeof IO_ERROR_CODES)[keyof typeof IO_ERROR_CODES]

/** 交换领域自己的附加码（对外接口/内部一致性用，同样进登记表） */
export const IO_INTERNAL_CODES = {
  /** JSON 无法解析 */
  JSON_PARSE: 'E_IO_JSON_PARSE',
  /** 文件格式与扩展名/魔数不一致 */
  FORMAT_MISMATCH: 'E_IO_FORMAT_MISMATCH',
  /** 回读校验失败（写出去的东西读不回来/数值不符） */
  READBACK_FAILED: 'E_IO_READBACK_FAILED',
  /** 包内缺少必需文件（design.json 等） */
  PACKAGE_INCOMPLETE: 'E_IO_PACKAGE_INCOMPLETE',
  /** 文件过大（超过单文件上限） */
  FILE_TOO_LARGE: 'E_IO_FILE_TOO_LARGE',
  /** 文件为空 */
  FILE_EMPTY: 'E_IO_FILE_EMPTY',
  /** 找不到文件 */
  FILE_NOT_FOUND: 'E_IO_FILE_NOT_FOUND',
  /** 用户取消对话框 */
  CANCELLED: 'E_IO_CANCELLED',
  /** 输入参数不合法 */
  BAD_REQUEST: 'E_IO_BAD_REQUEST'
} as const

export type IoInternalCode = (typeof IO_INTERNAL_CODES)[keyof typeof IO_INTERNAL_CODES]

/** 领域错误的统一形态：码 + 可读信息 + 可定位细节。 */
export interface IoError {
  code: string
  message: string
  details?: unknown
  helpAnchor?: string
}

export function ioError(code: string, message: string, details?: unknown): IoError {
  return details === undefined ? { code, message } : { code, message, details }
}

/** Node `fs` 错误 → 稳定错误码（05 §5.7 A 第 8 条的原因码集合）。 */
export function mapFileSystemError(err: unknown): IoError | null {
  if (typeof err !== 'object' || err === null) return null
  const rawCode = (err as { code?: unknown }).code
  const code = typeof rawCode === 'string' ? rawCode : ''
  const message = err instanceof Error ? err.message : String(err)
  switch (code) {
    case 'ENOSPC':
      return ioError(IO_ERROR_CODES.DISK_FULL, '磁盘空间不足，导出未完成；原文件保持原状', { cause: message })
    case 'EACCES':
    case 'EPERM':
      return ioError(IO_ERROR_CODES.ACCESS_DENIED, '没有写入权限（或目标被系统保护），导出未完成', {
        cause: message
      })
    case 'EBUSY':
      return ioError(IO_ERROR_CODES.FILE_BUSY, '目标文件正被其它程序占用，请关闭后重试', { cause: message })
    case 'ENOENT':
      return ioError(IO_INTERNAL_CODES.FILE_NOT_FOUND, '文件不存在或已被移动', { cause: message })
    case 'EEXIST':
      return ioError(IO_ERROR_CODES.FILE_BUSY, '目标文件已存在且不允许覆盖', { cause: message })
    case 'ENOMEM':
      return ioError(IO_ERROR_CODES.OOM, '内存不足，导出已中止（设计文档未被修改）', { cause: message })
    default:
      return null
  }
}

/** 把任意异常收敛成 IoError（不吞异常信息，只换形态）。 */
export function toIoError(err: unknown, fallbackCode = IO_ERROR_CODES.EXPORT_FAILED): IoError {
  const mapped = mapFileSystemError(err)
  if (mapped) return mapped
  const message = err instanceof Error ? err.message : String(err)
  // 业务层自己抛的稳定码（形如 `E_XXX: 说明`）原样透传
  const match = /^(E_[A-Z0-9_]+):\s*(.*)$/s.exec(message)
  if (match) return ioError(match[1] as string, match[2] as string)
  return ioError(fallbackCode, message)
}
