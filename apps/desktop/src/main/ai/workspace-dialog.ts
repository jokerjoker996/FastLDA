import { stat } from 'node:fs/promises'

/** 原生目录对话框不能使用系统记住的失效位置；只接受当前真实存在的目录。 */
export async function workspaceDialogDefaultPath(workspaceRoot: string | undefined, documents: string, home: string): Promise<string> {
  const exists = async (path: string): Promise<boolean> => stat(path).then(info => info.isDirectory()).catch(() => false)
  if (workspaceRoot && await exists(workspaceRoot)) return workspaceRoot
  if (await exists(documents)) return documents
  return home
}
