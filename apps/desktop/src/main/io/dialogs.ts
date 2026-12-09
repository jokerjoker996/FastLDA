/**
 * 文件对话框封装（只在主进程可用；渲染进程通过通道请求）。
 *
 * 约定：对话框被取消返回 `null`，**不抛异常**——"用户点了取消"不是错误，
 * 界面只需要保持原状（05 §5.7 A：取消不写任何文件）。
 */

import { BrowserWindow, app, dialog } from 'electron'
import { mkdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { withDefaultSaveDirectory } from './save-path'

export interface DialogFileFilter {
  name: string
  extensions: string[]
}

export interface ChoosePathOptions {
  title: string
  /** 默认文件名或默认目录 */
  defaultPath?: string
  filters?: DialogFileFilter[]
  /** 目录选择而非文件选择 */
  directory?: boolean
}

function focusedWindow(): BrowserWindow | null {
  const windows = BrowserWindow.getAllWindows()
  return windows.find((window) => !window.isDestroyed()) ?? null
}

function saveDialogDefaultPath(defaultPath: string | undefined): string | undefined {
  const preferred = process.env.FASTLDA_PROJECT_DIR?.trim()
  if (preferred) {
    try {
      const directory = resolve(preferred)
      // 已失效的历史路径不再自动重建，避免测试目录被误当成正式工作区。
      if (statSync(directory).isDirectory()) return withDefaultSaveDirectory(defaultPath, directory)
    } catch {
      // 指定目录不可用时继续尝试系统文档目录。
    }
  }
  try {
    const directory = resolve(app.getPath('documents'), 'FastLDA项目')
    mkdirSync(directory, { recursive: true })
    return withDefaultSaveDirectory(defaultPath, directory)
  } catch {
    return defaultPath
  }
}

export async function chooseSavePath(options: ChoosePathOptions): Promise<string | null> {
  const window = focusedWindow()
  const defaultPath = saveDialogDefaultPath(options.defaultPath)
  const result = window
    ? await dialog.showSaveDialog(window, {
        title: options.title,
        ...(defaultPath === undefined ? {} : { defaultPath }),
        ...(options.filters === undefined ? {} : { filters: options.filters })
      })
    : await dialog.showSaveDialog({
        title: options.title,
        ...(defaultPath === undefined ? {} : { defaultPath }),
        ...(options.filters === undefined ? {} : { filters: options.filters })
      })
  if (result.canceled || !result.filePath) return null
  return result.filePath
}

export async function chooseOpenPath(options: ChoosePathOptions): Promise<string | null> {
  const window = focusedWindow()
  const properties: ('openFile' | 'openDirectory')[] = options.directory ? ['openDirectory'] : ['openFile']
  const result = window
    ? await dialog.showOpenDialog(window, {
        title: options.title,
        properties,
        ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }),
        ...(options.filters === undefined ? {} : { filters: options.filters })
      })
    : await dialog.showOpenDialog({
        title: options.title,
        properties,
        ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }),
        ...(options.filters === undefined ? {} : { filters: options.filters })
      })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0] ?? null
}

export const PROJECT_FILTERS: DialogFileFilter[] = [
  { name: 'FastLDA 项目包', extensions: ['fastlda'] },
  { name: '设计文档 / 设计树 JSON', extensions: ['json'] }
]

export const MESH_FILTERS: DialogFileFilter[] = [
  { name: '三维模型', extensions: ['glb', 'gltf', 'stl', 'obj', 'step', 'stp'] }
]

export const EXPORT_FILTERS: Record<'glb' | 'stl' | 'obj', DialogFileFilter[]> = {
  glb: [{ name: 'glTF 二进制 (GLB)', extensions: ['glb'] }],
  stl: [{ name: 'STL 网格', extensions: ['stl'] }],
  obj: [{ name: 'Wavefront OBJ', extensions: ['obj'] }]
}
