/**
 * 测试用的假命令层（**不是产品代码**）。
 *
 * 目的：把界面的契约验证从"别人是否已实现内核"里解耦出来。
 * 语义严格照 01 §5.5：一次 commit = +1 revision = 1 个历史项；
 * `beginDrag → update… → commitOnce` 期间正式文档不变，`update` 返回候选文档。
 */

import type {
  CommitOptionsLike,
  CommandBusPort,
  CommandResultLike,
  ComponentLike,
  DocumentLike,
  DragHandlePort,
  DragUpdateResult,
  HistoryEntryLike,
  PreviewSessionLike,
  UiCommand,
} from '../../src/ports'

export interface FakeBusOptions {
  document: DocumentLike
}

/** 历史记录：为了让"撤销真的回滚几何"可测，假实现保存事务前后的文档快照。 */
interface HistoryRecord {
  entry: HistoryEntryLike
  before: DocumentLike
  after: DocumentLike
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export class FakeCommandBus implements CommandBusPort {
  private doc: DocumentLike
  private readonly undoStack: HistoryRecord[] = []
  private readonly redoStack: HistoryRecord[] = []
  private readonly listeners = new Set<(doc: DocumentLike) => void>()
  private seq = 0
  /** AI 预览会话（与拖动 shadow 是两条通道）。 */
  private readonly previews = new Map<string, { commands: UiCommand[]; baseRevision: number }>()
  /** 记录每次 commit 的选项，便于断言 mergeKey / baseRevision。 */
  readonly commits: { commands: UiCommand[]; opts: CommitOptionsLike }[] = []
  /** 由用例控制：命中这些命令名时返回错误。 */
  failOn: { commandType: string; code: string; refs?: { componentId?: string; param?: string } } | null = null

  constructor(opts: FakeBusOptions) {
    this.doc = opts.document
  }

  getDocument(): DocumentLike {
    return this.doc
  }

  subscribe(listener: (doc: DocumentLike) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.doc)
  }

  applyDraft(doc: DocumentLike, commands: readonly UiCommand[]): CommandResultLike | null {
    for (const command of commands) {
      if (this.failOn && this.failOn.commandType === command.type) {
        return {
          ok: false,
          revision: doc.revision,
          affectedIds: [],
          warnings: [],
          error: { code: this.failOn.code, message: '模拟失败', refs: this.failOn.refs },
        }
      }
      const payload = command.payload as Record<string, unknown>
      if (command.type === 'component.set_frame') {
        const id = String(payload['componentId'])
        const target = doc.components[id]
        if (!target) return { ok: false, revision: doc.revision, affectedIds: [], warnings: [], error: { code: 'E_UNKNOWN_COMPONENT', message: 'no such component' } }
        target.frame = clone(payload['frame']) as ComponentLike['frame']
      } else if (command.type === 'component.set_param') {
        const id = String(payload['componentId'])
        const target = doc.components[id]
        if (!target) return { ok: false, revision: doc.revision, affectedIds: [], warnings: [], error: { code: 'E_UNKNOWN_COMPONENT', message: 'no such component' } }
        target.params[String(payload['param'])] = payload['value'] as number
      } else if (command.type === 'component.rename') {
        const id = String(payload['componentId'])
        const target = doc.components[id]
        if (!target) return { ok: false, revision: doc.revision, affectedIds: [], warnings: [], error: { code: 'E_UNKNOWN_COMPONENT', message: 'no such component' } }
        target.name = String(payload['name'])
      } else if (command.type === 'component.delete') {
        const ids = (payload['componentIds'] as string[]) ?? []
        for (const id of ids) delete doc.components[id]
      } else if (command.type === 'doc.init_from_template') {
        const root = makeTemplate(String(payload['templateId']))
        doc.components = root.components
        doc.meta.name = root.name
      }
    }
    return null
  }

