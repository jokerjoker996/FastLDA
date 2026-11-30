/**
 * IPC 路由与通道白名单的 L1 用例（06 §5.1 / §6.2 L1，A16 的服务端一半）。
 *
 * 这些断言对应的都是**并行开发最容易踩的坑**，所以每条都写成硬断言而不是"能跑就行"：
 * - 通道名拼错必须在启动期失败，而不是等用户点按钮；
 * - 两个领域抢同一个通道必须在启动期失败（而不是后者静默覆盖前者）；
 * - 缺模块时 IPC 必须回可读降级错误，而不是 throw 到渲染进程变成白屏。
 */

import { describe, expect, it } from 'vitest'
import {
  createIpcRouter,
  IPC_ERROR_CODES,
  measurePayloadBytes,
  type IpcMainLike
} from '../../apps/desktop/src/main/public/ipc-router'
import { CHANNEL_OWNERS, IPC_CHANNELS, IPC_CHANNEL_LIST, IPC_LIMITS } from '../../apps/desktop/src/main/public/channels'

describe('通道白名单', () => {
  it('通道名唯一且都带 fastlda: 前缀', () => {
    const values = Object.values(IPC_CHANNELS)
    expect(new Set(values).size).toBe(values.length)
    for (const value of values) expect(value.startsWith('fastlda:')).toBe(true)
    expect(IPC_CHANNEL_LIST).toHaveLength(values.length)
  })

  it('每个通道都有归属领域（缺模块时要靠它给用户可读提示）', () => {
    for (const channel of IPC_CHANNEL_LIST) {
      expect(CHANNEL_OWNERS[channel], `通道 ${channel} 缺少归属`).toBeTruthy()
    }
  })

  it('IPC 载荷上限是 128 MB / 256 MB（实验 STEP 仍需受上限约束）', () => {
    expect(IPC_LIMITS.MAX_SINGLE_FILE_BYTES).toBe(128 * 1024 * 1024)
    expect(IPC_LIMITS.MAX_INVOCATION_BYTES).toBe(256 * 1024 * 1024)
    expect(IPC_LIMITS.MAX_SINGLE_FILE_BYTES).toBeLessThan(IPC_LIMITS.MAX_INVOCATION_BYTES)
  })
})

describe('IPC 路由', () => {
  it('白名单外的通道注册直接抛错（拼错通道名不应静默通过）', () => {
    const router = createIpcRouter()
    expect(() => router.register('fastlda:does.not.exist' as never, () => 1)).toThrow(
      /E_CHANNEL_UNKNOWN/
    )
  })

  it('同一通道重复注册抛错（两个领域抢同一通道必须在启动期暴露）', () => {
    const router = createIpcRouter()
    router.register(IPC_CHANNELS.APP_INFO, () => ({ ok: 1 }))
    expect(() => router.register(IPC_CHANNELS.APP_INFO, () => ({ ok: 2 }))).toThrow(
      /E_CHANNEL_DUPLICATE/
    )
  })

  it('未注册的通道返回可读降级错误而不是抛异常', async () => {
    const router = createIpcRouter()
    const result = await router.invoke(IPC_CHANNELS.AI_STATUS, {})
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('unreachable')
    expect(result.error.code).toBe(IPC_ERROR_CODES.CHANNEL_NOT_IMPLEMENTED)
  })

  it('处理器抛出的异常被包成 E_HANDLER_FAILED（渲染进程不需要 try/catch）', async () => {
    const router = createIpcRouter()
    router.register(IPC_CHANNELS.IO_VALIDATE_DESIGN, () => {
      throw new Error('几何校验失败')
    })
    const result = await router.invoke(IPC_CHANNELS.IO_VALIDATE_DESIGN, {})
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('unreachable')
    expect(result.error.code).toBe(IPC_ERROR_CODES.HANDLER_FAILED)
    expect(result.error.message).toContain('几何校验失败')
  })

  it('成功路径返回 {ok:true,value} 信封', async () => {
    const router = createIpcRouter()
    router.register(IPC_CHANNELS.APP_INFO, () => ({ appVersion: '0.1.0' }))
    await expect(router.invoke(IPC_CHANNELS.APP_INFO, undefined)).resolves.toEqual({
      ok: true,
      value: { appVersion: '0.1.0' }
    })
  })

  it('超过 256 MB 的载荷被拒绝，且错误码可分支（不崩溃、不静默截断）', async () => {
    const router = createIpcRouter()
    router.register(IPC_CHANNELS.IO_EXPORT_BINARY, () => 'never called')
    const huge = new Uint8Array(IPC_LIMITS.MAX_INVOCATION_BYTES + 1)
    const result = await router.invoke(IPC_CHANNELS.IO_EXPORT_BINARY, { bytes: huge })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('unreachable')
    expect(result.error.code).toBe(IPC_ERROR_CODES.PAYLOAD_TOO_LARGE)
  })

  it('install 把通道挂到 ipcMain，缺模块时替换成带归属领域的提示', async () => {
    const router = createIpcRouter()
    router.register(IPC_CHANNELS.APP_INFO, () => 'ok')

    const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>()
    const fake: IpcMainLike = {
      handle(channel, listener) {
        handlers.set(channel, listener)
      }
    }
    router.install(fake, CHANNEL_OWNERS)

    // 每个白名单通道都挂了处理器：未实现的也要有可读回应，不能"点了没反应"
    expect(handlers.size).toBe(IPC_CHANNEL_LIST.length)

    const implemented = handlers.get(IPC_CHANNELS.APP_INFO)
    await expect(implemented?.({}, undefined)).resolves.toEqual({ ok: true, value: 'ok' })

    const missing = handlers.get(IPC_CHANNELS.AI_SUGGEST_COMMANDS)
    const response = (await missing?.({}, {})) as { ok: boolean; error?: { message: string } }
    expect(response.ok).toBe(false)
    expect(response.error?.message).toContain('归属领域：AI接入')
  })
})

describe('载荷字节估算', () => {
  it('二进制按 byteLength、字符串按 UTF-8 计算（中文不能按字符数算）', () => {
    expect(measurePayloadBytes(new Uint8Array(1024))).toBeGreaterThanOrEqual(1024)
    expect(measurePayloadBytes('多旋翼')).toBeGreaterThanOrEqual(9)
    expect(measurePayloadBytes({ a: 1, b: 'x' })).toBeLessThan(measurePayloadBytes(new Uint8Array(1024)))
  })

  it('循环引用不会导致死循环（导出载荷可能带共享引用）', () => {
    const payload: Record<string, unknown> = { name: 'rotor' }
    payload.self = payload
    expect(() => measurePayloadBytes(payload)).not.toThrow()
  })
})
