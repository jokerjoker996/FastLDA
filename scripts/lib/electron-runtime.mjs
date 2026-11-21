/**
 * Electron 运行时版本表的**唯一副本**（06 §2.5，来源 releases.electronjs.org）。
 *
 * 为什么要抽成单独文件：`check-node-engines.mjs` 要拿它做判定，`build-manifest.mjs` 要把它
 * 写进构建证据。两处各抄一份，早晚会出现"门禁按 24.22.3 判定、清单里写着 22.19"的分裂。
 *
 * **换 Electron 大版本必须重新实测并在这里补一行**，不许沿用旧值（06 §2.5 结论失效条件）。
 */

export const ELECTRON_RUNTIME = {
  45: { node: '24.22.3', chromium: '156.0.8078.100', v8: '15.6' }
}

/** 取某大版本的运行时信息；未登记返回 null（调用方必须显式告警，不许猜） */
export function runtimeFor(electronVersion) {
  const major = Number(String(electronVersion ?? '').replace(/^[^\d]*/, '').split('.')[0])
  if (!Number.isFinite(major)) return null
  return ELECTRON_RUNTIME[major] ?? null
}