  commit(commands: readonly UiCommand[], opts: CommitOptionsLike): CommandResultLike {
    this.commits.push({ commands: [...commands], opts })
    const draft = clone(this.doc)
    const before = clone(this.doc)
    const failure = this.applyDraft(draft, commands)
    if (failure) {
      this.seq += 1
      return { ...failure, revision: this.doc.revision, transactionId: `tx_${this.seq}` }
    }
    draft.revision = this.doc.revision + 1
    const affectedIds = new Set<string>()
    for (const command of commands) {
      const payload = command.payload as Record<string, unknown>
      if (payload['componentId']) affectedIds.add(String(payload['componentId']))
      for (const id of (payload['componentIds'] as string[]) ?? []) affectedIds.add(id)
    }
    this.doc = draft
    this.seq += 1
    this.undoStack.push({
      entry: {
        transactionId: `tx_${this.seq}`,
        label: opts.label ?? '提交',
        source: opts.source,
        revisionBefore: before.revision,
        revisionAfter: draft.revision,
        affectedIds: [...affectedIds],
        selectionBefore: [],
        selectionAfter: [],
      },
      before,
      after: clone(draft),
    })
    this.redoStack.length = 0
    this.emit()
    return { ok: true, revision: draft.revision, transactionId: `tx_${this.seq}`, affectedIds: [...affectedIds], warnings: [] }
  }

  beginDrag(label: string): DragHandlePort {
    const base = clone(this.doc)
    let candidate: DocumentLike = clone(this.doc)
    let pending: UiCommand[] = []
    const bus = this
    return {
      update(commands: UiCommand[]): DragUpdateResult {
        const draft = clone(base)
        pending = [...commands]
        const failure = bus.applyDraft(draft, commands)
        if (failure) return { ok: false, candidate: clone(base), revision: base.revision, error: failure.error, warnings: [] }
        candidate = draft
        return { ok: true, candidate: clone(candidate), revision: candidate.revision, affectedIds: [], warnings: [] }
      },
      commitOnce(): CommandResultLike {
        if (pending.length === 0) return { ok: true, revision: bus.doc.revision, affectedIds: [], warnings: [] }
        return bus.commit(pending, { source: 'user', label })
      },
      cancel(): void {
        pending = []
        candidate = clone(base)
      },
    }
  }

  undo(): HistoryEntryLike | null {
    const record = this.undoStack.pop()
    if (!record) return null
    this.redoStack.push(record)
    // 与真实内核等价的可观测结果：几何回到事务前，revision 回到 revisionBefore。
    this.doc = clone(record.before)
    this.emit()
    return record.entry
  }

  redo(): HistoryEntryLike | null {
    const record = this.redoStack.pop()
    if (!record) return null
    this.undoStack.push(record)
    this.doc = clone(record.after)
    this.emit()
    return record.entry
  }

  canUndo(): boolean {
    return this.undoStack.length > 0
  }

  canRedo(): boolean {
    return this.redoStack.length > 0
  }

  historyDepth(): { undo: number; redo: number } {
    return { undo: this.undoStack.length, redo: this.redoStack.length }
  }

  preview(commands: UiCommand[], opts: CommitOptionsLike): PreviewSessionLike | CommandResultLike {
    const draft = clone(this.doc)
    const failure = this.applyDraft(draft, commands)
    if (failure) return failure
    this.seq += 1
    const id = `pv_${this.seq}`
    this.previews.set(id, { commands: [...commands], baseRevision: opts.baseRevision ?? this.doc.revision })
    return {
      id,
      baseRevision: opts.baseRevision ?? this.doc.revision,
      affectedIds: [],
      warnings: [],
      diff: [],
    }
  }

  applyPreview(previewId: string, expectedRevision: number): CommandResultLike {
    const session = this.previews.get(previewId)
    if (!session) {
      return { ok: false, revision: this.doc.revision, affectedIds: [], warnings: [], error: { code: 'E_PREVIEW_NOT_FOUND', message: 'no such preview' } }
    }
    if (expectedRevision !== this.doc.revision) {
      return {
        ok: false,
        revision: this.doc.revision,
        affectedIds: [],
        warnings: [],
        error: {
          code: 'E_REVISION_CONFLICT',
          message: '设计已更新',
          conflict: { expectedRevision, currentRevision: this.doc.revision, previewId },
        },
      }
    }
    this.previews.delete(previewId)
    return this.commit(session.commands, { source: 'ai', label: '应用 AI 预览' })
  }

