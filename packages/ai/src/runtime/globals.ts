/**
 * 宿主全局能力的最小封装。
 *
 * 本包 `tsconfig` 只开 `lib: ES2022`（不引入 DOM / Node 类型），因此
 * `setTimeout` / `AbortController` / `fetch` 一律通过 `globalThis` 取值并做存在性判断：
 *  - 纯逻辑包不 import 环境模块（06 R-A）；
 *  - 未注入 fetch 时，主进程用宿主实现，单测必须注入 mock。
 */

import type { FetchLike, FetchResponseLike } from '../contract/ports';

export type TimerHandle = unknown;

interface TimerHost {
  setTimeout?: (callback: () => void, ms?: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

interface AbortControllerLike {
  abort(): void;
  signal: unknown;
}

type AbortControllerCtor = new () => AbortControllerLike;

interface FetchHost {
  fetch?: (url: string, init?: unknown) => Promise<unknown>;
}

export function startTimer(callback: () => void, ms: number): TimerHandle {
  const host = globalThis as unknown as TimerHost;
  if (typeof host.setTimeout !== 'function') return null;
  return host.setTimeout(callback, ms);
}

export function cancelTimer(handle: TimerHandle): void {
  if (handle === null || handle === undefined) return;
  const host = globalThis as unknown as TimerHost;
  if (typeof host.clearTimeout === 'function') host.clearTimeout(handle);
}

export function createAbortController(): AbortControllerLike | null {
  const host = globalThis as unknown as { AbortController?: AbortControllerCtor };
  const Ctor = host.AbortController;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor();
  } catch (_error) {
    return null;
  }
}

/**
 * 取宿主 fetch（Electron 主进程 / Node ≥18）；没有则返回 null。
 * 返回值被包成 `FetchLike`，避免在本包里出现 DOM/undici 类型。
 */
export function resolveGlobalFetch(): FetchLike | null {
  const host = globalThis as unknown as FetchHost;
  const raw = host.fetch;
  if (typeof raw !== 'function') return null;
  const wrapped: FetchLike = async (url, init) => {
    const response = (await raw(url, init)) as FetchResponseLike;
    return response;
  };
  return wrapped;
}

/** 深拷贝纯 JSON（不含函数/类实例）；用于把命令副本与文档快照隔离开。 */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
