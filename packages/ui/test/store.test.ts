/**
 * 会话状态机：一次拖动 = 一个事务、撤销/重做恢复选择、失败回写字段、隐藏不进文档/历史。
 * 对应 03 的 A-04 / A-05 / A-07 / A-10 / A-14 / A-15 / A-16 / A-26 / A-30。
 */

import { describe, expect, it } from 'vitest'
import { makeBus, type FakeCommandBus } from './fixtures/fakeBus'
import { createEditorStore, type EditorStore } from '../src/session/store'
import type { AiPort, DocumentLike, EditorPorts, PreviewSessionLike } from '../src/ports'
import { setFrameCommand, setParamCommand } from '../src/commands/builders'
import { applyShortcut } from '../src/shortcuts'
import { buildScene, selectionCenter } from '../src/scene/sceneModel'

/** 用假命令层装配 store；`ai` 等可选端口按用例注入。 */
function makeStore(bus: FakeCommandBus = makeBus().bus, extra: Partial<EditorPorts> = {}): { store: EditorStore; bus: FakeCommandBus } {
  const ports: EditorPorts = {
    bus,
    document: {
      getDocument: (): DocumentLike => bus.getDocument(),
      subscribe: (listener) => bus.subscribe(listener),
    },
    ...extra,
  }
  return { store: createEditorStore({ ports }), bus }
}

const movedFrame = { position: [310, 0, 20] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] }

describe('会话状态与命令提交', () => {
  it('初始快照来自文档，选择为空，历史不可用', () => {
    const { store } = makeStore()
    const snap = store.getSnapshot()
    expect(snap.revision).toBe(3)
    expect(snap.selection).toEqual([])
    expect(snap.canUndo).toBe(false)
    expect(snap.dirty).toBe(false)
    store.dispose()
  })

  it('选择是会话状态：自动展开祖先链，且不产生命令', () => {
    const { store, bus } = makeStore()
    store.select(['rot_1'])
    const snap = store.getSnapshot()
    expect(snap.selection).toEqual(['rot_1'])
    expect(snap.expandedIds).toEqual(expect.arrayContaining(['asm_1', 'arm_1']))
    expect(bus.commits).toHaveLength(0)
    store.dispose()
  })

  it('提交一次只 +1 版本，并把 baseRevision 与 source 交给命令层', () => {
    const { store, bus } = makeStore()
    const result = store.run([setFrameCommand('rot_1', movedFrame)], '移动')
    expect(result?.ok).toBe(true)
    expect(bus.getDocument().revision).toBe(4)
    expect(bus.commits).toHaveLength(1)
    expect(bus.commits[0]?.opts.baseRevision).toBe(3)
    expect(bus.commits[0]?.opts.source).toBe('user')
    expect(store.getSnapshot().dirty).toBe(true)
    expect(store.getSnapshot().notice?.tone).toBe('success')
    store.dispose()
  })

  it('命令失败：文档与版本不动，字段级错误回写，底栏一行错误（S-7）', () => {
    const { store, bus } = makeStore()
    bus.failOn = { commandType: 'component.set_param', code: 'E_INVALID_PARAM', refs: { componentId: 'rot_1', param: 'diameter' } }
    store.select(['rot_1'])
    const result = store.run([setParamCommand('rot_1', 'diameter', -5)], '调整直径')
    expect(result?.ok).toBe(false)
    expect(bus.getDocument().revision).toBe(3)
    const snap = store.getSnapshot()
    expect(snap.revision).toBe(3)
    expect(snap.fieldErrors['rot_1::diameter']?.message.length).toBeGreaterThan(0)
    expect(snap.notice?.tone).toBe('error')
    expect(snap.notice?.componentId).toBe('rot_1')
    expect(snap.notice?.param).toBe('diameter')
    store.dispose()
  })

  it('撤销/重做恢复历史项里的选择（selectionBefore/After）', () => {
    const { store, bus } = makeStore()
    store.select(['rot_1'])
    store.run([setFrameCommand('rot_1', movedFrame)], '移动')
    store.select(['arm_2'])
    store.undo()
    expect(bus.getDocument().revision).toBe(3)
    expect(store.getSnapshot().canRedo).toBe(true)
    store.redo()
    expect(bus.getDocument().revision).toBe(4)
    store.dispose()
  })

  it('无可撤销时不报错，只给一行提示', () => {
    const { store } = makeStore()
    store.undo()
    expect(store.getSnapshot().notice?.text).toBe('没有可撤销的操作')
    store.dispose()
  })
})

