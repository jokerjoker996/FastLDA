/**
 * 历史栈（01 §5.5.1 / §6.9 / AC-25 / AC-33）。
 *
 * 设计口径（与报告一致）：
 * - 历史**只在会话内**，不写进项目文件（决策 D10）；
 * - 每项只存**正/逆补丁**，不存整份文档快照（内存随改动量而非文档规模增长）；
 * - 撤销/重做只还原**内容**；`revision` 由 `CommandBus` 单调递增（保证版本守卫不被绕过）；
 * - `HistoryEntry.selectionBefore/After` 仅内存，用于撤销后恢复选择（D11）。
 *
 * 合并语义（§5.5.1，逐条落地）：
 * 1. 只改栈顶项：`forwardPatches` 取新事务的、`inversePatches` **保留栈顶原有的**
 *    （撤销要从"最早的改前值"回到起点）、`selectionBefore` 保留、`selectionAfter` 取新的、
 *    `revisionAfter` 取新的、`label` 保留；
 * 2. `revision` 不回收；
 * 3. 窗口判定只用内核时钟；
 * 4. `source` 不同 / `revision` 不连续 / `affectedIds` 不相交 → **禁止合并**。
 */
import type { HistoryEntry } from '@fastlda/contracts';
import { HISTORY_LIMIT_DEFAULT, MERGE_WINDOW_MS_DEFAULT } from '@fastlda/contracts';

export interface HistoryPushOptions {
  /** 合并窗口（毫秒）；仅当新旧两项 `mergeKey` 相同且调用方显式给出（或内核默认）时使用。 */
  mergeWindowMs?: number;
  /** 是否允许合并（拖动等显式边界场景传 `false`）。 */
  allowMerge?: boolean;
}

/** 补丁栈式历史。 */
export class HistoryStack {
  private entries: HistoryEntry[] = [];
  /** 下一个可重做项的下标；等于 `entries.length` 表示没有可重做项。 */
  private cursor = 0;
  private readonly limit: number;

  constructor(limit: number = HISTORY_LIMIT_DEFAULT) {
    this.limit = Math.max(1, Math.floor(limit));
  }

  /** 当前深度上限。 */
  get maxSize(): number {
    return this.limit;
  }

  /** 可撤销项数量。 */
  size(): number {
    return this.cursor;
  }

  /** 全部项（含可重做部分），按时间顺序。 */
  all(): readonly HistoryEntry[] {
    return this.entries;
  }

  /** 可撤销项（时间顺序）。 */
  undoable(): readonly HistoryEntry[] {
    return this.entries.slice(0, this.cursor);
  }

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor < this.entries.length;
  }

  /** 栈顶（最近一次已提交事务）；没有则为 `null`。 */
  top(): HistoryEntry | null {
    if (this.cursor === 0) return null;
    return this.entries[this.cursor - 1] ?? null;
  }

  /**
   * 压入一个新事务。
   *
   * - 先截断"未来"（redo 栈）：任何新提交都会清空可重做项（AC 与 Excalidraw 的经验一致：
   *   只有**内容**变化才清空，纯会话状态变化根本不会走到这里）；
   * - 再尝试与栈顶合并（`mergeKey` + 时间窗 + 来源 + 版本连续 + 影响面相交）；
   * - 最后按 `limit` 裁剪（从最旧的一端丢弃）。
   */
  push(entry: HistoryEntry, options: HistoryPushOptions = {}): { merged: boolean } {
    this.entries = this.entries.slice(0, this.cursor);
    const top = this.entries[this.entries.length - 1];
    const allowMerge = options.allowMerge !== false;
    if (allowMerge && top !== undefined && this.canMergeWith(top, entry, options.mergeWindowMs)) {
      top.forwardPatches = entry.forwardPatches;
      // 逆补丁**保留栈顶原有**的：撤销必须回到"最早的改前值"（§5.5.1 第 1 条）
      top.revisionAfter = entry.revisionAfter;
      top.selectionAfter = entry.selectionAfter;
      top.atMs = entry.atMs;
      top.affectedIds = [...new Set([...top.affectedIds, ...entry.affectedIds])];
      this.cursor = this.entries.length;
      return { merged: true };
    }
    this.entries.push(entry);
    if (this.entries.length > this.limit) {
      const overflow = this.entries.length - this.limit;
      this.entries = this.entries.slice(overflow);
    }
    this.cursor = this.entries.length;
    return { merged: false };
  }

  private canMergeWith(top: HistoryEntry, entry: HistoryEntry, windowMs?: number): boolean {
    if (top.mergeKey === undefined || entry.mergeKey === undefined) return false;
    if (top.mergeKey !== entry.mergeKey) return false;
    if (top.source !== entry.source) return false;
    if (entry.revisionBefore !== top.revisionAfter) return false;
    const window = windowMs ?? MERGE_WINDOW_MS_DEFAULT;
    if (entry.atMs - top.atMs > window) return false;
    if (top.affectedIds.length === 0 || entry.affectedIds.length === 0) return false;
    const topSet = new Set(top.affectedIds);
    return entry.affectedIds.some((id) => topSet.has(id));
  }

  /** 取出并移动游标（撤销）。没有可撤销项返回 `null`。 */
  undo(): HistoryEntry | null {
    if (this.cursor === 0) return null;
    this.cursor -= 1;
    return this.entries[this.cursor] ?? null;
  }

  /** 取出并移动游标（重做）。没有可重做项返回 `null`。 */
  redo(): HistoryEntry | null {
    if (this.cursor >= this.entries.length) return null;
    const entry = this.entries[this.cursor] ?? null;
    this.cursor += 1;
    return entry;
  }

  /** 清空（新建/打开项目时）。 */
  clear(): void {
    this.entries = [];
    this.cursor = 0;
  }

  /** 供崩溃恢复/审计导出：最近 N 条历史项的标签序列（不含补丁）。 */
  labels(limit = 20): string[] {
    return this.entries
      .slice(Math.max(0, this.cursor - limit), this.cursor)
      .map((entry) => entry.label);
  }
}
