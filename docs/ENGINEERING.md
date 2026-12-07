# FastLDA 工程手册（ENGINEERING.md）

> 本文件是**工程交付领域的契约参考**：版本矩阵、目录所有权、命令、IPC 通道、门禁位置、
> 根配置变更流程、以及"哪些结论还没实测"。
>
> 领域语义（schema 字段、几何算法、界面布局、AI 提示词、交换格式细节）**不在本文件定义**，
> 见 `FastLDA开发工具/fastlda/research/` 下对应报告。

## 1. 版本矩阵（06 §9.1 K1）

**原则**：先锁定一组"可工作版本"，再写业务代码；升级任何一项都要重跑全量门禁。

| 组件 | 锁定版本 | 选它的理由 | 状态 |
|---|---|---|---|
| Node（构建机） | ≥ 22.12 | `electron@45` 的 `engines`；`pnpm` 与 `vitest` 同族要求 | 需在本机实测 |
| pnpm | 9.15.x | workspace + `--frozen-lockfile` | 需在本机实测 |
| electron | 45.4.1 | 内置 Node 24.22.3 / Chromium 156.0.8078.100（`scripts/lib/electron-runtime.mjs` 是唯一副本） | 版本表〔核实〕，本机未安装 |
| electron-vite | 6.x | 一份配置管 main/preload/renderer | 未实测 |
| electron-builder | 26.18.0 | v26 与 v27 配置键不兼容，必须锁大版本并锁文档版本 | 未实测 |
| TypeScript | 5.9.x | 06 §2.2 提到的 TS 7 是原生编译器方向，工具链兼容性未验证 → **先用 5.x 稳定线** | 保守选择，理由见下 |
| Vite / Vitest | 7.x / 3.x | electron-vite 6 的 peer 范围 + 测试生态成熟度 | 未实测 |
| React | 19.x | 渲染侧；无 `@vitejs/plugin-react`（见 §3.2） | 未实测 |
| three | 0.179.x | renderer 侧三维视口，由 Vite 打包 | 未实测 |

**关于 TypeScript 7 vs 5.9 的取舍**：06 §2.2 记录 TS 7.0.2 为当时 `latest`，同时把它标为〔待验证〕
（"新主版本线，插件/工具链对 TS API 的兼容性待验证"）。本仓首版取**保守路线**：用 5.9 稳定线，
保证 `electron-vite`/`vitest`/编辑器插件都能工作。升级 TS 7 是**独立任务**，不得混在功能提交里。

## 2. 目录与所有权（谁能改什么）

```
FastLDA/
├─ package.json / pnpm-workspace.yaml / pnpm-lock.yaml     工程交付（L0，唯一所有权）
├─ tsconfig.json / tsconfig.base.json / vitest.config.ts    工程交付
├─ electron-builder.yml / electron-builder.test.yml         工程交付（打包双配置）
├─ apps/desktop/
│  ├─ package.json / electron.vite.config.ts / tsconfig.json 工程交付
│  └─ src/
│     ├─ main/index.ts, main/window.ts, main/bootstrap.ts,
│     │   main/public/**                                    工程交付（窗口、路径、IPC、密钥、原子写）
│     ├─ main/io/**                                         交换校验
│     ├─ main/ai/**                                         AI接入
│     ├─ preload/**                                         工程交付（唯一暴露面）
│     └─ renderer/**                                        界面交互
├─ packages/contracts/**, packages/core/**                  核心契约
├─ packages/geometry/**                                     部件几何 + 固定翼布局
├─ packages/io/**                                           交换校验
├─ packages/ai/**                                           AI接入
├─ packages/ui/**                                           界面交互
├─ assets/**  docs/**  scripts/**  tests/**                 工程交付
```

**跨领域只允许在两处耦合**：`packages/contracts`（数据契约）与 `apps/desktop/src/preload`（能力白名单）。
任何领域想改这两处之一，都要先在进度板广播（06 §6.4.1 的 L2 级变更）。

## 3. 构建链路的三个关键决策

### 3.1 全部代码打进 bundle，`dependencies` 保持为空

