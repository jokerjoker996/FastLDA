/**
 * 两层信封收窄（L1）：`unwrapIoEnvelope` 必须**保留原始错误码**。
 *
 * 为什么单独一个文件守这条：压平层数最容易做错的不是"形状"，而是**区分度**——
 * 把通道级失败换成 `E_IO_FAILED` 之类的泛化码，编译期、类型检查、甚至大多数单测都不会报，
 * 只会表现为"界面提示文案不准"（`E_PAYLOAD_TOO_LARGE` 该提示"改用分部件导出"、
 * `E_CHANNEL_NOT_IMPLEMENTED` 该提示"该能力尚未接入"、`E_HANDLER_FAILED` 该提示"程序错误"）。
 * 这类退化的暴露面极小，只能靠断言钉住（工程交付 2026 提出）。
 */

import { describe, expect, it } from 'vitest'
import { isIoFailure, isIoSuccess, unwrapIoEnvelope, type IpcEnvelopeLike, type IoResult } from '../src/index'

describe('unwrapIoEnvelope：通道层 → 领域层', () => {
  it('保留通道级错误码，绝不泛化（含 details）', () => {
    const channelCodes = [
      'E_PAYLOAD_TOO_LARGE', // 界面要提示"改用分部件导出"（06 §5.4 / A24）
      'E_CHANNEL_NOT_IMPLEMENTED', // 界面要显示"该能力尚未接入（归属：交换校验）"
      'E_HANDLER_FAILED', // 界面要提示"程序错误，不是你的操作问题"
      'E_CHANNEL_UNKNOWN' // 白名单外通道
    ]
    for (const code of channelCodes) {
      const envelope: IpcEnvelopeLike<IoResult<{ files: string[] }>> = {
        ok: false,
        error: { code, message: `msg:${code}`, details: { echoed: code } }
      }
      const result = unwrapIoEnvelope(envelope)
      expect(result.ok, `${code} 必须仍是失败`).toBe(false)
      if (result.ok) return
      expect(result.error.code, `${code} 不得被替换成泛化码`).toBe(code)
      expect(result.error.message).toBe(`msg:${code}`)
      expect(result.error.details).toEqual({ echoed: code })
    }
  })

  it('成功信封：直接返回领域结果，不复制、不改写', () => {
    const domain: IoResult<{ files: string[] }> = { ok: true, value: { files: ['a.glb'] } }
    const result = unwrapIoEnvelope({ ok: true, value: domain })
    expect(result).toBe(domain) // 同一引用：不做无谓拷贝
    expect(isIoSuccess(result)).toBe(true)
  })

  it('业务失败（信封 ok、领域 not ok）：业务码原样透出', () => {
    const domain: IoResult<never> = {
      ok: false,
      error: { code: 'E_DISK_FULL', message: '磁盘空间不足', details: { path: 'X:\\out.glb' } }
    }
    const result = unwrapIoEnvelope({ ok: true, value: domain })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('E_DISK_FULL')
    expect(isIoFailure(result)).toBe(true)
  })

  it('两层都判 false 时，通道层优先（这正是"两处都可能失败"的语义）', () => {
    const result = unwrapIoEnvelope({
      ok: false,
      error: { code: 'E_HANDLER_FAILED', message: 'handler threw' }
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('E_HANDLER_FAILED')
  })
})
