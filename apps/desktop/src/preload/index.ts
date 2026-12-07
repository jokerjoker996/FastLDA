/**
 * preload 入口 —— 渲染进程与主进程之间**唯一**的通道（06 §5.4 / R11 / A16）。
 *
 * 三条不可放宽的规则：
 * 1) **不做直通**：绝不暴露 `ipcRenderer`、`invoke` 之外的原语；不发散 `send` 通道。
 * 2) **白名单前置**：白名单校验发生在 preload 内部，拼错的通道名连主进程都到不了。
 * 3) **信封归一**：主进程回什么就转什么（`{ok:true,value}` / `{ok:false,error}`），
 *    渲染进程永远不需要 try/catch 区分"通道不存在"与"业务失败"。
 *
 * 窗口启用 `sandbox: true`，因此本文件必须是 CJS 产物（`out/preload/index.cjs`，
 * 见 `electron.vite.config.ts`），且**不得** import 任何 Node 内置模块。
 */

import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, IPC_CHANNEL_LIST, type IpcChannel } from '../main/public/channels'
import type { FastLdaApi, IpcEnvelope } from './api'

/** 白名单的运行时集合：O(1) 判定，且与 channels.ts 保持单一来源 */
const ALLOWED = new Set<string>(IPC_CHANNEL_LIST)

/** preload 自身产生的错误码（与主进程 ipc-router 的错误码并列，前缀一致） */
export const PRELOAD_ERROR_CODES = {
  /** 通道不在白名单内，preload 直接拒绝，不发起 IPC */
  CHANNEL_BLOCKED: 'E_CHANNEL_BLOCKED_IN_PRELOAD',
  /** 主进程返回的不是合法信封（例如旧版本主进程），按失败处理而不是把 undefined 交给界面 */
  ENVELOPE_MALFORMED: 'E_ENVELOPE_MALFORMED',
  /** ipcRenderer.invoke 本身失败（主进程崩溃 / 通道未挂载） */
  TRANSPORT_FAILED: 'E_IPC_TRANSPORT_FAILED'
} as const

function fail(code: string, message: string, details?: unknown): IpcEnvelope<never> {
  return { ok: false, error: details === undefined ? { code, message } : { code, message, details } }
}

/**
 * 统一调用入口。
 *
 * 期望值由调用方用泛型标注，preload 不做运行时校验——语义归 `packages/contracts`，
 * 重复实现一份 schema 只会在并行开发里制造两个真相。
 */
async function call<T>(channel: IpcChannel, payload?: unknown): Promise<IpcEnvelope<T>> {
  if (!ALLOWED.has(channel)) {
    return fail(PRELOAD_ERROR_CODES.CHANNEL_BLOCKED, `通道不在白名单内：${channel}`)
  }
  let raw: unknown
  try {
    raw = await ipcRenderer.invoke(channel, payload)
  } catch (err) {
    return fail(
      PRELOAD_ERROR_CODES.TRANSPORT_FAILED,
      `IPC 调用失败：${channel}`,
      err instanceof Error ? err.message : String(err)
    )
  }
  if (typeof raw !== 'object' || raw === null || !('ok' in raw)) {
    return fail(PRELOAD_ERROR_CODES.ENVELOPE_MALFORMED, `主进程返回的信封不合法：${channel}`)
  }
  return raw as IpcEnvelope<T>
}

const api: FastLdaApi = {
  // 只读快照；`as readonly string[]` 避免渲染进程把它当成可写数组去改
  channels: IPC_CHANNEL_LIST,

  invoke<T = unknown>(channel: string, payload?: unknown): Promise<IpcEnvelope<T>> {
    // 通用入口同样过白名单（不允许以"通用"为名绕开枚举）
    if (!ALLOWED.has(channel)) {
      return Promise.resolve(
        fail(PRELOAD_ERROR_CODES.CHANNEL_BLOCKED, `通道不在白名单内：${channel}`)
      )
    }
    return call<T>(channel as IpcChannel, payload)
  },

  app: {
    info: () => call(IPC_CHANNELS.APP_INFO)
  },

  help: {
    open: () => call(IPC_CHANNELS.HELP_OPEN)
  },

  design: {
    saveProject: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.DESIGN_SAVE_PROJECT, payload),
    openProject: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.DESIGN_OPEN_PROJECT, payload),
    autosave: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.DESIGN_AUTOSAVE, payload),
    listRecovery: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.DESIGN_LIST_RECOVERY, payload),
    loadRecovery: <T = unknown>(payload?: unknown) =>
      call<T>(IPC_CHANNELS.DESIGN_LOAD_RECOVERY, payload),
    discardRecovery: <T = unknown>(payload?: unknown) =>
      call<T>(IPC_CHANNELS.DESIGN_DISCARD_RECOVERY, payload)
  },

  io: {
    exportBinary: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.IO_EXPORT_BINARY, payload),
    exportStep: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.IO_EXPORT_STEP, payload),
    exportDesignData: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.IO_EXPORT_DESIGN_DATA, payload),
    importBinary: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.IO_IMPORT_BINARY, payload),
    verifyFiles: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.IO_VERIFY_FILES, payload),
    validateDesign: <T = unknown>(payload?: unknown) =>
      call<T>(IPC_CHANNELS.IO_VALIDATE_DESIGN, payload)
  },

  ai: {
    status: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_STATUS, payload),
    setCredential: <T = unknown>(payload?: unknown) =>
      call<T>(IPC_CHANNELS.AI_SET_CREDENTIAL, payload),
    clearCredential: <T = unknown>(payload?: unknown) =>
      call<T>(IPC_CHANNELS.AI_CLEAR_CREDENTIAL, payload),
    suggestCommands: <T = unknown>(payload?: unknown) =>
      call<T>(IPC_CHANNELS.AI_SUGGEST_COMMANDS, payload),
    capabilities: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_CAPABILITIES, payload),
    testConnection: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_TEST_CONNECTION, payload),
    approve: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_APPROVE, payload),
    cancel: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_CANCEL, payload),
    setWorkspace: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_SET_WORKSPACE, payload),
    setExtension: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_SET_EXTENSION, payload),
    installSkill: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_INSTALL_SKILL, payload),
    installPlugin: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_INSTALL_PLUGIN, payload),
    importAttachments: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_IMPORT_ATTACHMENTS, payload),
    events: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_EVENTS, payload),
    nativeResponse: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_NATIVE_RESPONSE, payload),
    session: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_SESSION, payload),
    checkpoints: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_CHECKPOINTS, payload),
    mcp: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_MCP, payload),
    plan: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_PLAN, payload),
    terminal: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_TERMINAL, payload),
    agents: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_AGENTS, payload),
    memory: <T = unknown>(payload?: unknown) => call<T>(IPC_CHANNELS.AI_MEMORY, payload)
  }
}

/**
 * 暴露到渲染进程。
 *
 * 正常路径只会走 `contextBridge`；`process.contextIsolated === false` 说明有人改坏了
 * 窗口安全配置（window.ts 里是 `contextIsolation: true` 写死的），此时仍然把 API 挂上，
 * 避免"界面全白"掩盖真正的问题——真正的门禁是 A16 用例与 `check-process-boundaries.mjs`。
 */
if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('fastlda', api)
} else {
  ;(globalThis as unknown as { fastlda: FastLdaApi }).fastlda = api
}