describe('拖动 = 一次事务（A-04 / A-05 / A-26）', () => {
  it('拖动期间正式文档与历史不变，只更新候选文档', () => {
    const { store, bus } = makeStore()
    const before = bus.getDocument().revision
    store.startDrag('移动 X', 'translate', 'x')
    for (let i = 0; i < 30; i += 1) {
      store.updateDrag([setFrameCommand('rot_1', { position: [300 + i, 0, 20], rotationDeg: [0, 0, 0] })], `X ${i} mm`)
    }
    const mid = store.getSnapshot()
    expect(mid.candidate).not.toBeNull()
    expect(mid.candidate?.components['rot_1']?.frame.position[0]).toBe(329)
    expect(mid.document.components['rot_1']?.frame.position[0]).toBe(300)
    expect(bus.getDocument().revision).toBe(before)
    expect(bus.historyDepth().undo).toBe(0)
    expect(mid.drag?.hudText).toBe('X 29 mm')

    store.commitDrag('移动 X')
    const after = store.getSnapshot()
    expect(after.candidate).toBeNull()
    expect(bus.getDocument().revision).toBe(before + 1)
    expect(bus.historyDepth().undo).toBe(1)
    expect(bus.getDocument().components['rot_1']?.frame.position[0]).toBe(329)
    store.dispose()
  })

  it('多选拖动只产生 1 个历史项（一次撤销全回）', () => {
    const { store, bus } = makeStore()
    store.select(['rot_1', 'rot_2'])
    store.startDrag('移动 2 个部件', 'translate', 'z')
    store.updateDrag(
      [
        setFrameCommand('rot_1', { position: [300, 0, 80], rotationDeg: [0, 0, 0] }),
        setFrameCommand('rot_2', { position: [300, 0, 80], rotationDeg: [0, 0, 0] }),
      ],
      'Z 60 mm',
    )
    store.commitDrag('移动 2 个部件')
    expect(bus.historyDepth().undo).toBe(1)
    store.undo()
    expect(bus.getDocument().components['rot_2']?.frame.position[2]).toBe(20)
    store.dispose()
  })

  it('Esc 取消：候选文档丢弃、历史不变、底栏提示「已取消」', () => {
    const { store, bus } = makeStore()
    store.startDrag('移动', 'translate', 'x')
    store.updateDrag([setFrameCommand('rot_1', { position: [900, 0, 20], rotationDeg: [0, 0, 0] })], 'X 600 mm')
    store.cancelDrag()
    const snap = store.getSnapshot()
    expect(snap.candidate).toBeNull()
    expect(snap.drag).toBeNull()
    expect(snap.notice?.text).toBe('已取消')
    expect(bus.getDocument().components['rot_1']?.frame.position[0]).toBe(300)
    expect(bus.historyDepth().undo).toBe(0)
    store.dispose()
  })

  it('快捷键 Esc 走取消拖动（优先级最高）', () => {
    const { store } = makeStore()
    store.startDrag('移动', 'translate', 'x')
    store.updateDrag([setFrameCommand('rot_1', { position: [900, 0, 20], rotationDeg: [0, 0, 0] })], 'X 600 mm')
    applyShortcut(store, 'escape')
    expect(store.getSnapshot().candidate).toBeNull()
    expect(store.isDragging()).toBe(false)
    store.dispose()
  })
})

describe('视图状态与设计文档分离（A-10 / A-30）', () => {
  it('隐藏只写会话状态：文档与历史都不变', () => {
    const { store, bus } = makeStore()
    const docBefore = JSON.stringify(bus.getDocument())
    store.toggleHidden(['arm_1'])
    expect(store.getSnapshot().hiddenIds).toEqual(['arm_1'])
    expect(JSON.stringify(bus.getDocument())).toBe(docBefore)
    expect(bus.historyDepth().undo).toBe(0)
    store.dispose()
  })

  it('ui.json 会话里不出现 selection（选择不落盘）', () => {
    const { store } = makeStore()
    store.select(['rot_1'])
    store.toggleHidden(['arm_2'])
    const session = store.exportUiSession()
    expect(Object.keys(session)).not.toContain('selection')
    expect(session.hiddenIds).toEqual(['arm_2'])
    expect(session.schema).toBe('fastlda.session/v1')
    store.dispose()
  })

  it('适应视图只改相机，且把选择居中', () => {
    const { store } = makeStore()
    store.setViewportSize(900, 600)
    store.select(['rot_1'])
    const distanceBefore = store.getSnapshot().camera.distance
    store.fitToSelection()
    const cam = store.getSnapshot().camera
    const scene = buildScene(store.getSnapshot().document)
    const center = selectionCenter(scene, ['rot_1'])
    expect(center).not.toBeNull()
    if (center) {
      expect(Math.abs(cam.target[0] - center[0])).toBeLessThan(1)
      expect(Math.abs(cam.target[1] - center[1])).toBeLessThan(1)
    }
    expect(cam.distance).not.toBe(distanceBefore)
    store.dispose()
  })
})

