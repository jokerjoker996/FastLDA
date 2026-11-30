/**
 * AI IPC 通道白名单（06 §5.4「renderer ↔ 主进程只能走 preload 白名单 IPC」）
 *
 * 约定：
 * - 通道名一律 `fastlda:ai/<动作>`，由 preload 逐条显式暴露（不通配）；
 * - **响应中永不包含密钥**：`save-provider` / `update-provider` 可以**接收**一次明文密钥，
 *   但返回值只有 `hasSecret: boolean`；
 * - 所有错误经 `toAiErrorPayload` 脱敏后才跨进程。
 */

export const AI_IPC = {
  listProviders: 'fastlda:ai/list-providers',
  getProvider: 'fastlda:ai/get-provider',
  saveProvider: 'fastlda:ai/save-provider',
  updateProvider: 'fastlda:ai/update-provider',
  deleteProvider: 'fastlda:ai/delete-provider',
  setDefaultProvider: 'fastlda:ai/set-default-provider',
  testConnection: 'fastlda:ai/test-connection',
  runTurn: 'fastlda:ai/run-turn',
  acceptPreview: 'fastlda:ai/accept-preview',
  rejectPreview: 'fastlda:ai/reject-preview',
  getStatus: 'fastlda:ai/get-status',
  clearSecrets: 'fastlda:ai/clear-secrets',
  scadProbe: 'fastlda:ai/scad-probe',
} as const

export type AiChannel = (typeof AI_IPC)[keyof typeof AI_IPC]

export const AI_CHANNELS: readonly string[] = Object.values(AI_IPC)

/** 主进程 → 渲染进程的事件通道（单向通知，便于面板实时更新） */
export const AI_EVENTS = {
  statusChanged: 'fastlda:ai/event/status-changed',
  runEvent: 'fastlda:ai/event/run-event',
} as const
