import { describe, expect, it } from 'vitest'
import { handleExportStep } from '../../apps/desktop/src/main/io/step-export'

const deps = {
  paths: {},
  appVersion: 'test',
  logger: { info() {}, warn() {}, error() {}, debug() {} },
} as never

describe('STEP 实验导出边界', () => {
  it('拒绝空内容', async () => {
    const result = await handleExportStep({ bytes: new Uint8Array(), snapshot: { revision: 1 } }, deps)
    expect(result.ok).toBe(false)
  })

  it('拒绝缺少快照版本的请求', async () => {
    const bytes = new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;')
    const result = await handleExportStep({ bytes }, deps)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('E_SNAPSHOT_STALE')
  })

  it('拒绝头尾不完整的伪 STEP 内容', async () => {
    const bytes = new TextEncoder().encode('not a step file')
    const result = await handleExportStep({ bytes, snapshot: { revision: 1 } }, deps)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('E_VALIDATE_FAILED')
  })
})
