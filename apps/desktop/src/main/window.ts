/**
 * 主窗口创建与安全基线（06 §5.4 / R11 / A16）。
 *
 * 安全默认值全部显式写死，不依赖 Electron 的默认行为：
 * `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、
 * 只加载一个 preload、拒绝新窗口、拒绝外部导航、拒绝 webview。
 *
 * 无 GPU 是可选项（E2E 里 `--force-device-scale-factor` + 禁 GPU 更稳，06 §6.2 L4），
 * 这里只在环境变量要求时关闭，避免开发机看不了三维视口。
 */

import { BrowserWindow, shell } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Logger } from './public/logger'
import type { MainWindowLike } from './public/module-registry'

/** 主进程产物目录：out/main → 兄弟目录 out/preload、out/renderer */
const MAIN_DIR = dirname(fileURLToPath(import.meta.url))
const APP_OUT_DIR = dirname(MAIN_DIR)

/** preload 产物：`out/preload/index.cjs`（sandbox 下必须是 CJS，见 electron.vite.config.ts） */
export const PRELOAD_PATH = join(APP_OUT_DIR, 'preload', 'index.cjs')
/** renderer 产物入口 */
export const RENDERER_HTML = join(APP_OUT_DIR, 'renderer', 'index.html')

export interface CreateWindowOptions {
  isDev: boolean
  logger: Logger
  /** 开发时由 electron-vite 注入；生产为 undefined */
  rendererUrl?: string | undefined
  /** 固定窗口尺寸（E2E 需要可预测的尺寸，06 §6.2 L4） */
  width?: number
  height?: number
}

/** 适配 MainWindowLike，供模块注册上下文使用（不泄漏 BrowserWindow 类型） */
export function asMainWindowLike(win: BrowserWindow | null): MainWindowLike | null {
  if (!win || win.isDestroyed()) return null
  return {
    id: win.id,
    isDestroyed: () => win.isDestroyed(),
    show: () => win.show(),
    focus: () => win.focus(),
    webContents: {
      send: (channel: string, ...args: unknown[]) => win.webContents.send(channel, ...args)
    }
  }
}

export function createMainWindow(options: CreateWindowOptions): BrowserWindow {
  const { isDev, logger, rendererUrl } = options

  const win = new BrowserWindow({
    width: options.width ?? 1440,
    height: options.height ?? 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#ffffff',
    icon: isDev
      ? join(APP_OUT_DIR, '..', '..', '..', 'FastLDA品牌', 'FastLDA_icon_256.png')
      : join(process.resourcesPath, 'assets', 'icon.png'),
    title: 'FastLDA Copilot 1.0.0 · 概念几何设计',
    webPreferences: {
      preload: PRELOAD_PATH,
      // ── 安全基线，不可放宽 ──
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      // 渲染进程与主进程之间只有 preload 白名单这一条路
      additionalArguments: []
    }
  })

  // 首帧就绪后再显示，避免白屏闪烁；超时兜底防止"永远不显示"
  let shown = false
  const showOnce = (): void => {
    if (shown || win.isDestroyed()) return
    shown = true
    win.show()
    logger.info('主窗口已显示')
  }
  win.once('ready-to-show', showOnce)
  setTimeout(showOnce, 4000)

  // 拒绝新窗口：外链交给系统浏览器，其余一律拒绝
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // 拒绝外部导航：只允许停留在自己的入口（dev 服务器或 file://）
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = rendererUrl ? url.startsWith(rendererUrl) : url.startsWith('file://')
    if (!allowed) {
      event.preventDefault()
      logger.warn('已阻止渲染进程导航到外部地址', { url })
    }
  })

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
    logger.warn('已阻止 webview 挂载')
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.error('渲染进程退出', details)
  })

  if (rendererUrl) {
    void win.loadURL(rendererUrl)
    if (isDev) logger.info('以开发模式加载渲染进程', { rendererUrl })
  } else {
    void win.loadFile(RENDERER_HTML)
  }

  return win
}
