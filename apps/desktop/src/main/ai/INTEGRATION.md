# 主进程接线（给 工程交付 / 核心契约 的集成说明）

AI 接入只暴露两个装配点，**主进程不需要知道内部实现**。

## 1. 组装（必须在 `app.whenReady()` 之后）

```ts
// apps/desktop/src/main/index.ts（工程交付负责）
import { app, ipcMain } from 'electron'
import { createElectronAiModule, bindAiIpcHandlers, createCommandGateway } from './ai'
import { validateDocument } from '@fastlda/core'

await app.whenReady()

// gateway：**一行透传**即可，适配器已处理"内核失败返回 CommandResult 而不抛异常"
const gateway = createCommandGateway(commandBus) // commandBus: CommandBus

// lookup：只读快照（"提交后可失效"，不要缓存旧 revision）
const lookup: DesignLookupPort = {
  getRevision: () => commandBus.getDocument().revision,
  getComponent: (id) => toContextComponent(commandBus.getDocument().components[id] ?? null),
  listComponents: () => Object.values(commandBus.getDocument().components).map(toContextComponent),
  getRelation: (id) => commandBus.getDocument().relations[id] ?? null,
  listRelations: () => Object.values(commandBus.getDocument().relations),
  getLink: (id) => commandBus.getDocument().links[id] ?? null,
  listAvailableRules: () => buildAvailableRules(),
  getSelection: () => sessionState.selection,
  validate: () => commandBus.validate(),          // 只有 9 个非阻断 WarningCode
  validateDocument: () => validateDocument(commandBus.getDocument()), // 权威：{ok, violations(I1..I16), warnings}
  violations: () => commandBus.violations(),      // validateDocument 没接上时的兜底
}
```

> ⚠ **`bus.validate()` 不能单独构成 `ok` 判定**（核心契约提请）。它按契约**只返回非阻断警告**；
> "悬空链接 / 父子成环 / 翼面模式冲突"的文档可能**零警告但结构不合法**。
> 所以：`validateDocument` 一定要接上（`import { validateDocument } from '@fastlda/core'`，纯函数、不写文档、不入历史）；
> 拿不到时退化为 `violations()` + `validate()`，由 AI 侧按**与内核完全一致的口径**计算
> `ok = violations.length === 0`（warnings 只作非阻断提示，单独用 `hasWarnings` 表达）；
> 两个端口都缺失时，`design.validate` 会返回 `okDeterminable: false` 并**拒绝谎报** `ok: true`。
> 若把 warnings 也算进 `ok`，"合法但有未绑定安装点提示"的设计会在两条路径上得到相反结论。

```ts
const ai = await createElectronAiModule({
  appDataDir: app.getPath('appData'), // → %APPDATA%/FastLDA/{ai-providers.json,secrets,logs}
  gateway,
  lookup,
  // 可选：
  // ranges: 02 的模板参数范围（AI 校验器只读，不硬编码 min/max）
  // view:   03 的视口截图口（只截画布，不含设置页）
  // scadRunner / scadInspect: 05 的 SimpleCADAPI 子进程与几何检查器
  // policy: { allowAssetWrite: true } 才允许 AI 触发 asset.replace_component_asset
})

bindAiIpcHandlers(ai.handlers, (channel, handler) =>
  ipcMain.handle(channel, (_event, payload) => handler(payload)),
)

app.on('will-quit', () => {
  void ai.dispose() // 清掉"未落盘"的临时密钥
})
```

## 2. preload 白名单（`src/preload`）

```ts
import { AI_CHANNELS } from '../main/ai/ipc-channels' // 或在本包内复制常量，避免跨进程 import 主进程模块

contextBridge.exposeInMainWorld('fastldaAi', {
  invoke: (channel: string, payload: unknown) => {
    if (!AI_CHANNELS.includes(channel)) throw new Error(`通道未授权：${channel}`)
    return ipcRenderer.invoke(channel, payload)
  },
})
```

> 建议 preload 侧**自带一份通道名常量**而不是 `import` 主进程模块，避免主进程代码被牵进 preload 构建。

渲染进程拿到的数据形态：

