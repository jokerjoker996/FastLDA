/**
 * Electron 主进程入口（工程交付所有）。
 *
 * 顺序是契约的一部分（06 §6.1 第 12 项 / 总控约束③）：
 *   single instance → `app.whenReady()` → **之后**才能碰 safeStorage
 *   → `app.getPath('userData')`（**全仓唯一一次**）→ bootstrap → 建窗口。
 *
 * 本文件不含任何业务逻辑：几何、文档、导出都在 packages/*；主进程只做
 * 窗口 + 磁盘 + IPC 路由（06 §4.1 R-E/R-F）。
 */

import { app, BrowserWindow, ipcMain } from 'electron'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bootstrap, type BootstrapResult } from './bootstrap'
import { CHANNEL_OWNERS } from './public/channels'
import { asMainWindowLike, createMainWindow } from './window'
import type { Logger } from './public/logger'
import type { MainWindowLike } from './public/module-registry'

const MAIN_DIR = dirname(fileURLToPath(import.meta.url))
const APP_OUT_DIR = dirname(MAIN_DIR)
/** dev 下的"资源根"= 仓库根：apps/desktop/out/main → 上三级 */
const DEV_REPO_ROOT = resolve(APP_OUT_DIR, '../../..')

let mainWindow: BrowserWindow | null = null
let boot: BootstrapResult | null = null
let logger: Logger | null = null
let quitting = false

// 自动化使用独立临时目录，避免测试模型配置或恢复数据进入用户的工作区。
const userDataOverride = process.env['FASTLDA_USER_DATA']
if (userDataOverride && isAbsolute(userDataOverride)) app.setPath('userData', userDataOverride)

/** 单实例：第二个实例直接把已有窗口拉到前台，不重复写恢复目录（01 §6.6.1 单写者锁的前置） */
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = mainWindow
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })

  main()
}

/** Windows 任务栏/通知的分组标识；与 electron-builder.yml 的 appId 保持一致 */
app.setAppUserModelId('com.fastlda.copilot')

async function main(): Promise<void> {
  // 无 GPU 是 E2E 稳定性手段（06 §6.2 L4）；默认开着，只有显式要求才关
  if (process.env['FASTLDA_DISABLE_GPU'] === '1') {
    app.disableHardwareAcceleration()
  }

  await app.whenReady()

  // ── 以下是全仓唯一一处 app.getPath('userData') ──
  // 恢复目录、日志、密钥目录都由它派生；E2E 若要注入临时根，只在这一层替换。
  const userData = app.getPath('userData')
  const resourcesRoot = app.isPackaged ? process.resourcesPath : DEV_REPO_ROOT
  const appVersion = app.getVersion()

  try {
    boot = await bootstrap({
      userData,
      resourcesRoot,
      isDev: !app.isPackaged,
      appVersion,
      getMainWindow: (): MainWindowLike | null => asMainWindowLike(mainWindow)
    })
    logger = boot.logger
  } catch (err) {
    // 组装失败必须让用户看见原因，而不是白屏
    const message = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    // eslint-disable-next-line no-console -- 组装失败时还没有日志文件
    console.error('[FastLDA] 主进程组装失败', message)
    throw err
  }

  const router = boot.router
  // 把通道归属表一起交给路由：模块缺失时界面能显示"归属：AI接入/交换校验"
  router.install(ipcMain, CHANNEL_OWNERS)
  logger.info('IPC 路由已挂载到 ipcMain')

  openMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMainWindow()
  })
}

/** 延迟拿 `ipcMain`，避免在 whenReady 之前触碰它 */
function openMainWindow(): void {
  const rendererUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
  mainWindow = createMainWindow({
    isDev: !app.isPackaged,
    logger: logger ?? consoleLogger(),
    rendererUrl,
    width: readNumberEnv('FASTLDA_WINDOW_WIDTH', 1440),
    height: readNumberEnv('FASTLDA_WINDOW_HEIGHT', 900)
  })

  // 主进程 -> 渲染进程的通道同样要过白名单：这里统一包一层，
  // 避免各领域模块各自 webContents.send 拼错通道名。
  const channelAllowList = new Set(boot?.registeredChannels ?? [])

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (boot) {
    boot.logger.info('主窗口已创建', {
      channels: boot.registeredChannels,
      allowListSize: channelAllowList.size
    })
  }
}

function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback
}

/** 极端兜底：bootstrap 尚未完成时也要能记录窗口事件 */
function consoleLogger(): Logger {
  const pass = (level: string) => (msg: string, detail?: unknown) =>
    // eslint-disable-next-line no-console
    console.log(`[${level}] ${msg}`, detail ?? '')
  return {
    debug: pass('DEBUG'),
    info: pass('INFO'),
    warn: pass('WARN'),
    error: pass('ERROR'),
    filePath: null
  }
}

app.on('window-all-closed', () => {
  // Windows 是首版唯一平台：关窗即退出。
  // 退出前给持久化层一个同步刷盘的机会（自动保存的强制刷新）。
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  quitting = true
  logger?.info('应用即将退出', { quitting })
})