  rejectPreview(previewId: string): void {
    this.previews.delete(previewId)
  }

  previewCount(): number {
    return this.previews.size
  }
}

export interface FixtureResult {
  bus: FakeCommandBus
  document: DocumentLike
}

/** 四旋翼骨架：整机根部 + 两根机臂 + 两个旋翼（含一个挂错父级的孤立件，用于环/断链测试）。 */
export function makeDocument(): DocumentLike {
  return {
    schema: 'fastlda.design/v1',
    revision: 3,
    documentId: 'doc_test',
    meta: { name: '测试项目', createdAtMs: 0 },
    rootOrder: ['asm_1'],
    components: {
      asm_1: {
        id: 'asm_1',
        type: 'asm',
        name: '整机',
        parentId: null,
        order: 0,
        frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        params: { length: 400 },
      },
      arm_1: {
        id: 'arm_1',
        type: 'arm',
        name: '前左机臂',
        parentId: 'asm_1',
        order: 0,
        frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        params: { root: [0, 0, 0], tip: [300, 0, 0], diameter: 25 },
      },
      arm_2: {
        id: 'arm_2',
        type: 'arm',
        name: '前右机臂',
        parentId: 'asm_1',
        order: 1,
        frame: { position: [0, 0, 0], rotationDeg: [0, 0, 90] },
        params: { root: [0, 0, 0], tip: [300, 0, 0], diameter: 25 },
      },
      rot_1: {
        id: 'rot_1',
        type: 'rot',
        name: '前左旋翼',
        parentId: 'arm_1',
        order: 0,
        frame: { position: [300, 0, 20], rotationDeg: [0, 0, 0] },
        params: { diameter: 254, bladeCount: 2 },
        paramSources: { diameter: { kind: 'manual' } },
      },
      rot_2: {
        id: 'rot_2',
        type: 'rot',
        name: '前右旋翼',
        parentId: 'arm_2',
        order: 0,
        frame: { position: [300, 0, 20], rotationDeg: [0, 0, 0] },
        params: { diameter: 254, bladeCount: 2 },
        paramSources: { diameter: { kind: 'link', linkId: 'lnk_1' } },
      },
    },
    links: {
      lnk_1: {
        id: 'lnk_1',
        from: { scope: 'component', componentId: 'rot_1', param: 'diameter' },
        to: { componentId: 'rot_2', param: 'diameter' },
        enabled: true,
      },
    },
    relations: {
      rel_1: { id: 'rel_1', kind: 'coaxial', memberIds: ['rot_1', 'rot_2'], rule: { spacingMm: 120 }, linkPolicy: 'independent' },
    },
    assets: {},
  }
}

function makeTemplate(templateId: string): { components: Record<string, ComponentLike>; name: string } {
  const components: Record<string, ComponentLike> = {
    asm_1: {
      id: 'asm_1',
      type: 'asm',
      name: '整机',
      parentId: null,
      order: 0,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: { length: 400 },
    },
  }
  const count = templateId.includes('quad') ? 4 : 2
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * 360
    components[`arm_${i}`] = {
      id: `arm_${i}`,
      type: 'arm',
      name: `机臂 ${i + 1}`,
      parentId: 'asm_1',
      order: i,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, angle] },
      params: { root: [0, 0, 0], tip: [300, 0, 0], diameter: 25 },
    }
    components[`rot_${i}`] = {
      id: `rot_${i}`,
      type: 'rot',
      name: `旋翼 ${i + 1}`,
      parentId: `arm_${i}`,
      order: 0,
      frame: { position: [300, 0, 20], rotationDeg: [0, 0, 0] },
      params: { diameter: 254, bladeCount: 2 },
    }
  }
  return { components, name: `模板 ${templateId}` }
}

export function makeBus(): FixtureResult {
  const document = makeDocument()
  return { bus: new FakeCommandBus({ document }), document }
}
