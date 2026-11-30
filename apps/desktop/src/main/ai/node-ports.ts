/**
 * 主进程侧端口实现：时钟、ID、计时器、fetch、取消
 *
 * `packages/ai` 是"零环境全局"的（06 R-B），所以网络、时间、随机都必须由宿主注入。
 * 这里就是宿主的唯一实现点：只有主进程能出网（06 §5.4「AI 网络请求只在主进程发起」）。
 */

import { randomUUID } from 'node:crypto'
import type {
  AbortFactoryPort,
  AbortLike,
  ClockPort,
  FetchLike,
  FetchResponseLike,
  IdFactoryPort,
  TimerPort,
} from '@fastlda/ai'

export const systemClock: ClockPort = {
  now: () => Date.now(),
}

export const systemTimers: TimerPort = {
  schedule(fn, ms) {
    // 计时器只用于"超时兜底"与重试退避；调用方负责在请求结束时取消
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  },
}

export const systemIds: IdFactoryPort = {
  next(kind: string): string {
    const compact = randomUUID().replace(/-/g, '')
    return `${kind}_${compact.slice(0, 20)}`
  },
}

export const systemAborter: AbortFactoryPort = {
  create(): AbortLike {
    const controller = new AbortController()
    return {
      signal: controller.signal,
      abort: (reason?: string) => {
        try {
          controller.abort(reason)
        } catch {
          // 已中止时忽略
        }
      },
    }
  },
}

/**
 * 把全局 `fetch` 适配成内核的 `FetchLike`。
 * 只做形状适配：不重试、不改 header、不记录请求体（重试与超时在 ModelClient 里）。
 */
export function createSystemFetch(fetchImpl: typeof fetch = fetch): FetchLike {
  return async (url, init): Promise<FetchResponseLike> => {
    const response = await fetchImpl(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      ...(init.signal === undefined ? {} : { signal: init.signal as AbortSignal }),
    })
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      text: () => response.text(),
      body: response.body as FetchResponseLike['body'],
    }
  }
}

export interface NodePorts {
  clock: ClockPort
  timers: TimerPort
  ids: IdFactoryPort
  aborter: AbortFactoryPort
  fetch: FetchLike
}

export function createNodePorts(options: { fetchImpl?: typeof fetch } = {}): NodePorts {
  return {
    clock: systemClock,
    timers: systemTimers,
    ids: systemIds,
    aborter: systemAborter,
    fetch: createSystemFetch(options.fetchImpl ?? fetch),
  }
}
