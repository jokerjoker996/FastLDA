/** 后台配方重建：不调用 AI 审批，所有写入仍经候选校验与命令事务。 */
import type { ComponentId, CopilotMode, DocumentLike, EditorPorts, FairingGeometryPort, FairingRebuildResult } from '../ports'
import { createParametricWorkflowBus } from './parametric-workflow-bus'
import { previewFairingEvaluationWorkflow } from './fairing-workflow'

interface SchedulerHost {
  document(): DocumentLike
  mode(): CopilotMode
  publish(states: Record<ComponentId, FairingRebuildResult>): void
}

export class FairingRebuildScheduler {
  private states: Record<ComponentId, FairingRebuildResult> = {}
  private readonly rebuilding = new Set<ComponentId>()
  private readonly failedHashes = new Map<ComponentId, string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private generation = 0

  constructor(private readonly ports: EditorPorts, private readonly host: SchedulerHost) {}

  private publish(): void {
    if (!this.disposed) this.host.publish({ ...this.states })
  }

  private supported(geometry: FairingGeometryPort | undefined): geometry is FairingGeometryPort & Required<Pick<FairingGeometryPort, 'inspectRebuild' | 'rebuild'>> {
    return Boolean(geometry?.inspectRebuild && geometry.rebuild && this.ports.bus.applyPreview)
  }

  onDocumentChanged(): void {
    if (this.disposed) return
    const document = this.host.document()
    const geometry = this.ports.fairingGeometry
    if (!this.supported(geometry)) return
    const next: Record<ComponentId, FairingRebuildResult> = {}
    for (const component of Object.values(document.components)) {
      if (component.geometry?.templateId !== geometry.templateId) continue
      const inspected = geometry.inspectRebuild(document, component.id)
      if (inspected.status === 'ready') {
        this.failedHashes.delete(component.id)
        continue
      }
      const failedHash = inspected.sourceHash ? this.failedHashes.get(component.id) : undefined
      next[component.id] = failedHash && failedHash === inspected.sourceHash
        ? { ...this.states[component.id], componentId: component.id, status: 'rebuild_failed', sourceHash: failedHash }
        : inspected
    }
    this.states = next
    this.publish()
    this.schedule()
  }

  /** 项目切换会使旧文档的 revision 失去意义；旧异步结果不得跨项目应用。 */
  reset(): void {
    this.generation += 1
    this.failedHashes.clear()
    this.states = {}
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.onDocumentChanged()
  }

  /** 合并连续修改，并串行应用，避免多个内核重建相互覆盖版本。 */
  schedule(): void {
    if (this.disposed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.pump()
    }, 0)
  }

  private async pump(): Promise<void> {
    if (this.disposed || this.rebuilding.size > 0) return
    if (this.host.mode() !== 'auto' && this.host.mode() !== 'develop') return
    const geometry = this.ports.fairingGeometry
    if (!this.supported(geometry)) return
    for (const [id, state] of Object.entries(this.states)) {
      if (state.status !== 'stale' || !state.sourceHash || this.failedHashes.get(id) === state.sourceHash) continue
      await this.run(id, true)
      return
    }
  }

  /** 手动/AI 的显式重建入口；审批模式的单次确认只在这里发生。 */
  async rebuildNow(id: ComponentId): Promise<boolean> {
    if (this.disposed || this.rebuilding.has(id)) return false
    return this.run(id, false)
  }

  private async run(id: ComponentId, automatic: boolean): Promise<boolean> {
    const geometry = this.ports.fairingGeometry
    if (!this.supported(geometry) || this.disposed) return false
    const before = this.host.document()
    if (!before.components[id]) return false
    if (automatic && this.host.mode() !== 'auto' && this.host.mode() !== 'develop') return false
    const baseRevision = before.revision
    const generation = this.generation
    this.rebuilding.add(id)
    const failedHash = this.states[id]?.sourceHash
    this.states = { ...this.states, [id]: { componentId: id, status: 'rebuilding', message: '正在验证新的融合几何；旧结果仍然保留。', ...(failedHash ? { sourceHash: failedHash } : {}) } }
    this.publish()
    try {
      const evaluated = await geometry.rebuild(before, id)
      const workflow = createParametricWorkflowBus(this.ports, () => this.host.document().revision)
      const evaluatedPreview = previewFairingEvaluationWorkflow(workflow, evaluated, geometry, baseRevision)
      const preview = evaluatedPreview.preview
      const revisionUnchanged = this.host.document().revision === baseRevision
      const permitted = automatic ? this.host.mode() === 'auto' || this.host.mode() === 'develop' : this.host.mode() !== 'plan'
      if (this.disposed || generation !== this.generation || !revisionUnchanged || !permitted) {
        this.ports.bus.rejectPreview?.(preview.id)
        if (!this.disposed && generation === this.generation) {
          this.states = { ...this.states, [id]: { componentId: id, status: 'stale', message: revisionUnchanged ? '等待确认重建。' : '设计在重建期间已变化，将按最新源重新计算。', sourceHash: evaluated.evidence.sourceHash } }
          this.publish()
        }
        return false
      }
      const result = this.ports.bus.applyPreview!(preview.id, baseRevision)
      if (!result.ok) {
        this.ports.bus.rejectPreview?.(preview.id)
        throw new Error(result.error?.message ?? '重建事务未应用；旧结果仍然保留')
      }
      this.failedHashes.delete(id)
      // applyPreview 同步通知文档；状态由该通知按新哈希重算，避免循环。
      this.states = Object.fromEntries(Object.entries(this.states).filter(([key]) => key !== id))
      this.publish()
      return true
    } catch (error) {
      if (this.disposed || generation !== this.generation) return false
      const latest = this.host.document()
      if (latest.revision !== baseRevision) {
        // 旧候选冲突不是最终失败：保留最新源的状态并重新排队，禁止无限尝试同一候选。
        const inspected = geometry.inspectRebuild(latest, id)
        this.failedHashes.delete(id)
        if (inspected.status === 'ready') {
          this.states = Object.fromEntries(Object.entries(this.states).filter(([key]) => key !== id))
        } else {
          this.states = { ...this.states, [id]: { ...inspected, message: inspected.status === 'stale' ? '源在重建期间再次变化，将按最新参数重算。' : inspected.message } }
        }
        this.publish()
        return false
      }
      const message = error instanceof Error ? error.message : String(error)
      const hash = failedHash ?? geometry.inspectRebuild(latest, id).sourceHash
      if (hash) this.failedHashes.set(id, hash)
      this.states = { ...this.states, [id]: { componentId: id, status: 'rebuild_failed', message: `重建失败，旧结果未删除：${message}`, ...(hash ? { sourceHash: hash } : {}) } }
      this.publish()
      return false
    } finally {
      this.rebuilding.delete(id)
      if (!this.disposed) this.schedule()
    }
  }

  dispose(): void {
    this.disposed = true
    this.generation += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.rebuilding.clear()
  }
}
