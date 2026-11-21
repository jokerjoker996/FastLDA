/**
 * IPC 路由：白名单 + 统一信封 + 载荷上限 + 未实现通道的可读降级。
 *
 * 设计要点（每条都对应 06 报告的一个门禁）：
 * - **信封统一**：`{ ok: true, value }` / `{ ok: false, error }`。渲染进程永远不需要 try/catch
 *   区分"通道不存在"和"业务失败"。
 * - **白名单**：只能注册 `channels.ts` 里列出的通道，拼错通道名在启动期就报错，
 *   而不是等到用户点了按钮才发现（06 §5.1 IPC 白名单枚举）。
 * - **未注册即降级**：AI / IO 模块由其他角色并行开发，缺模块时应用必须能启动，
 *   用户点 AI 按钮应看到"该能力尚未接入（归属：AI接入）"而不是白屏（A15 的同类要求）。
 * - **载荷上限**：单次 IPC 的字节数超过 256 MB / 单文件超过 64 MB 直接拒绝并给出
 *   可执行提示，避免"静默截断产出坏文件"（06 §5.4 / A24）。
 * - 路由本身不 import electron，`ipcMain` 以接口注入 → 可在纯 node 下单测。
 */

import { IPC_CHANNEL_LIST, IPC_LIMITS, type IpcChannel } from './channels'

export interface IpcErrorPayload {
  /** 稳定错误码（界面按码做分支，不按文案做分支） */
  code: string
  message: string
  details?: unknown
}

export type IpcEnvelope<T> = { ok: true; value: T } | { ok: false; error: IpcErrorPayload }

export const IPC_ERROR_CODES = {
  CHANNEL_NOT_IMPLEMENTED: 'E_CHANNEL_NOT_IMPLEMENTED',
  CHANNEL_UNKNOWN: 'E_CHANNEL_UNKNOWN',
  HANDLER_FAILED: 'E_HANDLER_FAILED',
  PAYLOAD_TOO_LARGE: 'E_PAYLOAD_TOO_LARGE'
} as const

/** 只依赖 electron `ipcMain` 的这两个方法，便于注入假实现 */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void
  removeHandler?(channel: string): void
}

export type IpcHandler = (payload: unknown) => unknown | Promise<unknown>

export interface IpcRouter {
  /** 注册通道处理器；同一通道重复注册直接抛错（并行开发时最怕两处抢同一通道） */
  register(channel: IpcChannel, handler: IpcHandler): void
  isRegistered(channel: IpcChannel): boolean
  listRegistered(): IpcChannel[]
  /** 把路由挂到真实 ipcMain 上（未注册通道也会挂一个可读降级处理器） */
  install(ipcMain: IpcMainLike, ownerOf?: Record<string, string>): void
  /** 纯函数式调用入口：测试与主进程内部复用同一条路径 */
  invoke(channel: IpcChannel, payload: unknown): Promise<IpcEnvelope<unknown>>
}

/** 粗略估算载荷字节数：二进制按 byteLength，其余按 JSON 长度 */
export function measurePayloadBytes(payload: unknown): number {
  const seen = new Set<unknown>()
  const walk = (value: unknown): number => {
    if (value === null || value === undefined) return 4
    if (typeof value === 'number' || typeof value === 'boolean') return 8
    if (typeof value === 'string') return Buffer.byteLength(value, 'utf8')
    if (value instanceof Uint8Array) return value.byteLength
    if (ArrayBuffer.isView(value)) return value.byteLength
    if (typeof value === 'object') {
      if (seen.has(value)) return 4
      seen.add(value)
      let total = 2
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        total += Buffer.byteLength(key, 'utf8') + walk(item)
      }
      return total
    }
    return 8
  }
  return walk(payload)
}

export function createIpcRouter(channels: readonly IpcChannel[] = IPC_CHANNEL_LIST): IpcRouter {
  const allowed = new Set<string>(channels)
  const handlers = new Map<IpcChannel, IpcHandler>()

  const invoke = async (channel: IpcChannel, payload: unknown): Promise<IpcEnvelope<unknown>> => {
    if (!allowed.has(channel)) {
      return {
        ok: false,
        error: { code: IPC_ERROR_CODES.CHANNEL_UNKNOWN, message: `未在白名单中的通道：${String(channel)}` }
      }
    }
    if (measurePayloadBytes(payload) > IPC_LIMITS.MAX_INVOCATION_BYTES) {
      return {
        ok: false,
        error: {
          code: IPC_ERROR_CODES.PAYLOAD_TOO_LARGE,
          message: `单次 IPC 载荷超过 ${Math.round(IPC_LIMITS.MAX_INVOCATION_BYTES / (1024 * 1024))} MB，请改用分部件导出`,
          details: { limitBytes: IPC_LIMITS.MAX_INVOCATION_BYTES }
        }
      }
    }
    const handler = handlers.get(channel)
    if (!handler) return { ok: false, error: notImplemented(channel) }
    try {
      return { ok: true, value: await handler(payload) }
    } catch (err) {
      const structured = typeof err === 'object' && err !== null ? err as { code?: unknown; message?: unknown } : null
      return {
        ok: false,
        error: {
          code: typeof structured?.code === 'string' ? structured.code : IPC_ERROR_CODES.HANDLER_FAILED,
          message: typeof structured?.message === 'string'
            ? structured.message
            : err instanceof Error ? err.message : String(err),
          details: err instanceof Error && err.stack ? { stack: err.stack } : undefined
        }
      }
    }
  }

  return {
    register(channel, handler) {
      if (!allowed.has(channel)) {
        throw new Error(`E_CHANNEL_UNKNOWN: ${String(channel)} 不在 IPC 白名单内（apps/desktop/src/main/public/channels.ts）`)
      }
      if (handlers.has(channel)) throw new Error(`E_CHANNEL_DUPLICATE: ${String(channel)} 已被注册`)
      handlers.set(channel, handler)
    },

    isRegistered: (channel) => handlers.has(channel),

    listRegistered: () => [...handlers.keys()],

    install(ipcMain, ownerOf = {}) {
      for (const channel of channels) {
        ipcMain.removeHandler?.(channel)
        ipcMain.handle(channel, async (_event, payload: unknown) => {
          const result = await invoke(channel, payload)
          if (!result.ok && result.error.code === IPC_ERROR_CODES.CHANNEL_NOT_IMPLEMENTED) {
            const owner = ownerOf[channel]
            return {
              ok: false,
              error: {
                ...result.error,
                message: owner ? `该能力尚未接入（归属领域：${owner}）` : result.error.message
              }
            }
          }
          return result
        })
      }
    },

    invoke
  }
}

function notImplemented(channel: IpcChannel): IpcErrorPayload {
  return {
    code: IPC_ERROR_CODES.CHANNEL_NOT_IMPLEMENTED,
    message: `通道尚未实现：${channel}`
  }
}
