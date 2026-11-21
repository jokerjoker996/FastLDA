/**
 * 内核适配层：`@fastlda/core` 的 `CommandBus` → 界面端口（`@fastlda/ui` 的 `CommandBusPort`）。
 *
 * 为什么需要这一层（而不是让界面直接 import 内核）：
 * 1. 界面只依赖**结构类型**（ports），因此在 7 个领域并行开发时，界面不会被别人的
 *    类型改名连带打散；真正的耦合只在这个文件，失败点唯一。
 * 2. 命令信封（`schema` / `source` / `baseRevision`）必须由这一层补齐——界面不造 id、
 *    不造事务号、不自造版本（01 §5.9 第 2 行）。
 * 3. 拖动预览拿候选文档的口径在这里固定：`handle.update()` 之后读 `handle.shadowDocument()`，
 *    界面拿到的永远是**内核产出的候选文档**，而不是视口自造的位姿（决策 D13）。
 */

import { createCommandBus, createEmptyDocument, TEMPLATE_INFOS, type FastLDACommandBus } from '@fastlda/core'
import { createRandomIdFactory, type DesignCommand } from '@fastlda/contracts'
import { materializeSections } from '@fastlda/geometry'
import type {
  CommandBusPort,
  CommandResultLike,
  CommitOptionsLike,
  DocumentLike,
  DocumentPort,
  DragHandlePort,
  DragUpdateResult,
  ErrorLike,
  HistoryEntryLike,
  PreviewSessionLike,
  TemplatePort,
  UiCommand,
  WarningLike,
} from '@fastlda/ui'

const COMMAND_SCHEMA = 'fastlda.command/v1'

export interface CoreBackend {
  bus: FastLDACommandBus
  commandBus: CommandBusPort
  document: DocumentPort
  templates: TemplatePort
  /** 原始内核文档（导出与保存时给主进程用；界面不直接消费它）。 */
  rawDocument(): unknown
  /** 换一份文档（打开项目后重建总线：历史不跨项目，01 决策 D10）。 */
  loadDocument(next: unknown): void
}

function randomUnit(): number {
  const values = new Uint32Array(1)
  globalThis.crypto.getRandomValues(values)
  return values[0]! / 0x100000000
}

/** 界面命令（type + payload）→ 内核命令信封（补齐 schema/source/baseRevision）。 */
function stamp(commands: readonly UiCommand[], opts: CommitOptionsLike, baseRevision: number): DesignCommand[] {
  return commands.map((command) => ({
    schema: COMMAND_SCHEMA,
    type: command.type,
    payload: command.payload,
    source: opts.source,
    baseRevision: opts.baseRevision ?? baseRevision,
  })) as unknown as DesignCommand[]
}

function toResult(result: {
  ok: boolean
  revision: number
  transactionId?: string
  affectedIds?: readonly string[]
  warnings?: readonly unknown[]
  error?: unknown
}): CommandResultLike {
  const mapped: CommandResultLike = {
    ok: result.ok,
    revision: result.revision,
    affectedIds: [...(result.affectedIds ?? [])],
    warnings: [...((result.warnings ?? []) as WarningLike[])],
  }
  if (result.transactionId !== undefined) mapped.transactionId = result.transactionId
  if (result.error !== undefined) mapped.error = result.error as ErrorLike
  return mapped
}

function toCommitOptions(opts: CommitOptionsLike): {
  source: 'user' | 'ai' | 'import' | 'system'
  label?: string
  baseRevision?: number
  mergeKey?: string
} {
  const out: { source: 'user' | 'ai' | 'import' | 'system'; label?: string; baseRevision?: number; mergeKey?: string } = {
    source: opts.source,
  }
  if (opts.label !== undefined) out.label = opts.label
  if (opts.baseRevision !== undefined) out.baseRevision = opts.baseRevision
  if (opts.mergeKey !== undefined) out.mergeKey = opts.mergeKey
  return out
}

