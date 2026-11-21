import { describe, expect, it } from 'vitest'
import { validateDesignDocument } from '@fastlda/contracts'
import { createCoreBackend } from '../../apps/desktop/src/renderer/src/bridge/core'
import { isolateSingleComponentFrames } from '../../packages/ui/src/interaction/isolation'
import { createEditorStore } from '../../packages/ui/src/session/store'

describe('桌面项目可保存并重新打开', () => {
  it('新建文档与固定翼模板的所有编号都通过正式文档校验', () => {
    const backend = createCoreBackend()
    const empty = validateDesignDocument(backend.rawDocument())
    expect(empty.ok).toBe(true)
    const result = backend.commandBus.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }], { source: 'user' })
    expect(result.ok).toBe(true)
    const validated = validateDesignDocument(backend.rawDocument())
    expect(validated.ok, JSON.stringify(validated.ok ? {} : validated.errors)).toBe(true)
  })

  it('固定翼机身隔离移动的补偿命令在真实内核中提交', () => {
    const backend = createCoreBackend()
    backend.commandBus.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }], { source: 'user' })
    const document = backend.document.getDocument()
    const body = Object.values(document.components).find(component => component.type === 'body')!
    const frame = { ...body.frame, position: [body.frame.position[0], body.frame.position[1], body.frame.position[2] + 100] as [number, number, number] }
    const patches = isolateSingleComponentFrames(document, [{ componentId: body.id, frame }], 'component')
    expect(patches).toHaveLength(4)
    const drag = backend.commandBus.beginDrag('隔离移动')
    const updated = drag.update(patches.map(patch => ({ type: 'component.set_frame', payload: { componentId: patch.componentId, frame: patch.frame } })))
    expect(updated.ok, JSON.stringify(updated.error)).toBe(true)
    expect(updated.candidate.components[body.id]?.frame.position[2]).toBe(frame.position[2])
    const result = drag.commitOnce()
    expect(result.ok, JSON.stringify(result.error)).toBe(true)
    expect(result.revision).toBe(2)
    expect(backend.document.getDocument().components[body.id]?.frame.position[2]).toBe(frame.position[2])
  })

  it('打开替换文档后，界面订阅新总线并显示后续编辑版本', () => {
    const backend = createCoreBackend()
    backend.commandBus.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }], { source: 'user' })
    const store = createEditorStore({ ports: { bus: backend.commandBus, document: backend.document } })
    const loaded = structuredClone(backend.document.getDocument())
    backend.loadDocument(loaded)
    store.reloadFromPort()
    const body = Object.values(loaded.components).find(component => component.type === 'body')!
    const result = store.run([{ type: 'component.set_frame', payload: { componentId: body.id, frame: { ...body.frame, position: [0, 0, 90] } } }], '移动机身')
    expect(result?.ok).toBe(true)
    expect(store.getSnapshot().revision).toBe(2)
    expect(store.getSnapshot().document.components[body.id]?.frame.position).toEqual([0, 0, 90])
    store.dispose()
  })
})
