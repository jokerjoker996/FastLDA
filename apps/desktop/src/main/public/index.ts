/**
 * 主进程公共设施的统一出口。
 *
 * 只有 `apps/desktop/src/main/**` 允许 import 本目录；
 * `packages/**` 与 `src/renderer/**` 不得 import（06 §4.1 R-D 导入方向）。
 */

export * from './channels'
export * from './atomic-file'
export * from './logger'
export * from './paths'
export * from './ipc-router'
export * from './module-registry'
export * from './safe-secret-store'
