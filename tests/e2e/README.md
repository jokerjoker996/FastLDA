# L4 交互 E2E（Playwright，暂未落地代码）

本目录**故意只有文档、没有用例**，原因不是"懒得写"，而是一个必须显式记录的工程冲突：

## 为什么现在没有可跑的 E2E

1. **fuse 与自动化的正面冲突**：Playwright 官方文档写明，若 `nodeCliInspect` fuse 被关闭，
   Electron 自动化会**启动超时**；而发布配置必须关闭它。解法是双配置打包
   （`electron-builder.yml` = 发布 / `electron-builder.test.yml` = 测试，见 06 §4.4），
   E2E 只能对**测试配置产物**运行。
2. **依赖尚未安装**：本机当前无法执行 `pnpm install`（沙箱禁止进程启动），
   因此 `@playwright/test` 与浏览器/Electron 驱动都不可用。
   本目录**不写 import @playwright/test 的文件**，否则整仓 `tsc --noEmit` 会因缺依赖而失败——
   这会让所有人被一条"写不了的测试"卡住，是净负收益。
3. **判据优先级**（05 §6.4）：E2E 的权威判据是"文件系统 + 格式级回读 + 语义级比对"，
   截图只作失败时的辅助证据。**截图相似度不得替代几何断言**。

## 落地时的最小骨架（照着写即可）

```bash
pnpm add -D @playwright/test                     # L1 变更：需在进度板广播并复核许可（Apache-2.0）
pnpm build && npx electron-builder --config electron-builder.test.yml --win --dir
npx playwright test tests/e2e
```

```ts
// tests/e2e/launch.ts（示例，落地时再创建）
import { _electron as electron } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'

export async function launchApp(): Promise<ElectronApplication> {
  return electron.launch({
    args: [
      'dist-test/win-unpacked/FastLDA.exe',
      '--force-device-scale-factor=1',
      '--disable-gpu'
    ],
    env: {
      ...process.env,
      // 恢复目录必须可注入，否则 A12/A31 无法自动化（01 §6.6.1）
      FASTLDA_USER_DATA: process.env.FASTLDA_E2E_USER_DATA ?? ''
    }
  })
}
```

## 首版必须覆盖的用例（06 §6.2 L4：6–10 条主干）

| 编号 | 场景 | 断言要点 |
|---|---|---|
| A5 | 拖动一次部件后释放 | 只产生 **1** 个历史事务；Ctrl+Z 一次回到操作前；重做结果与首次一致 |
| A6 | 面板输入 ↔ 视口拖动 ↔ 再回面板 | 三处改的是同一字段，无"面板 800、视口 700" |
| A9 | AI 预览 → 期间手动改设计 → 接受 | 旧 revision 的预览被拒绝，不覆盖新设计 |
| A12 | 编辑中强杀进程 → 重启 | 有恢复点；主动保存的版本未被覆盖 |
| A16 | 渲染进程越界尝试 | `window.require` / `process` / `fs` 均不可用；preload 只暴露白名单 |
| A21 | 导出前后不变量 | `docHash` / `revision` / 撤销栈长度三者不变 |
| A23 | 导出进程划分 | `main` 不含 three/geometry；写盘只发生在主进程 |

## 红线

- 单条超时 90 s；失败自动截图 + trace（trace 保留 7 天）。
- 不得依赖公网；离线用例用 `offline: true` 模拟。
- 跳过必须写 `skip@env` / `skip@todo` 并进报告；`try/catch` 吞异常判失败。
