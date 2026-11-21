# L6 打包冒烟（对**已打包产物**运行，不依赖源码）

本目录的用例只认"安装目录里有什么、启动后能不能用"，**不 import 任何 packages/\* 源码**——
一旦它开始 import 源码，它就不再证明"产物是完整的"，只会变相证明"仓库能跑"。

## 前置

```bash
pnpm build                                                   # electron-vite 产出 apps/desktop/out
node scripts/check-licenses.mjs --write                       # 生成 THIRD_PARTY_LICENSES.txt
npx electron-builder --config electron-builder.yml --win      # 发布配置（fuse 收紧）
node scripts/build-manifest.mjs                               # 生成构建证据
node scripts/check-manifest.mjs --product dist/win-unpacked/resources/assets
```

## 必须断言的项（对应 06 §6.4.5 / §8）

| 编号 | 断言 | 不通过判据 |
|---|---|---|
| A3 / R5 | `resources/` 下 `LICENSE`、`NOTICE`、`THIRD_PARTY_LICENSES.txt` 存在且非空 | 任一缺失或为空 |
| R6 | Electron 随包的内嵌组件许可文件存在（`LICENSE.electron.txt` / `LICENSES.chromium.html`） | 缺文件却声称合规 |
| A25 / R29 | **零 Python 解释器、零 OCCT 原生库、零 OCCT WASM**（文件级 + 体积扫描） | 任一存在（`.pyd`/`python*.exe`/`occt-import-js.wasm`） |
| P18 / R30 | 资产按清单逐个**内容级解析**（GLB 魔数 / STL 面片 / OBJ 顶点面行数） | 被 electron-builder 默认排除规则静默丢弃 |
| A13 | 发布配置产物冷启动可用（无白屏、无错误弹窗） | 崩溃 / 白屏 |
| A1 / R16 | 断网 + 全新 `userData` 下：新建 → 加部件 → 拖动 → 撤销 → 保存 → 关闭重开 | 任一环节需要联网 |
| A2 / R17 | 清空 AI 配置后核心功能全可用，AI 入口显示"去配置" | 核心按钮被禁用或抛未捕获异常 |
| R12 | `npx @electron/fuses read --app <产物>` 的输出归档进 `build-manifest.json` | 状态与发布说明不一致 |

## 当前状态

尚无自动化用例：打包链路（electron-builder 下载运行时、生成 NSIS）在本机沙箱里**无法执行**
（禁止进程启动 + 无网络），因此截至本轮**没有做过打包实测**。
这是 06 §1.2 的诚实边界：**未实测的项不得写进对外承诺**。

落地时的写法（示例，落地时再创建）：

```js
// tests/package-smoke/resources.test.mjs
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert } from 'node:assert/strict'

const resources = process.env.FASTLDA_RESOURCES ?? 'dist/win-unpacked/resources'
for (const required of ['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.txt', 'assets/manifest.json']) {
  assert.ok(readdirSync(resources).length > 0)
  assert.ok(readdirSync(resources, { recursive: true }).map(String).some((p) => p.endsWith(required)),
    `产物缺少 ${required}`)
}
```
