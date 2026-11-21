/**
 * 版本守卫与预览生命周期（01 §5.6.1 / §6.7 / AC-05…AC-08、AC-31、AC-35）。
 *
 * 三条红线：
 * 1. **预览不进历史、不改正式文档、不触发自动保存**（决策 D13）；
 * 2. `applyPreview(previewId, expectedRevision)` 的 `expectedRevision` 与当前 `revision` 不等
 *    → `E_REVISION_CONFLICT`；预览自身已被新事务作废 → `E_PREVIEW_STALE`；
 *    `previewId` 不存在/已消费 → `E_PREVIEW_NOT_FOUND`；
 * 3. 冲突必须带**结构化信息**（`expectedRevision` / `currentRevision` / `changedComponentIds`），
 *    这样 AI 只需重读变动的那几个部件，而不是整份文档。
 */
import type {
  ComponentId,
  FastLDADocument,
  PreviewId,
  PreviewSession,
  RevisionConflict
} from '@fastlda/contracts';
import { FastLDAError } from '@fastlda/contracts';

/** 预览存储（只在内存，绝不落盘）。 */
export class PreviewRegistry {
  private readonly sessions = new Map<PreviewId, PreviewSession>();
  private readonly stale = new Set<PreviewId>();

  /** 登记一个预览。 */
  add(session: PreviewSession): void {
    this.sessions.set(session.id, session);
    this.stale.delete(session.id);
  }

  /** 取预览（不消费）。 */
  get(id: PreviewId): PreviewSession | undefined {
    return this.sessions.get(id);
  }

  /** 取并消费预览（`applyPreview` 成功后必须消费，保证"预览只能用一次"）。 */
  consume(id: PreviewId): PreviewSession | undefined {
    const session = this.sessions.get(id);
    if (session === undefined) return undefined;
    this.sessions.delete(id);
    this.stale.delete(id);
    return session;
  }

  /** 拒绝预览：从内存移除，无残留（AC-06）。 */
  reject(id: PreviewId): boolean {
    const existed = this.sessions.delete(id);
    this.stale.delete(id);
    return existed;
  }

  /** 预览是否已被作废。 */
  isStale(id: PreviewId): boolean {
    return this.stale.has(id);
  }

  /**
   * 提交了新事务之后调用：把所有基于旧版本的预览标记为过期（**不删除**，
   * 这样 `applyPreview` 能返回 `E_PREVIEW_STALE` 而不是含糊的 `E_PREVIEW_NOT_FOUND`）。
   */
  invalidateOlderThan(currentRevision: number): PreviewId[] {
    const invalidated: PreviewId[] = [];
    for (const [id, session] of this.sessions) {
      if (session.baseRevision < currentRevision) {
        this.stale.add(id);
        invalidated.push(id);
      }
    }
    return invalidated;
  }

  /** 清空（新建/打开项目）。 */
  clear(): void {
    this.sessions.clear();
    this.stale.clear();
  }

  /** 当前登记数量（测试用）。 */
  size(): number {
    return this.sessions.size;
  }

  /** 全部预览 id（测试与 UI 用）。 */
  ids(): PreviewId[] {
    return [...this.sessions.keys()];
  }
}

export interface ConflictContext {
  previewId?: PreviewId;
  changedComponentIds?: ComponentId[];
}

/** 组装一个结构化冲突。 */
export function makeConflict(
  expectedRevision: number,
  currentRevision: number,
  context: ConflictContext = {}
): RevisionConflict {
  const conflict: RevisionConflict = { expectedRevision, currentRevision };
  if (context.previewId !== undefined) conflict.previewId = context.previewId;
  if (context.changedComponentIds !== undefined && context.changedComponentIds.length > 0) {
    conflict.changedComponentIds = context.changedComponentIds;
  }
  return conflict;
}

