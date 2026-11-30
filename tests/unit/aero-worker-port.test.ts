import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import type { AeroRunOptions } from '@fastlda/ui'
import { createAeroPort } from '../../apps/desktop/src/renderer/src/bridge/aero'

class DetailLessFailingWorker {
  static receivedOptions: AeroRunOptions | undefined
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  readonly terminate = vi.fn()

  constructor(_url: URL, _options?: WorkerOptions) {}

  postMessage(payload: { options: AeroRunOptions }): void {
    DetailLessFailingWorker.receivedOptions = payload.options
    queueMicrotask(() => this.onerror?.({
      message: '', filename: '', lineno: 0, colno: 0, error: null,
    } as ErrorEvent))
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  DetailLessFailingWorker.receivedOptions = undefined
})

describe('气动 Worker 故障诊断', () => {
  it('浏览器未提供错误详情时保留求解模式与网格，不再只显示未知错误', async () => {
    vi.stubGlobal('Worker', DetailLessFailingWorker)
    const options: AeroRunOptions = {
      freestream: [-15, 0, 0], angleOfAttackDeg: 2,
      solverMode: 'panel3d-lifting', meshQuality: 'medium',
      spanwisePanels: 12, chordwisePanels: 3,
    }
    const document = createEmptyDocument({ documentId: 'worker-error-test', name: '故障诊断', createdAtMs: 0 })
    const pending = createAeroPort().run(document as unknown as import('@fastlda/ui').DocumentLike, options)
    await expect(pending).rejects.toThrow('全三维升力，VLM 12×3，实体精度中')
    await expect(pending).rejects.toThrow('重启本地实验版')
    await expect(pending).rejects.not.toThrow('未知错误')
    expect(DetailLessFailingWorker.receivedOptions).toEqual(options)
  })
})