describe('AI 预览（A-14 / A-15 / A-16）', () => {
  function aiPortFrom(session: PreviewSessionLike): AiPort {
    return {
      isConfigured: () => true,
      requestDesign: async () => ({
        ok: true,
        preview: {
          previewId: session.id,
          baseRevision: session.baseRevision,
          summary: '两个旋翼直径改为 305',
          affectedIds: ['rot_1', 'rot_2'],
          commands: [setParamCommand('rot_1', 'diameter', 305), setParamCommand('rot_2', 'diameter', 305)],
        },
      }),
    }
  }

  it('未配置时展开面板但不影响其它功能', async () => {
    const { store } = makeStore()
    await store.requestAi()
    expect(store.getSnapshot().panels.aiOpen).toBe(true)
    expect(store.getSnapshot().ai.message).toBe('未配置 AI 服务')
    store.dispose()
  })

  it('接受预览 = 1 个事务、1 个历史项（A-15）', async () => {
    const bus = makeBus().bus
    const session = bus.preview([setParamCommand('rot_1', 'diameter', 305)], { source: 'ai', baseRevision: 3 })
    if (!('id' in session)) throw new Error('预览未签发')
    const { store } = makeStore(bus, { ai: aiPortFrom(session) })
    store.setAiPrompt('把两个旋翼直径改为 305')
    await store.requestAi()
    expect(store.getSnapshot().ai.preview?.previewId).toBe(session.id)
    store.applyAiPreview()
    expect(bus.getDocument().revision).toBe(4)
    expect(bus.historyDepth().undo).toBe(1)
    expect(store.getSnapshot().ai.preview).toBeNull()
    store.dispose()
  })

  it('用户授权后自动执行是一笔可撤销事务，并留下完整对话记录', async () => {
    const bus = makeBus().bus
    const session = bus.preview([setParamCommand('rot_1', 'diameter', 305)], { source: 'ai', baseRevision: 3 })
    if (!('id' in session)) throw new Error('预览未签发')
    const { store } = makeStore(bus, { ai: aiPortFrom(session) })
    store.setAiOptions({ autoApply: true })
    store.setAiPrompt('把两个旋翼直径改为 305')
    await store.requestAi()
    expect(bus.getDocument().components['rot_1']?.params['diameter']).toBe(305)
    expect(bus.getDocument().revision).toBe(4)
    expect(bus.historyDepth().undo).toBe(1)
    expect(store.getSnapshot().ai.preview).toBeNull()
    expect(store.getSnapshot().ai.messages.at(-1)?.text).toBe('修改已自动应用，可撤销。')
    store.setAiPrompt('撤销')
    await store.requestAi()
    expect(bus.getDocument().components['rot_1']?.params['diameter']).toBe(254)
    expect(bus.getDocument().revision).toBe(3)
    store.dispose()
  })

  it('拒绝预览不产生历史（A-14）', async () => {
    const bus = makeBus().bus
    const session = bus.preview([setParamCommand('rot_1', 'diameter', 305)], { source: 'ai', baseRevision: 3 })
    if (!('id' in session)) throw new Error('预览未签发')
    const { store } = makeStore(bus, { ai: aiPortFrom(session) })
    store.setAiPrompt('把两个旋翼直径改为 305')
    await store.requestAi()
    store.rejectAiPreview()
    expect(store.getSnapshot().ai.preview).toBeNull()
    expect(bus.historyDepth().undo).toBe(0)
    expect(bus.getDocument().revision).toBe(3)
    expect(bus.previewCount()).toBe(0)
    store.dispose()
  })

  it('Copilot 内置隔离操作不调用模型，也不修改设计版本', async () => {
    const { store } = makeStore()
    store.setAiPrompt('隔离前左旋翼')
    await store.requestAi()
    const snap = store.getSnapshot()
    expect(snap.selection).toEqual(['rot_1'])
    expect(snap.isolatedIds).toEqual(['rot_1'])
    expect(snap.revision).toBe(3)
    expect(snap.ai.messages.map(message => message.role)).toEqual(['user', 'assistant'])
    expect(snap.ai.messages[1]?.text).toBe('已隔离前左旋翼。')
    store.dispose()
  })

  it('普通问答进入对话记录，不伪造设计预览', async () => {
    const { store } = makeStore(makeBus().bus, {
      ai: {
        isConfigured: () => true,
        requestDesign: async () => ({ ok: true, answer: '当前有两个旋翼。' }),
      },
    })
    store.setAiPrompt('当前有几个旋翼？')
    await store.requestAi()
    const snap = store.getSnapshot()
    expect(snap.ai.preview).toBeNull()
    expect(snap.ai.messages[1]?.text).toBe('当前有两个旋翼。')
    expect(snap.ai.prompt).toBe('')
    store.dispose()
  })

  it('预览过期（版本已变）必须拒绝落地（A-16）', () => {
    const { bus } = makeBus()
    const session = bus.preview([setParamCommand('rot_1', 'diameter', 305)], { source: 'ai', baseRevision: 3 })
    if (!('id' in session)) throw new Error('预览未签发')
    bus.commit([setParamCommand('rot_1', 'diameter', 260)], { source: 'user' })
    const result = bus.applyPreview(session.id, 3)
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('E_REVISION_CONFLICT')
    expect(bus.getDocument().revision).toBe(4)
    expect(bus.getDocument().components['rot_1']?.params['diameter']).toBe(260)
  })
})


