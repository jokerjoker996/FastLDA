/**
 * 主进程组装根（composition root）。
 *
 * 职责只有三件：
 * 1) 把公共设施（日志 / 路径 / 密钥端口 / IPC 路由）造出来；
 * 2) 注册工程交付自己负责的内置通道（app.info / help.open）；
 * 3) 挂载可选模块（io / ai）注册点，缺模块不阻塞启动。
 *
 * 这里刻意**不做**任何业务：不含几何、不含文档、不含导出。
 * 06 §4.1 R-E：`src/main` 不得 import `three` 或 geometry 生成器。
 */

import { shell } from 'electron'
import { createLogger, type Logger } from './public/logger'
import { createAppPaths, type AppPaths } from './public/paths'
import { createIpcRouter, type IpcRouter } from './public/ipc-router'
import { IPC_CHANNELS, CHANNEL_OWNERS, IPC_CHANNEL_LIST } from './public/channels'
import {
  loadOptionalModules,
  type MainModuleContext,
  type MainWindowLike,
  type ModuleLoadResult
} from './public/module-registry'
import {
  createElectronEncryptionPort,
  createSecretStore,
  type SecretStore
} from './public/safe-secret-store'
import { cleanupStaleTemp, ensureDir } from './public/atomic-file'

export interface BootstrapOptions {
  /** userData 根。**只允许在 index.ts 里通过 app.getPath 取一次**，测试可注入临时目录 */
  userData: string
  /** 资源根（dev=仓库根；打包后=process.resourcesPath） */
  resourcesRoot: string
  isDev: boolean
  appVersion: string
  /** 窗口访问器：窗口可能被重建，所以传函数而不是实例 */
  getMainWindow: () => MainWindowLike | null
  /** 允许测试替换模块导入器（默认动态 import） */
  importer?: (specifier: string) => Promise<unknown>
}

export interface BootstrapResult {
  router: IpcRouter
  paths: AppPaths
  logger: Logger
  secrets: SecretStore
  moduleResults: ModuleLoadResult[]
  /** 已注册通道（用于"关于"面板与 E2E 断言） */
  registeredChannels: string[]
}

export async function bootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
  const paths = createAppPaths({
    userData: options.userData,
    resourcesRoot: options.resourcesRoot
  })

  const logger = createLogger({ filePath: paths.logFile, level: options.isDev ? 'debug' : 'info' })
  logger.info('FastLDA 主进程启动', {
    appVersion: options.appVersion,
    userData: paths.userData,
    isDev: options.isDev,
    electron: process.versions['electron'],
    node: process.versions.node,
    chrome: process.versions.chrome,
    platform: process.platform
  })

  // 恢复目录骨架 + tmp 残留清理（01 §6.6.1：删 tmp 超 24h，**不删快照**）
  await ensureDir(paths.sessions)
  await ensureDir(paths.logs)

  const secrets = createSecretStore({ dir: paths.secrets, port: createElectronEncryptionPort() })

  const router = createIpcRouter(IPC_CHANNEL_LIST)

  registerBuiltinHandlers(router, paths, secrets, options, logger)

  const ctx: MainModuleContext = {
    router,
    paths,
    logger,
    secrets,
    appVersion: options.appVersion,
    isDev: options.isDev,
    getMainWindow: options.getMainWindow
  }

  const moduleResults = await loadOptionalModules(ctx, undefined, options.importer)

  // 启动期把"哪些通道真的挂上了"写进日志：并行开发时这是最快的接口体检
  logger.info('IPC 通道注册完成', {
    registered: router.listRegistered(),
    modules: moduleResults.map((m) => ({ id: m.id, loaded: m.loaded, channels: m.registeredChannels }))
  })

  // 清理每个设计的 tmp/ 里上次异常退出留下的半成品（**不删快照**，01 §6.6.1）
  const removed = await cleanupAllSessionTemps(paths.sessions)
  if (removed > 0) logger.info('已清理 sessions 下的陈旧临时文件', { removed })

  // 加密后端可用性：不可用时必须**显式告警**，绝不能悄悄退回明文（06 §5.4 / R25）
  const availability = await secrets.availability()
  if (availability.available) {
    logger.info('密钥加密后端可用', { backend: availability.backend })
  } else {
    logger.warn('密钥加密后端不可用，AI 密钥将无法保存（不会退化为明文落盘）', {
      reason: availability.reason
    })
  }

  return {
    router,
    paths,
    logger,
    secrets,
    moduleResults,
    registeredChannels: router.listRegistered()
  }
}

/**
 * 工程交付自有的内置通道。
 * 只做"应用自身信息"与"打开离线帮助"，不承载任何领域业务。
 */
function registerBuiltinHandlers(
  router: IpcRouter,
  paths: AppPaths,
  secrets: SecretStore,
  options: BootstrapOptions,
  logger: Logger
): void {
  router.register(IPC_CHANNELS.APP_INFO, async () => {
    const availability = await secrets.availability()
    return {
      appVersion: options.appVersion,
      electron: process.versions['electron'] ?? 'unknown',
      chrome: process.versions.chrome ?? 'unknown',
      node: process.versions.node,
      v8: process.versions.v8 ?? 'unknown',
      platform: process.platform,
      arch: process.arch,
      isDev: options.isDev,
      paths: {
        userData: paths.userData,
        docs: paths.docs,
        sessions: paths.sessions
      },
      credentialBackend: availability,
      // 通道归属表给"帮助/关于"面板做能力自检
      channels: IPC_CHANNEL_LIST.map((channel) => ({
        channel,
        owner: CHANNEL_OWNERS[channel],
        registered: router.isRegistered(channel)
      }))
    }
  })

  router.register(IPC_CHANNELS.HELP_OPEN, async () => {
    // 离线帮助：直接开系统文件管理器指向 docs/，不引 CDN、不开内嵌浏览器（06 §6.1 第 8 项）
    const error = await shell.openPath(paths.docs)
    if (error) {
      logger.warn('打开帮助目录失败', { docs: paths.docs, error })
      return { opened: false, path: paths.docs, error }
    }
    return { opened: true, path: paths.docs }
  })
}

/**
 * 遍历 <userData>/sessions/<documentId>/tmp 做残留清理。
 * 只删临时区的陈旧文件，**绝不触碰 design.<revision>.json 快照**（01 §6.6.1）。
 */
async function cleanupAllSessionTemps(sessionsRoot: string): Promise<number> {
  let entries: string[]
  try {
    const { promises: fs } = await import('node:fs')
    const dirents = await fs.readdir(sessionsRoot, { withFileTypes: true })
    entries = dirents.filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return 0
  }

  let removed = 0
  for (const name of entries) {
    removed += await cleanupStaleTemp(`${sessionsRoot}/${name}/tmp`)
  }
  return removed
}
