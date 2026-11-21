/**
 * `window.fastlda` 的全局类型声明。
 *
 * 放在 preload 目录是刻意的：**API 形状归工程交付定义**，渲染进程只消费不定义。
 * 渲染进程写 `window.fastlda.app.info()` 时就应该有类型提示，而不是各自 `any`。
 *
 * 如果渲染进程里出现"Property 'fastlda' does not exist on type 'Window'"，说明
 * `apps/desktop/tsconfig.json` 的 include 漏了本文件，或者有人手写了第二份声明且与
 * `preload/api.ts` 的 `FastLdaApi` 不一致——以本文件为准。
 */

import type { FastLdaApi } from './api'

declare global {
  interface Window {
    /** preload 通过 contextBridge 暴露的白名单 API；未注入时（纯浏览器预览）为 undefined */
    fastlda: FastLdaApi
  }
}

export {}
