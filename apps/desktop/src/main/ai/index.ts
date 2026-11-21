/**
 * `apps/desktop/src/main/ai` 公共入口
 *
 * 只有这个文件与 `safe-storage-backend.ts` 允许 import `electron`；
 * 其余文件保持"纯 node + 纯 TS"，便于在没有 Electron 的环境里跑测试。
 *
 * 主进程接线（建议放在 `main/index.ts` 的 `app.whenReady()` 之后）：
 * ```ts
 * import { ipcMain } from 'electron'
 * import { createElectronAiModule, bindAiIpcHandlers } from './ai'
 *
 * const ai = await createElectronAiModule({ appDataDir: app.getPath('appData'), gateway, lookup })
 * bindAiIpcHandlers(ai.handlers, (channel, handler) => ipcMain.handle(channel, (_event, payload) => handler(payload)))
 * app.on('will-quit', () => { void ai.dispose() })
 * ```
 */

import { safeStorage } from 'electron'
import type { AiPolicy, CommandGatewayPort, DesignLookupPort } from '@fastlda/ai'
import { createSafeStorageBackend } from './safe-storage-backend'
import { createMainAiModule } from './service'
import type { MainAiModule, MainAiModuleOptions } from './service'

export { createAiIpcHandlers, bindAiIpcHandlers, describePolicy } from './ipc-handlers'
export type { AiIpcHandlerDeps, IpcHandler } from './ipc-handlers'
export { AI_CHANNELS, AI_EVENTS, AI_IPC } from './ipc-channels'
export { mainModule } from './main-module'
export { createMainAiModule } from './service'
export type { MainAiModule, MainAiModuleOptions } from './service'
export { createSafeStorageBackend, describeSafeStorage } from './safe-storage-backend'
export { createAiPaths, assertSafeProviderId, dayStampOf } from './paths'
export type { AiPaths } from './paths'
export { atomicWriteFile, createEncryptedSecretFiles, createJsonConfigFile, ensureDirectory } from './file-ports'
export { createNodePorts, createSystemFetch, systemClock, systemIds, systemTimers } from './node-ports'
export type { NodePorts } from './node-ports'
export { createCommandGateway, toCommandResultLike, toPreviewSessionLike } from './command-gateway'
export type { CoreCommandBusLike, CoreCommandResultLike, CorePreviewSessionLike } from './command-gateway'

export interface ElectronAiModuleOptions extends Omit<MainAiModuleOptions, 'secretBackend'> {
  /** 测试可注入替身；默认 Electron `safeStorage`（必须在 app ready 之后） */
  secretBackend?: MainAiModuleOptions['secretBackend']
}

/**
 * Electron 版组合根：注入 `safeStorage` 异步后端。
 * 调用前必须 `await app.whenReady()` —— safeStorage 要求 app ready 之后才可用。
 */
export async function createElectronAiModule(options: ElectronAiModuleOptions): Promise<MainAiModule> {
  const secretBackend = options.secretBackend ?? createSafeStorageBackend({ api: safeStorage as never })
  return createMainAiModule({ ...options, secretBackend })
}

/** 供 `main/index.ts` 打印一行启动信息（不含密钥/密文） */
export function describeAiConfigPaths(module: MainAiModule): string {
  return `AI 配置：${module.paths.providersFile}；密钥目录：${module.paths.secretsDir}`
}

/** 便捷类型：`main/index.ts` 需要的东西 */
export type { AiPolicy, CommandGatewayPort, DesignLookupPort }