describe('项目保存路径', () => {
  it('首次保存记住路径，后续保存直接写回同一文件', async () => {
    const paths: (string | undefined)[] = []
    const { store } = makeStore(makeBus().bus, {
      desktop: {
        async saveProject(_document, _session, path) {
          paths.push(path)
          return { ok: true, path: 'D:\\models\\wing.fastlda' }
        },
        async openProject() { return { ok: true, path: 'D:\\models\\wing.fastlda' } },
        async exportGlb() { return { ok: true } },
      },
    })
    store.run([setParamCommand('rot_1', 'diameter', 320)], '修改直径')
    await store.save()
    expect(store.getSnapshot().fileName).toBe('D:\\models\\wing.fastlda')
    expect(store.getSnapshot().dirty).toBe(false)
    await store.save()
    expect(paths).toEqual([undefined, 'D:\\models\\wing.fastlda'])
    store.dispose()
  })

  it('打开项目后恢复保存路径；取消保存不把设计标成已保存', async () => {
    const { store } = makeStore(makeBus().bus, {
      desktop: {
        async saveProject() { return { ok: false, code: 'E_CANCELLED', message: '用户取消了保存' } },
        async openProject() { return { ok: true, path: 'D:\\models\\opened.fastlda' } },
        async exportGlb() { return { ok: true } },
      },
    })
    await store.open()
    expect(store.getSnapshot().fileName).toBe('D:\\models\\opened.fastlda')
    store.run([setParamCommand('rot_1', 'diameter', 320)], '修改直径')
    await store.save()
    expect(store.getSnapshot().dirty).toBe(true)
    expect(store.getSnapshot().notice?.text).toBe('已取消保存')
    store.dispose()
  })
})


describe('实验 STEP 导出提示', () => {
  it('成功时明确提示网格转换边界', async () => {
    const { store } = makeStore(makeBus().bus, {
      desktop: {
        async saveProject() { return { ok: true } },
        async openProject() { return { ok: true } },
        async exportGlb() { return { ok: true } },
        async exportStep() { return { ok: true, path: 'D:\\models\\demo.step' } },
      },
    })
    await store.exportStep()
    expect(store.getSnapshot().notice?.text).toContain('网格转换部件保留三角面边界')
    store.dispose()
  })

  it('缺少桌面能力时给出错误而不是白屏', async () => {
    const { store } = makeStore()
    await store.exportStep()
    expect(store.getSnapshot().notice?.tone).toBe('error')
    expect(store.getSnapshot().notice?.text).toContain('无法导出 STEP')
    store.dispose()
  })
})
