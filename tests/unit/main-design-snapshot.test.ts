import { describe, expect, it, vi } from 'vitest'
import { createEmptyDocument } from '@fastlda/core'
import { createSnapshotLookup } from '../../apps/desktop/src/main/ai/main-module'

vi.mock('electron', () => ({
  app: { getVersion: () => 'test' },
  dialog: {},
  safeStorage: {},
}))

function snapshot() {
  const document = createEmptyDocument({ documentId: 'doc_main_snapshot', name: '主进程快照', createdAtMs: 0 })
  document.revision = 5
  document.globals = { lengthMm: 400 }
  document.components = {
    body_1: {
      id: 'body_1', type: 'body', name: '机身', parentId: null, order: 0,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: { length: 400 }, paramSources: { length: { kind: 'link', linkId: 'lnk_length' } },
    },
  }
  document.rootOrder = ['body_1']
  document.links = {
    lnk_length: {
      id: 'lnk_length', from: { scope: 'global', key: 'lengthMm' },
      to: { componentId: 'body_1', param: 'length' }, enabled: true,
    },
  }
  return document
}

describe('主进程设计快照只读适配器 · AAA', () => {
  it('AAA: getLink 读取真实链接，validateDocument 使用核心权威结论', () => {
    // Arrange
    const document = snapshot()
    const state = { document, selection: ['body_1'] }
    const lookup = createSnapshotLookup(state)
    // Act
    const linked = lookup.getLink('lnk_length')
    const before = lookup.validateDocument?.()
    document.globals = {}
    const after = lookup.validateDocument?.()
    // Assert
    expect(linked?.to).toEqual({ componentId: 'body_1', param: 'length' })
    expect(lookup.getLink('lnk_missing')).toBeNull()
    expect(lookup.getComponent('body_1')?.params.length).toBe(400)
    expect(before).toMatchObject({ ok: true, violations: [] })
    expect(after?.ok).toBe(false)
    expect(after?.violations.some(item => item.code === 'E_DANGLING_LINK')).toBe(true)
    expect(lookup.violations?.().some(item => item.invariant === 'I3')).toBe(true)
  })

  it('AAA: 快照不完整时不伪造校验通过', () => {
    // Arrange
    const lookup = createSnapshotLookup({ document: { revision: 1, components: {} }, selection: [] })
    // Act
    const read = (): unknown => lookup.validateDocument?.()
    // Assert
    expect(read).toThrow('E_SCHEMA')
  })
})
