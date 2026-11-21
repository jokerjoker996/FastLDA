import { dirname, isAbsolute, join } from 'node:path'

/** 只有裸文件名才补默认目录；用户选择的绝对路径和相对子目录一律尊重。 */
export function withDefaultSaveDirectory(defaultPath: string | undefined, directory: string | undefined): string | undefined {
  if (!defaultPath || !directory || isAbsolute(defaultPath) || dirname(defaultPath) !== '.') return defaultPath
  return join(directory, defaultPath)
}
