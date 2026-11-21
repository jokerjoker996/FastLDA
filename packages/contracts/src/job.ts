/**
 * 后台任务与版本一致性守卫（01 §6.7 / AC-09）。
 *
 * 红线：**后台旧结果不得覆盖新设计**。每个任务必带 `baseRevision`，返回时与
 * `document.revision` 比较；不一致时只能"丢弃（可见）"或"转成独立预览"，不得直接写入。
 *
 * 判定函数是纯函数，放在契约层是为了让 AI 接入 / 交换校验 / 界面共用同一套判定。
 */

/** 后台任务种类（首版固定的五类）。 */
export type JobKind = 'simplecad_part' | 'export' | 'validate' | 'screenshot' | 'preview_build';

export const JOB_KINDS: readonly JobKind[] = Object.freeze([
  'simplecad_part',
  'export',
  'validate',
  'screenshot',
  'preview_build'
]) as readonly JobKind[];

/** 一个后台任务的最小句柄。 */
export interface BackgroundJob<T = unknown> {
  id: string;
  kind: JobKind;
  /** 任务发起时的文档版本。 */
  baseRevision: number;
  startedAtMs: number;
  cancel(): void;
  /** 仅供类型携带，运行时不使用。 */
  readonly resultType?: T;
}

/** 任务结果的裁决。 */
export type JobVerdict<T = unknown> =
  | { kind: 'accept'; result: T }
  | { kind: 'offer_as_preview'; result: T; reason: 'stale' }
  | { kind: 'discard'; reason: 'stale' | 'cancelled' | 'failed' };

/** 丢弃原因的可读文案（状态栏一行用）。 */
export const JOB_DISCARD_MESSAGES: Readonly<Record<'stale' | 'cancelled' | 'failed', string>> = Object.freeze({
  stale: '设计已更新，后台结果已丢弃',
  cancelled: '任务已取消',
  failed: '任务失败'
});

/**
 * 裁决一个后台任务的结果（01 §6.7）。
 *
 * - `cancelled` → `discard('cancelled')`（取消语义：回到任务发起前状态，已提交事务不受影响）
 * - `result === null` → `discard('failed')`
 * - `currentRevision === job.baseRevision` → `accept`
 * - 否则 → `offer_as_preview`（**不得**直接写文档）
 *
 * 注意：调用方必须把 `discard` 做成**可见**的（状态栏 + 历史面板外的一条提示），
 * 静默丢弃视为缺陷（01 §6.7 规则 3）。
 */
export function judgeJobResult<T>(
  job: BackgroundJob<T>,
  currentRevision: number,
  result: T | null,
  cancelled: boolean
): JobVerdict<T> {
  if (cancelled) return { kind: 'discard', reason: 'cancelled' };
  if (result === null || result === undefined) return { kind: 'discard', reason: 'failed' };
  if (currentRevision === job.baseRevision) return { kind: 'accept', result };
  return { kind: 'offer_as_preview', result, reason: 'stale' };
}