`apps/desktop/package.json` 的 `dependencies` **必须为空**。原因：
electron-vite 默认把 `dependencies` 外置，electron-builder 又把外置依赖整包塞进 asar；
而本项目的主进程/preload/renderer 全部由 Vite 打包（`electron.vite.config.ts` 的 alias 直连各包源码）。
留着 `workspace:*` 等于**把 packages/* 的源码再复制一份**进安装包，既增大体积又制造两份真相。

代价：`packages/*` 不经 `node_modules` 解析，必须靠 tsconfig `paths` + Vite `alias` +
vitest `resolve.alias` 三处一致。这三处都由工程交付维护，改动时要一起改。

### 3.2 没有 `@vitejs/plugin-react`

JSX 走 esbuild + tsconfig 的 `"jsx": "react-jsx"`（Vite 读取的是**每个源文件最近的**那份 tsconfig）。
不装插件的理由是少一个依赖 = 少一处版本冲突；代价是**没有 React Fast Refresh**（改组件会整页刷新）。
如果后续确实需要 HMR，再按 L1 流程加 `@vitejs/plugin-react` 并在板上广播。

⚠️ **因此每个含 `.tsx` 的包，它自己的 `tsconfig.json` 必须写 `"jsx": "react-jsx"`**。
这条容易漏，因为**`tsc` 不会提醒你**：根 `tsconfig.json` 全局设了 `jsx`，所以
`tsc -p tsconfig.json` 一律通过；而 Vite 打包时按**就近的** per-package tsconfig 走 esbuild，
漏了会退回 classic 运行时 —— 构建**成功**，运行期却抛 `React is not defined`（比构建失败更难查）。
现况已核：`apps/desktop/tsconfig.json` 与 `packages/ui/tsconfig.json` 都写了这一项。
新增带 `.tsx` 的包时，第一步就把它写进该包的 tsconfig。

### 3.3 preload 输出 CJS

窗口启用 `sandbox: true` 时 Electron 不支持 ESM preload，因此 `preload` 的 rollup 输出
`format: 'cjs'`、文件名 `index.cjs`，`window.ts` 里的 `PRELOAD_PATH` 与之一一对应。
**改一处必须改另一处**，否则窗口白屏且主进程日志里只有一条"preload 加载失败"。

## 4. 常用命令

```bash
pnpm install                 # 首次（锁文件存在后用 --frozen-lockfile）
pnpm dev                     # electron-vite dev（主进程/preload 热重载 + renderer HMR）
pnpm build                   # 构建三进程产物到 apps/desktop/out
pnpm typecheck               # L0：整仓 tsc --noEmit（两个工程）
pnpm test                    # L1–L5：vitest run
pnpm verify                  # 一键：类型 + 测试 + 五道门禁（离线可重复）

node scripts/check-kernel-purity.mjs        # 内核零 Electron/零 React/零 I/O
node scripts/check-process-boundaries.mjs   # main 不得引 three/geometry；renderer 不得碰 fs
node scripts/check-manifest.mjs             # 资产 manifest + 许可四档 + 元数据三要求
node scripts/check-manifest.mjs --product dist/win-unpacked/resources/assets   # 构建后内容级解析
node scripts/check-licenses.mjs --write     # 生成/更新 THIRD_PARTY_LICENSES.txt
node scripts/check-node-engines.mjs         # 内置 Node 与 engines 对齐
node tests/kernel-node/run.mjs --require    # L1b：内核纯 node 直跑（发布前必须 --require）

pnpm build && npx electron-builder --config electron-builder.yml --win   # 发布配置打包
npx electron-builder --config electron-builder.test.yml --win --dir       # 测试配置（保留 inspector）
node scripts/build-manifest.mjs             # 生成 dist/build-manifest.json 构建证据
```

## 5. IPC 通道清单（唯一来源：`apps/desktop/src/main/public/channels.ts`）

命名规范 `fastlda:<域>.<动作>`，域取值 `app | design | io | ai | help`。

| 通道 | 归属 | 用途 |
|---|---|---|
| `fastlda:app.info` | 工程交付 | 版本/Electron/Node/Chromium、路径、加密后端状态、通道注册情况 |
| `fastlda:help.open` | 工程交付 | 打开离线帮助目录 |
| `fastlda:design.saveProject` / `.openProject` | 交换校验 | 项目包另存为 / 打开 |
| `fastlda:design.autosave` | 交换校验 | 写进 `userData/sessions/<id>/`，**绝不覆盖主文件** |
| `fastlda:design.listRecovery` / `.loadRecovery` / `.discardRecovery` | 交换校验 | 崩溃恢复三件套 |
| `fastlda:io.exportBinary` / `.importBinary` | 交换校验 | 渲染侧序列化 → 主进程写盘（唯一写盘者） |
| `fastlda:io.verifyFiles` / `.validateDesign` | 交换校验 | 格式级回读校验 / 几何校验 |
| `fastlda:ai.status` / `.setCredential` / `.clearCredential` | AI接入 | 密钥只在主进程，**只回布尔与模型名** |
| `fastlda:ai.suggestCommands` | AI接入 | 返回**命令数据**，由渲染进程走统一命令系统提交 |
| `fastlda:ai.session` | AI接入 | `save/list/latest/load`；`rename/pin/duplicate/delete` 管理；`consult/consultations/respondConsultation/cancelConsultation` 提供可信来源、持久化的跨会话咨询 |
| `fastlda:ai.capabilities` / `.setExtension` | AI接入 | 工具、技能、插件、会话工具统一启停；关闭咨询工具只禁止模型主动调用，不删除既有记录 |
| `fastlda:ai.agents` / `.approve` / `.cancel` | AI接入 | 子任务、一次性审批与取消；跨会话目标回合默认只读，不自动接受设计预览 |
| `fastlda:ai.memory` | AI接入 | 本地长期记忆检索、新增、编辑、置顶、归档、删除和召回设置；永久删除只允许用户操作 |

跨会话咨询不新增 IPC 通道，使用 `fastlda:ai.session` 的显式 action。模型工具只看到 `sessions.list` / `sessions.consult`；`fromSessionId` 与 `consultDepth` 仅由主进程上下文提供，模型参数中的同名字段无效。记录存放于 `copilot/consultations/`，单会话最多 100 条；问题、答复、历史、转发深度与目标并发均有界。刷新只恢复记录，活动记录必须由用户显式继续。

`fastlda:ai.agents` 另支持 `action=evidence`，只返回当前 sessionId 的任务图与产物元数据，不返回产物正文。F01 数据位于 `copilot/evidence/artifacts/` 与 `copilot/evidence/graphs/`；跨会话用量位于 `copilot/consult-executions/`。图恢复、咨询恢复均不得自动重放副作用。

模型费用按 `packages/ai/src/cost/model-cost.ts` 的唯一规则估算：实际响应模型优先，缓存未命中输入、缓存命中输入与输出分别计价；未知模型或非法计量拒绝估算。UI 显示的是公开按量参考值，不是科研账户账单。价格来源与验收见 `docs/upgrade/2026-12-07/07-F01-INTEGRATION-REPORT.md`。

长期记忆位于 `copilot/memory/records/`、`settings.json` 和 `counters.json`。`memory.search/list` 只读；`memory.remember/archive` 需要审批且模型来源恒为未验证。普通对话、子任务和跨会话咨询共用按任务检索的召回逻辑，不全量回放历史。摘要按同一会话每四个成功回合生成，计数持久化；记忆召回或保存失败不得阻断模型与设计功能。

### 5.1 导出通道的载荷形状（**容易踩错，单独写清**）

`fastlda:io.exportBinary` 收的是**已经序列化好的字节**，不是设计文档。
权威定义是 `packages/io/src/ipc/payloads.ts` 的 `ExportBinaryRequest`（载荷语义归交换校验，
本文件只做指针 + 踩坑提示）：

```ts
{
  format: 'glb' | 'stl' | 'obj',
  bytes?: Uint8Array,                 // 单文件导出必给；缺 → E_IO_BAD_REQUEST「缺少导出字节（bytes）」
  parts?: ExportPartFile[],           // 分部件导出（STL 默认模式），走清单协议
  snapshot: {                         // 缺 revision → SNAPSHOT_STALE
    revision: number,
    docHash?: string,
    nodeNames?: string[]
  },
  expected?: VerifyExpected,          // 语义摘要（bbox / partCount / nodeNames），主进程据此回读校验
  includeHidden?: boolean,            // 默认 true
  writeManifest?: boolean,            // 默认 true
  filePath?: string,                  // 省略 → 主进程弹保存对话框
  overwrite?: boolean,                // 默认 false（已存在即失败，需界面确认后再发一次 true）
  appVersion?: string
}
```

**返回值是两层 `ok`，别只判一层**：处理器返回 `IoResult<ExportBinaryResponse>`
（业务失败回 `{ok:false,error:{code}}`，让界面拿到 `E_DISK_FULL` / `E_FILE_BUSY`，
而不是被路由收敛成 `E_HANDLER_FAILED`），`ipc-router` 又把它包进信封。
所以渲染侧拿到的是 `IpcEnvelope<IoResult<ExportBinaryResponse>>`：

```ts
const env = await window.fastlda.io.exportBinary<IoResult<ExportBinaryResponse>>(request)
if (!env.ok)        { /* ① IPC 层：通道不存在 / E_PAYLOAD_TOO_LARGE */ }
else if (!env.value.ok) { /* ② 领域层：E_DISK_FULL / E_FILE_BUSY / E_VALIDATE_FAILED / E_SNAPSHOT_STALE */ }
else                { const r = env.value.value /* ③ r.files / r.manifestPath / r.totalBytes */ }
```

**泛型必须标成领域返回类型本身**。标成 `ExportBinaryResponse` 时编译器会认为 `env.value` 已是数据，
运行期却在读一层不存在的字段 —— 类型检查是绿的，所以这类错误比普通类型错误更难发现。

`verification.ok` 在当前实现里**永远为 true**：协议是"回读校验通过才 rename 写盘"，不通过直接回
`E_VALIDATE_FAILED` / `E_IO_READBACK_FAILED`，不会写出文件。故成功分支不必再查它（当不变量断言保留亦无害）。

> 本轮踩坑记录：① 界面侧曾把这个通道当成"交文档、主进程自己建几何"，被
> `E_IO_BAD_REQUEST「缺少导出字节」` 直接拒；② 我（工程交付）在校正调用路径时**把层数写错了一层**，
> 正确形状如上。**序列化在渲染进程**（`@fastlda/io` 的 `buildGlb(scene)` 等是纯函数，
> 可在渲染进程/Worker 里跑），主进程只做格式级回读校验与原子写盘。

为什么必须这样：05 §6.4 R-F 规定**序列化在渲染进程（Worker）**、主进程只做格式级回读校验与原子写盘。
如果界面直接把 `{ document }` 交给主进程，主进程就必须自己建几何——那正是 R-E 要禁止的
"第二条几何管线"，导出结果会和视口分叉。相关门禁：`scripts/check-process-boundaries.mjs`
（只查直接 import，因此 `main → @fastlda/io → @fastlda/geometry` 的间接链不会被拦，靠协议约束）。

### 5.2 为什么当前导出**不传** `snapshot.docHash`（已决定，不要再重复讨论）

契约上 `docHash` 是**纯溯源字段**，不参与任何判定：`ExportBinaryRequest.snapshot`
（`packages/io/src/ipc/payloads.ts`）、`VerifyExpected`（`exchange/verify.ts`，只有
bboxMm/bboxM/partCount/nodeNames/triCount）、旁车清单 `ExportManifest.snapshot`
（`exchange/manifest.ts`）三处都是可选；主进程只校验 `snapshot.revision` 是数字。
所以不传它**不会让任何校验变弱**，只少一项溯源信息。

界面侧当前 store 里根本没有 docHash 这个值，为填一个可选字段去把文档强转成 io 的类型、
或自己重算一遍，都是**为了看起来更严谨而制造更脆弱的第二口径**。因此现在连"读出来再传"这步也不该有。

**三个触发条件，出现任一再补**：① 需要从导出产物反查"这是哪一版设计"（审计/回放/工单）；
② 旁车清单要与项目包 `meta.json` 的 docHash 对账（跨产物一致性）；
③ 05 把 docHash 纳入 `VerifyExpected`（那时它才成为校验的一部分）。
补法固定：**从唯一文档真相源读出 core 已产出的 hash 再传，不在界面重算。**

**渲染进程侧 API**：`window.fastlda`（形状见 `apps/desktop/src/preload/api.ts`）。
全部方法返回统一信封 `{ ok: true, value } | { ok: false, error: { code, message, details } }`，
**不抛异常**；界面按 `error.code` 分支，不按文案分支。

## 6. 测试分层与门禁位置（06 §6.2）

| 层 | 现状 | 位置 | 命令 |
|---|---|---|---|
| L0 静态 | ✅ 有脚本 | 全仓 | `pnpm typecheck` |
| L1 单元 | ✅ 有真实用例（IPC 路由/路径/原子写/密钥/日志脱敏） | `tests/unit/`、`packages/*/test/` | `pnpm test` |
| L1b 内核纯 node | ⤼ 有运行器，产物缺失时显式 `skip@env` | `tests/kernel-node/run.mjs` | `node tests/kernel-node/run.mjs --require` |
| L1c 依赖对齐 | ✅ 有脚本（无依赖时只验判定逻辑） | `scripts/check-node-engines.mjs` | 同上 |
| L2 几何 | 由 部件几何 / 固定翼布局 提供 | `packages/geometry/test/` | `pnpm test` |
| L3 组件 | 由 界面交互 提供 | `packages/ui/**` | `pnpm test` |
| L4 交互 E2E | ❌ 未落地（缺 `@playwright/test` + 测试配置产物） | `tests/e2e/README.md` | 见该文件 |
| L5 交换/FS | 部分（原子写、路径、临时目录已覆盖） | `tests/unit/`、`packages/io/test/` | `pnpm test` |
| L6 打包冒烟 | ❌ 未落地（本机无打包能力） | `tests/package-smoke/README.md` | 见该文件 |

**渲染进程 CSP 的现状（发布前要收紧）**：`apps/desktop/src/renderer/index.html` 现为
`connect-src 'self' ws: wss:`——为了 Vite dev 的 HMR websocket。`ws:` 不带主机名等于允许连任意 ws 源，
比 `'none'` 宽。当前风险低（渲染进程没有任何网络代码，`worker-src 'self'` 也只允许本地 Worker），
但**对外发布前应收紧为 `connect-src 'none'`**。做法二选一：构建期替换该 meta，或在主进程对 `file://`
响应注入 CSP 头——后者在 Electron 下是否触发 `onHeadersReceived` **需实测**，未验证前不要写进发布说明。

**测试环境默认 node，DOM 用例必须靠文件头 pragma**：根 `vitest.config.ts` 的 `environment` 是 `node`，
而 **Vitest 3 已移除 `environmentMatchGlobs`**，所以"按目录切环境"这条路没有了。凡需要 DOM 的用例
（`packages/ui/**`、渲染侧组件/store）必须在**文件第一行**写：

```ts
// @vitest-environment happy-dom
```

纯逻辑用例保持默认 node——这样"内核零 DOM"在测试层也可感知。另：本机没有 WebGL，三维视口**不可测**，
只能测与 `WebGLRenderer` 解耦的部分（场景模型、相机数学、拾取计算）；视口本身归 L4/人工。

**跳过必须显式**：`skip@env`（环境缺失）与 `skip@todo`（待实现）必须出现在报告与跳过清单里；
`try/catch` 吞异常或空断言判失败。`scripts/verify.mjs` 会把跳过项统一打印出来。

## 7. 根配置变更流程（06 §6.4.1 / §6.4.2）

1. 在共享进度板提请求（改什么、为什么、影响哪些包/产物/许可）；
2. 工程交付给出三项结论：构建是否受影响、安装包体积是否受影响、许可是否新增义务；
3. 宣布冻结窗口，窗口内不合并其它 L0/L1 变更；
4. 实施（含锁文件）；改 schema 则同时提交迁移函数与旧版黄金样例；
5. 验证：`pnpm verify` 全绿 + 打包成功 + 产物冒烟；
6. 广播"根配置已变更，请重新 `pnpm install`"，并注明**请勿自行修改根配置**。

## 8. 尚未验证的结论（不得写进对外承诺）

| 项 | 状态 | 说明 |
|---|---|---|
| **`noUncheckedIndexedAccess` 已临时关闭** | ⚠️ 主动放宽 | `tsconfig.base.json` 里该项现为 `false`（文件内有注释）。理由：它比 `strict` 更严，会把 `positions[i + 1]` 变成 `number \| undefined`，在几何/网格代码里产生成百上千条错误；而本轮**没有任何人能执行 `tsc`**（沙箱禁止起进程），开着就是"写完才发现整仓编译不过、且没人跑得动编译器"的死局。恢复条件：集成日能稳定跑 `pnpm typecheck` 后，按领域逐个文件修，最后在**独立提交**里改回 `true`。这是本轮唯一一处主动降低严格度的改动，必须有回滚记录 |
| 依赖安装 / 锁文件 | ❌ | 本轮执行环境禁止启动进程（沙箱），`pnpm install` 未运行，因此 `pnpm-lock.yaml` **不存在**。首次联网安装后必须提交锁文件并改用 `--frozen-lockfile` |
| 全仓类型检查 | ❌ | 同上，`tsc` 未运行；脚本已就绪 |
| electron-vite 构建 | ❌ | 未运行 |
| electron-builder 打包 / NSIS | ❌ | 未运行；体积、冷启动、fuses 状态全部无数据 |
| L4 / L6 | ❌ | 无 Playwright、无产物 |
| 字体/图标/截图资产 | ❌ | `assets/build/icon.ico` 未提供（缺省回退 Electron 图标） |
| **`packages/io/src/` 有一套并行实现待判死** | ⏳ 待判据（归交换校验） | `hash.ts` / `json.ts` / `math.ts` / `types.ts` / `document.ts` / `units.ts` 六个文件**不是交换校验写的**（疑似某个"给所有包铺骨架"的角色留下的；`packages/geometry` 也报了同类现象），公共面 `index.ts` 不引用它们（公共面的实现链走 `util/sha256`、`util/canonical-json`、`math/transform`、`design/types`、`exchange/unitAxes`）。是否死代码由 `scripts/check-process-boundaries.mjs` 的**深路径 import 门禁**在宿主 `pnpm verify` 时判定：门禁绿 → 全仓无 `@fastlda/<pkg>/<子路径>` 引用 → 死代码可删；门禁红 → 打印的 `文件:行` 即"保留兼容"清单（先把符号搬进包的公共面，再删实现）。**删除前必须拿到判据**：删除者手上没有这些文件的内容，误删不可还原 |
| **渲染侧三处归一化已统一为三层判定** | ✅ 已改完（**未运行验证**，等宿主 tsc/vitest） | 原 `toFileResult`（保存）只解 IPC 信封，两个方向都错：失败时错误码退化成 `E_IPC / 操作未完成`（拿不到 `E_DISK_FULL` / `E_FILE_BUSY` / `E_VALIDATE_FAILED`）；**成功路径更糟**——`path` 在 `record.value` 里，取不到，导致状态栏永远显示"未保存"。现在 `toFileResult` / `toOpenResult` / `toExportResult` 三者完全同构：`record.ok === false` → 从 `record.error` 取 `code`/`message`；成功则 `payload = record.value`，从 `payload` 读 `path`/`document`/`readOnly`/`uiState`/`warnings`；`verification.ok` 仅作不变量断言、不作成败判定。泛型统一标**域类型**（`IoResult<...>`），并在 import 上方注明"标内层＝向编译器保证 value 不是容器，错误会被藏成运行期假成功"。**这一行等宿主验证通过后即可从本表移除** |

**发布就绪判定**（06 §6.4.5）：R5–R7、R11、R14、R16、R17、R20、R21、R25、R26、R27、R29、R31
任一项为否即**不得声明发布就绪**。上表这些"未运行"项直接对应 R20/R21 等条目，
因此在完成实测前，本仓状态是**"骨架就绪、证据未采集"**，不是"可发布"。

## 9. 两条项目级纪律（每条都能追溯到具体门禁）

这两条不是原则口号，而是本项目已经踩过坑之后**收敛出来的判据**；新增门禁或测试时按它们对齐。

### 9.1 沉默的空结果比报错更危险

**任何"没有结论"的路径，都必须产出一条可计数、可展示的记录（跳过 / 降级 / 未检查 / 空扫描），否则它会伪装成通过。**

报错会被人看见，空结果不会——它长得像"检查通过"，于是问题一路漂到用户手里。落点（都在仓库里）：
- `scripts/verify.mjs`：`skip@env` / `skip@todo` 必须打印成跳过清单，不算通过；
- `scripts/check-kernel-purity.mjs`：`contracts` / `core` 扫不到 `index.ts` 即**失败**（空扫描 ≠ 通过）；
- `scripts/check-node-engines.mjs`："内置 Node 运行时表未登记"输出告警，而不是"没发现问题"；
- 交换校验的 `CHK-VER-01`：未注入 `docHashOf` 时显式 `skipped`，不让检查清单里出现"永远没结果"的条目；
- 测试红线：`expect(true)` 式空断言、`try/catch` 吞异常返回成功，一律判失败。

反例（本会话真实发生过的三种伪装）：① 用例断言了错误的东西（`not.toContain('..')` 抓错指标），检查"通过"但没验证安全性质；② 门禁把注释当代码（`document.` 把领域名词当 DOM），产生"看起来在检查"的噪音；③ 门禁扫了 0 个文件仍判定通过。

### 9.2 权威只有一份，防线可以多道

允许同一条规则存在两份实现（仓库脚本 + 包内测试），但必须明确**哪一份是权威**；副本是"加法"，其失效模式只能是"少查一遍"，**不能是"误放行"**。这样副本之间漂移**不会产生假绿**，最多是第二道防线变弱。

落点：`scripts/check-kernel-purity.mjs`（权威，`verify` 跑的那条）与 `packages/core/tests/purity.test.ts`（第二道防线），同步点写在该脚本 `BANNED_GLOBALS` 上方注释里——**写在改规则的人一定会看到的地方**，而不是写在文档里靠人记。

### 9.3 压平 / 归一 / 包装**不得丢失语义**

§9.1 说的是"没有结论"会被当成通过；这一条说的是**"有结论，但结论在传递中被磨平了"**——症状同样是"看起来都对"：不崩、类型检查绿、多数单测也绿，只表现为提示文案不准或状态显示错误。

规则：任何一层做**压平、归一、包装、透传**时，必须逐项保住以下语义——
- **错误码不得泛化**：`E_PAYLOAD_TOO_LARGE`（改用分部件导出）、`E_CHANNEL_NOT_IMPLEMENTED`（能力未接入及其归属）、`E_HANDLER_FAILED`（程序错误，非用户操作问题）、业务码 `E_DISK_FULL` / `E_FILE_BUSY` / `E_VALIDATE_FAILED` / `E_SNAPSHOT_STALE` 都必须原样到达界面，否则界面只能一律报"失败"。
- **层数不得糊**：IPC 信封与领域结果是两层（io 的 `IoResult<T>`），压平实现要把两层 `ok` 都判到；把泛型标成内层数据＝向编译器保证"这不是容器"，错误就会被藏成运行期假成功。
- **状态含义不得挪用**：`verification.ok` 在当前协议里**恒为 true**（校验通过才 rename），它是**不变量**而不是**判据**；拿它当成败判定等于把一个恒真条件当检查。

落点（都在仓库里）：`packages/io/src/ipc/payloads.ts` 的 `unwrapIoEnvelope` 一处直传、不映射 code，并由 `packages/io/test/envelope.test.ts` 4 条用例钉住（含"两层都失败时通道层优先"）；`apps/desktop/src/preload/api.ts` 文件头写明 `io.*` 恒定两层与压平后错误码仍在 `r.error.code`；渲染侧 `toFileResult` / `toOpenResult` / `toExportResult` 三处同构三层判定（`docs/ENGINEERING.md` §8 有该项的状态记录）。

> 本会话真实发生过的三次语义丢失：① 导出把 `IoResult` 当数据读 → **假报成功**（"已导出"而文件没写）；② 保存同样读错层 → **假报失败**（状态栏"未保存"而其实写了）；③ 门禁把注释里的禁用符号当违规 → 噪音掩盖真问题。三种都不抛异常。

## 10. 宿主验证入口（本会话环境中唯一可执行的路径）

### 10.1 为什么开发会话里跑不了命令

本轮开发会话的所有"起进程"工具——`pwsh` / `glob` / `grep`——都在**命令真正执行之前**失败，两种报错同源：

```
# workspace-write 沙箱初始化阶段
Error: Windows ACL temp root must be outside the workspace:
       workspace=<工作区>; temp=<工作区>\FastLDA开发工具\tmp
# 子会话 / 完全权限分支
EPERM: operation not permitted, mkdir 'C:\Users\Administrator\AppData\Local\Temp\FastLDA\dsh-acl-locks'
```

判定链路（已核源码）：
- `@deepseek-ai/dsh-sandbox-local/lib/index.js` 把 `--temp` 传给 runner；
- `@deepseek-ai/dsh-sandbox-windows-acl/lib/runner.js:120` 在 `workspace-write` 下调用
  `assertTempRootOutsideWorkspace(workspace, temp)`，temp 来自宿主进程的 `TMP`/`TEMP`；
- 若 temp 落在工作区内 → 沙箱**直接拒绝启动**（这不是权限问题，是配置问题，加宽权限也修不了）；
- 若 temp 在 `%LOCALAPPDATA%\Temp\FastLDA` 但该目录已被上一次沙箱写过 ACL、当前用户不可写 → `EPERM`。

**结论：这是宿主环境的 temp 落点问题，不是任何领域代码的问题，也无法从会话内修复。**
修复方式（三选一，任选其一后重启 DSH）：
1. 启动 DSH 前 `$env:TMP = $env:TEMP = 'D:\多旋翼调研\FastLDA-tmp'`（必须在工作区之外）；
2. 删掉 `C:\Users\Administrator\AppData\Local\Temp\FastLDA` 再重启（目录归属/ACL 已坏）；
3. 把本会话切到「完全权限」并不能绕过它——完全权限仍需建 temp 目录，实测同样 `EPERM`。

### 10.2 一条命令补完所有验证

`scripts/host-verify.ps1`（普通 PowerShell 里跑，**不要**在 DSH 会话内跑）：

```powershell
pwsh -File scripts/host-verify.ps1                 # install + verify
pwsh -File scripts/host-verify.ps1 -Build           # 追加 electron-vite 构建
pwsh -File scripts/host-verify.ps1 -PruneDeadIoCode # verify 全绿后裁掉 io 的死代码
```

脚本本身也修 TMP/TEMP（指向工作区之外并实测可写），因此不需要你先手动改环境变量。
四个阶段的原始输出分别落到 `FastLDA开发工具/{install,verify,build}-<时间戳>.log`，
红项按「文件:行 + 消息」原文回派给对应领域——**改实现，不改期望**。

### 10.3 本脚本**不**覆盖的部分

界面是否真的渲染、导出/打开/保存的成功与失败两条路径、崩溃恢复、NSIS 打包与产物冒烟
（`pnpm smoke:product`）都必须在真机上做。这些做完之前，仓库状态就是 §8 那句：
**骨架就绪、证据未采集**。