/** 版本守卫：不等即抛 `E_REVISION_CONFLICT`（语义同 HTTP `If-Match`）。 */
export function assertRevision(
  expectedRevision: number,
  currentRevision: number,
  context: ConflictContext = {}
): void {
  if (expectedRevision === currentRevision) return;
  throw new FastLDAError({
    code: 'E_REVISION_CONFLICT',
    message: `设计已更新（当前 revision ${currentRevision}，期望 ${expectedRevision}）`,
    conflict: makeConflict(expectedRevision, currentRevision, context)
  });
}

/** 预览过期：抛 `E_PREVIEW_STALE`（带冲突信息，便于界面丢弃预览卡片）。 */
export function assertPreviewFresh(
  previewId: PreviewId,
  previewBaseRevision: number,
  currentRevision: number,
  changedComponentIds: readonly ComponentId[] = []
): void {
  if (previewBaseRevision === currentRevision) return;
  throw new FastLDAError({
    code: 'E_PREVIEW_STALE',
    message: '预览已过期（基于旧版本生成）',
    conflict: makeConflict(previewBaseRevision, currentRevision, {
      previewId,
      changedComponentIds: [...changedComponentIds]
    })
  });
}

/**
 * 预览不存在/已消费。
 *
 * `conflict.expectedRevision/currentRevision` 填**当前真实版本**（两者相等）：这样 AI 侧可以
 * 用"两个 revision 是否相等"来区分「只是预览没了、不必重读上下文」与「设计确实前进了、必须重读」，
 * 而不是拿到一个假的 `{0, 0}` 去做判断。
 */
export function previewNotFound(previewId: PreviewId, currentRevision = 0): FastLDAError {
  return new FastLDAError({
    code: 'E_PREVIEW_NOT_FOUND',
    message: `预览 ${previewId} 不存在或已被消费`,
    conflict: { expectedRevision: currentRevision, currentRevision, previewId }
  });
}

/** 变更加速记录：`revision → 受影响部件`，用于填充 `conflict.changedComponentIds`。 */
export class ChangeLedger {
  private readonly records: { revision: number; affectedIds: ComponentId[] }[] = [];
  private readonly maxRecords: number;

  constructor(maxRecords = 50) {
    this.maxRecords = Math.max(1, Math.floor(maxRecords));
  }

  /** 记录一次提交。 */
  record(revision: number, affectedIds: readonly ComponentId[]): void {
    this.records.push({ revision, affectedIds: [...affectedIds] });
    if (this.records.length > this.maxRecords) this.records.shift();
  }

  /** 取"比 `revision` 更新的变更"所影响的部件。 */
  changedSince(revision: number): ComponentId[] {
    const ids = new Set<ComponentId>();
    for (const record of this.records) {
      if (record.revision <= revision) continue;
      for (const id of record.affectedIds) ids.add(id);
    }
    return [...ids];
  }

  clear(): void {
    this.records.length = 0;
  }
}

/** 从预览的 shadow document 与正式文档之间取差异（预览 `diff` 字段的实现）。 */
export function previewDiff(
  before: FastLDADocument,
  after: FastLDADocument,
  patches: readonly { path: (string | number)[]; value?: unknown }[]
): { componentId: ComponentId; path: (string | number)[]; before: unknown; after: unknown }[] {
  const out: { componentId: ComponentId; path: (string | number)[]; before: unknown; after: unknown }[] = [];
  for (const patch of patches) {
    const [head, second] = patch.path;
    if (head !== 'components' || typeof second !== 'string') continue;
    const componentId = second;
    const beforeValue = readPath(before, patch.path);
    const afterValue = readPath(after, patch.path);
    out.push({ componentId, path: [...patch.path], before: beforeValue, after: afterValue });
  }
  return out;
}

function readPath(root: unknown, path: (string | number)[]): unknown {
  let cursor: unknown = root;
  for (const segment of path) {
    if (Array.isArray(cursor)) {
      const index = typeof segment === 'number' ? segment : Number(segment);
      cursor = cursor[index];
      continue;
    }
    if (typeof cursor !== 'object' || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[String(segment)];
  }
  return cursor;
}