| 通道 | 返回 |
|---|---|
| `fastlda:ai/get-status` | `AiStatus`（含 `configured/mode/modeLabel/degraded`） |
| `fastlda:ai/list-providers` | `ProviderProfileDto[]`（**只有 `hasSecret: boolean`，没有密钥**） |
| `fastlda:ai/save-provider` | `ProviderProfileDto`（入参可带一次性 `secret`） |
| `fastlda:ai/test-connection` | `{ ok, probe, capabilities, learned? }` |
| `fastlda:ai/run-turn` | `AiTurnResult`（`previewId` / `commands` / `issues` / `degraded`） |
| `fastlda:ai/accept-preview` | `AiPreviewDecision`（必须 `confirmedByUser: true`，由用户点击产生） |
| `fastlda:ai/reject-preview` | `AiPreviewDecision` |
| `fastlda:ai/scad-probe` | `{ available, reason, hint }`（`generate: true` 时才生成） |

## 2.1 与核心契约的语义约定（2026-11 双向确认）

`createCommandGateway()` 已完成形状映射，以下语义**不需要**再在别处实现：

| 议题 | 约定 |
|---|---|
| 失败表达 | 内核 `preview()` 失败时**返回** `CommandResult{ok:false}`（不抛）。适配器原样透传，`asPreviewSession()` 解包成 `AiError`，内核码进 `detail.kernelCode`、`conflict` 原样保留 |
| `diff[].path` | 段可能是 **number**（数组下标，决策 D4）。端口类型是 `(string | number)[]`，适配器**保持 number 不转换**；不得当 RFC-6901 字符串用 |
| `rejectPreview` | 内核返回 `CommandResult`（预览不存在 → `E_PREVIEW_NOT_FOUND`）；`AiService.rejectPreview` 会把它显式返回成 `status:'not_found'`，不静默成功 |
| `mustRereadContext` | **仅在** `E_REVISION_CONFLICT` / `E_PREVIEW_STALE`（或 `conflict.expectedRevision !== currentRevision`）时为 `true`；`E_PREVIEW_NOT_FOUND` 只要求**重新生成预览**（内核把 expected/current 填成同一当前版本） |
| 冲突后重试 | 一律**不**改写 `baseRevision` 重试；`AiTurnResult.conflict` / `AiPreviewDecision.conflict` 携带内核原始 `conflict` |
| `design.validate` | 优先用 `lookup.validateDocument()`（`validateDocument(doc)` 纯函数投影，含 `ok` 与 `I1..I16` 编号）；未提供时退化为 `bus.validate()` 的非阻断警告 |
| 提交（W2） | `applyPreview(previewId, expectedRevision)` 不重发命令；`confirmedByUser` 必须由 UI 点击产生 |

## 3. 内核纯度门禁的注意事项

- `apps/desktop/src/main/ai/**` 允许 `node:*` 与 `electron`（**仅** `safe-storage-backend.ts` / `index.ts`）；
  但 `scripts/check-process-boundaries.mjs` 断言"main 不 import three / geometry 生成器"——本目录没有这类 import。
- `packages/ai/**` 必须继续满足：零 `electron`/`react`/`three`/`node:*`/DOM、零环境全局、`dependencies: {}`。
  新增依赖前先走 06 的 L1 白名单流程。
- 密钥同步 API 符号（`isEncryptionAvailable(` / `encryptString(` / `decryptString(`）在本目录**不得出现**；
  `safe-storage-backend.ts` 只用 `*Async` 形式，便于通过脚本门禁并在 Electron 46 上继续工作。

## 4. 降级矩阵（无 AI 也能用）

| 状态 | AI 面板 | 设计/保存/导出 |
|---|---|---|
| 未配置 | 显示"配置模型服务"入口 | 全功能 |
| 离线/超时 | 输入保留 + 分类错误码 | 全功能 |
| 无工具调用能力 | 自动切 JSON 计划模式 | 全功能 |
| 无结构化输出 | 只读建议模式（不产生命令） | 全功能 |
| 计划校验失败 | 定位到命令/部件 | 全功能 |
| 版本冲突 | 提示"重新生成"（不自动重试） | 全功能 |
| SimpleCADAPI 不可用 | 按钮禁用 + 安装指引 | 全功能 |