export function createCoreBackend(): CoreBackend {
  const idFactory = createRandomIdFactory({ now: () => Date.now(), random: randomUnit })
  const initial = createEmptyDocument({
    documentId: idFactory('doc'),
    name: '未命名项目',
    createdAtMs: Date.now(),
  })
  const busOptions = {
    now: () => Date.now(),
    idFactory,
    historyLimit: 100,
    deriveWingSections: (params: Record<string, unknown>) => materializeSections(params as never),
  }
  let bus = createCommandBus(initial, busOptions)

  const asDocument = (): DocumentLike => bus.document() as unknown as DocumentLike

  const makeDragHandle = (label: string): DragHandlePort => {
    const handle = bus.beginDrag(label)
    return {
      update(commands: UiCommand[]): DragUpdateResult {
        const result = handle.update(stamp(commands, { source: 'user' }, bus.revision()))
        const update: DragUpdateResult = {
          ok: result.ok,
          candidate: handle.shadowDocument() as unknown as DocumentLike,
          revision: result.revision,
          affectedIds: [...(result.affectedIds ?? [])],
          warnings: [...((result.warnings ?? []) as WarningLike[])],
        }
        if (result.error !== undefined) update.error = result.error as unknown as ErrorLike
        return update
      },
      commitOnce(): CommandResultLike {
        return toResult(handle.commitOnce())
      },
      cancel(): void {
        handle.cancel()
      },
    }
  }

  const commandBus: CommandBusPort = {
    commit(commands: UiCommand[], opts: CommitOptionsLike): CommandResultLike {
      return toResult(bus.commit(stamp(commands, opts, bus.revision()), toCommitOptions(opts)))
    },
    beginDrag(label: string): DragHandlePort {
      return makeDragHandle(label)
    },
    undo(): HistoryEntryLike | null {
      const entry = bus.undo()
      if (!entry) return null
      return {
        transactionId: entry.transactionId,
        label: entry.label,
        source: entry.source,
        revisionBefore: entry.revisionBefore,
        revisionAfter: entry.revisionAfter,
        affectedIds: [...entry.affectedIds],
        selectionBefore: [...entry.selectionBefore],
        selectionAfter: [...entry.selectionAfter],
      }
    },
    redo(): HistoryEntryLike | null {
      const entry = bus.redo()
      if (!entry) return null
      return {
        transactionId: entry.transactionId,
        label: entry.label,
        source: entry.source,
        revisionBefore: entry.revisionBefore,
        revisionAfter: entry.revisionAfter,
        affectedIds: [...entry.affectedIds],
        selectionBefore: [...entry.selectionBefore],
        selectionAfter: [...entry.selectionAfter],
      }
    },
    canUndo(): boolean {
      return bus.canUndo()
    },
    canRedo(): boolean {
      return bus.canRedo()
    },
    preview(commands: UiCommand[], opts: CommitOptionsLike): PreviewSessionLike | CommandResultLike {
      const result = bus.preview(stamp(commands, opts, bus.revision()), toCommitOptions(opts))
      if ('id' in result) {
        return {
          id: result.id,
          baseRevision: result.baseRevision,
          affectedIds: [...result.affectedIds],
          warnings: [...((result.warnings ?? []) as WarningLike[])],
          diff: result.diff.map((entry) => ({
            componentId: entry.componentId,
            path: entry.path,
            before: entry.before,
            after: entry.after,
          })),
        }
      }
      return toResult(result)
    },
    applyPreview(previewId: string, expectedRevision: number): CommandResultLike {
      // 语义同 HTTP If-Match：版本不符由内核返回 E_REVISION_CONFLICT（A-16）。
      return toResult(bus.applyPreview(previewId as never, expectedRevision))
    },
    rejectPreview(previewId: string): void {
      bus.rejectPreview(previewId as never)
    },
  }

  const document: DocumentPort = {
    getDocument: asDocument,
    subscribe(listener: (doc: DocumentLike) => void): () => void {
      return bus.subscribe(() => listener(asDocument()))
    },
  }

  const templates: TemplatePort = {
    list: () =>
      TEMPLATE_INFOS.map((info) => ({
        id: info.id,
        label: info.name,
        hint: info.description,
        layoutKind: info.id.startsWith('quad')
          ? ('multirotor' as const)
          : info.id.startsWith('fixed')
            ? ('fixedwing' as const)
            : ('compound' as const),
      })),
    initCommand: (templateId: string) => ({ type: 'doc.init_from_template', payload: { templateId } }),
  }

  return {
    get bus() {
      return bus
    },
    commandBus,
    document,
    templates,
    rawDocument: () => bus.document(),
    loadDocument(next: unknown): void {
      bus = createCommandBus(next as never, busOptions)
    },
  }
}
