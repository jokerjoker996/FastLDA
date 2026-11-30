import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

const repoRoot = __dirname

/**
 * 全仓测试入口（L1/L1b/L2/L3/L5 共用一套配置）。
 *
 * 分层约定（对应 06 §6.2，不在此重复定义阈值）：
 * - 各领域把用例放在 `packages/<name>/tests/`（或 `test/`），**与被测代码同包**；
 * - 跨领域集成 / 最小闭环冒烟放 `tests/smoke/`；
 * - 纯 node 直跑的内核可移植性用例放 `tests/kernel-node/run.mjs`（**不走 Vitest**）。
 *
 * 环境：纯逻辑包一律 node；需要 DOM 的组件用例在文件头用
 * `// @vitest-environment happy-dom` 逐文件切换，避免默认给所有包塞 DOM。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@fastlda/contracts': resolve(repoRoot, 'packages/contracts/src/index.ts'),
      '@fastlda/core': resolve(repoRoot, 'packages/core/src/index.ts'),
      '@fastlda/geometry': resolve(repoRoot, 'packages/geometry/src/index.ts'),
      '@fastlda/aero': resolve(repoRoot, 'packages/aero/src/index.ts'),
      '@fastlda/io': resolve(repoRoot, 'packages/io/src/index.ts'),
      '@fastlda/ai': resolve(repoRoot, 'packages/ai/src/index.ts'),
      '@fastlda/ui': resolve(repoRoot, 'packages/ui/src/index.ts')
    }
  },
  test: {
    include: [
      'packages/**/tests/**/*.test.ts',
      'packages/**/test/**/*.test.ts',
      'tests/**/*.test.ts'
    ],
    exclude: ['**/node_modules/**', '**/out/**', '**/dist/**', 'tests/e2e/**', 'tests/package-smoke/**'],
    environment: 'node',
    globals: false,
    reporters: 'default',
    // 测试红线（06 §6.2）：不允许依赖公网、真实密钥、用户真实目录；随机必须定种子。
    testTimeout: 20_000,
    hookTimeout: 20_000
  }
})
