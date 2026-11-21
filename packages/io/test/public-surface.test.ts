/**
 * 公共面守卫（L1）：**`packages/io/src/index.ts` 是唯一公共面**。
 *
 * 背景：本包目录里曾出现一套**并行实现**（`src/{hash,json,math,types,document,units}.ts`，
 * 归属待裁定，已被 部件几何 明确否认）。它们未进入 `index.ts`，但"没被导出"不等于"无害"：
 * - 纯度过检脚本会扫到它们，`note` 长期躺在 verify 输出里变成噪声；
 * - 谁哪天 `import` 一下就会被 rollup 打进 bundle（tree-shake 只按 import 图）；
 * - 同一目录两套同名能力会让后来者无法判断哪个权威。
 *
 * 本用例做**能在测试里做的事**（不必等删除完成即可通过）：
 * 1. `index.ts` 不得 import 那套并行实现 —— 一旦有人接进公共面，这里立刻红；
 * 2. `index.ts` 必须仍然导出本领域的核心符号 —— 防止"删文件时顺手把公共面删残"。
 *
 * 删除完成后应把第 1 条的断言升级为"这些路径**不得存在**"（存在性断言），
 * 那样"并行实现复活"会在 CI 立刻暴露，比注释可靠（核心契约 2026 的建议）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
const INDEX_PATH = join(SRC_DIR, 'index.ts')

/** 待裁定的并行实现（归属未定；已被 部件几何 否认） */
const PARALLEL_IMPLEMENTATION_MODULES = ['hash', 'json', 'math', 'types', 'document', 'units']

describe('公共面守卫（src/index.ts 为唯一入口）', () => {
  const indexSource = readFileSync(INDEX_PATH, 'utf8')

  it('不得把并行实现接进公共面', () => {
    for (const name of PARALLEL_IMPLEMENTATION_MODULES) {
      // 同时覆盖 `from './hash'` 与 `from './hash.ts'` 两种写法
      const pattern = new RegExp(`from\\s+'\\./${name}(\\.ts)?'`)
      expect(pattern.test(indexSource), `src/index.ts 不应 import './${name}'`).toBe(false)
    }
  })

  it('公共面仍导出本领域核心符号（防止误删公共面）', () => {
    const required = [
      'prepareExportPayload',
      'serializeSceneToGlb',
      'buildGlb',
      'buildProjectPackage',
      'readProjectPackage',
      'serializeDesign',
      'parseDesign',
      'computeContentHash',
      'validateDesign',
      'registryEntries',
      'verifyExportBytes',
      'isIoSuccess'
    ]
    for (const symbol of required) {
      expect(indexSource.includes(symbol), `src/index.ts 应导出 ${symbol}`).toBe(true)
    }
  })
})
