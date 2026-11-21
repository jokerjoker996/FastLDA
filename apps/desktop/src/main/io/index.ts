/**
 * 主进程 IO 模块入口（`apps/desktop/src/main/io/**` = **唯一写盘者**，06 §4.1 R-F）。
 *
 * 注册约定见 `public/module-registry.ts`：导出 `mainModule = { id, register }`，
 * 由 `bootstrap.ts` 动态加载后调用 `register(ctx)`；**不得**自己 `ipcMain.handle`。
 *
 * 归属通道（`CHANNEL_OWNERS` 里标记为"交换校验"的 10 条）：
 *   design.saveProject / openProject / autosave / listRecovery / loadRecovery / discardRecovery
 *   io.exportBinary / importBinary / verifyFiles / validateDesign
 *
 * 失败语义：业务失败返回 `{ ok:false, error:{ code, ...} }`（界面按码分支），
 * 只有程序错误才抛异常（由路由兜成 `E_HANDLER_FAILED`）。
 */

import { IPC_CHANNELS } from '../public/channels'
import type { MainModule, MainModuleContext } from '../public/module-registry'
import { handleOpenProject, handleSaveProject } from './project-handlers'
import { handleAutosave, handleDiscardRecovery, handleListRecovery, handleLoadRecovery } from './recovery-handlers'
import { handleExportBinary, handleImportBinary, handleVerifyFiles } from './exchange-handlers'
import { handleValidateDesign } from './validate-handler'

export const IO_MODULE_ID = 'io'

export function registerIoModule(ctx: MainModuleContext): void {
  const projectDeps = { paths: ctx.paths, logger: ctx.logger, appVersion: ctx.appVersion }
  const recoveryDeps = { paths: ctx.paths, logger: ctx.logger }
  const exchangeDeps = { paths: ctx.paths, logger: ctx.logger, appVersion: ctx.appVersion }
  const validateDeps = { logger: ctx.logger }

  ctx.router.register(IPC_CHANNELS.DESIGN_SAVE_PROJECT, (payload) => handleSaveProject(payload, projectDeps))
  ctx.router.register(IPC_CHANNELS.DESIGN_OPEN_PROJECT, (payload) => handleOpenProject(payload, projectDeps))

  ctx.router.register(IPC_CHANNELS.DESIGN_AUTOSAVE, (payload) => handleAutosave(payload, recoveryDeps))
  ctx.router.register(IPC_CHANNELS.DESIGN_LIST_RECOVERY, (payload) => handleListRecovery(payload, recoveryDeps))
  ctx.router.register(IPC_CHANNELS.DESIGN_LOAD_RECOVERY, (payload) => handleLoadRecovery(payload, recoveryDeps))
  ctx.router.register(IPC_CHANNELS.DESIGN_DISCARD_RECOVERY, (payload) => handleDiscardRecovery(payload, recoveryDeps))

  ctx.router.register(IPC_CHANNELS.IO_EXPORT_BINARY, (payload) => handleExportBinary(payload, exchangeDeps))
  ctx.router.register(IPC_CHANNELS.IO_IMPORT_BINARY, (payload) => handleImportBinary(payload, exchangeDeps))
  ctx.router.register(IPC_CHANNELS.IO_VERIFY_FILES, (payload) => handleVerifyFiles(payload, exchangeDeps))

  ctx.router.register(IPC_CHANNELS.IO_VALIDATE_DESIGN, (payload) => handleValidateDesign(payload, validateDeps))

  ctx.logger.info('IO 模块已注册（唯一写盘者）', {
    channels: [
      IPC_CHANNELS.DESIGN_SAVE_PROJECT,
      IPC_CHANNELS.DESIGN_OPEN_PROJECT,
      IPC_CHANNELS.DESIGN_AUTOSAVE,
      IPC_CHANNELS.DESIGN_LIST_RECOVERY,
      IPC_CHANNELS.DESIGN_LOAD_RECOVERY,
      IPC_CHANNELS.DESIGN_DISCARD_RECOVERY,
      IPC_CHANNELS.IO_EXPORT_BINARY,
      IPC_CHANNELS.IO_IMPORT_BINARY,
      IPC_CHANNELS.IO_VERIFY_FILES,
      IPC_CHANNELS.IO_VALIDATE_DESIGN
    ]
  })
}

export const mainModule: MainModule = {
  id: IO_MODULE_ID,
  register: registerIoModule
}

export default mainModule

export { handleOpenProject, handleSaveProject }
export { handleAutosave, handleDiscardRecovery, handleListRecovery, handleLoadRecovery }
export { handleExportBinary, handleImportBinary, handleVerifyFiles }
export { handleValidateDesign }
