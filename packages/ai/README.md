# `@fastlda/ai` — AI 接入层

依据 `FastLDA开发工具/fastlda/research/04-AI接入.md`（本领域）与 `01-核心契约.md`（命令系统）实现。

**三条红线（脚本门禁 + 单元测试双重保证）**

1. **不绕过统一命令系统**：AI 只产出 `fastlda.command/v1` 命令，唯一写路径是
   `design.preview_commands` → 计划校验 → `CommandGatewayPort.preview`；提交只能由用户点击触发
   （`acceptPreview` 必须带 `confirmedByUser: true`）。没有任何"AI 直接改文档"的出口。
2. **密钥不进日志、不进渲染进程**：明文只经 `SecretManager.set/use` 在调用栈内存在；
   配置表里只有 `secretRef`；IPC 只回 `hasSecret: boolean`；日志器按白名单字段落盘并兜底脱敏。
3. **零环境全局**：本包不 import `electron` / `react` / `three` / `node:*` / DOM，
   不读 `process` / `Date.now` / `Math.random` / `fetch` / `setTimeout`，全部由宿主注入 port。

## 模块地图

| 模块 | 职责 | 关键导出 |
|---|---|---|
| `types.ts` | 跨模块纯类型：命令信封、预览会话、上下文、端口 | `DesignCommand`、`CommandGatewayPort`、`AiContext`、`DesignLookupPort` |
| `errors.ts` | AI 传输层错误码 + HTTP/网络分类（内核码原样透传） | `AiError`、`classifyHttpStatus`、`classifyNetworkFailure`、`transportErrorHint` |
| `redact/redactor.ts` | 脱敏唯一实现（模式 + 深脱敏 + canary 扫描） | `createRedactor`、`redactText`、`redactValue` |
| `logging/redact.ts` | 脱敏**政策**：日志截断、配置结构检查、诊断包扫描 | `assertNoSecretFields`、`scanDiagnosticsBundle` |
| `log/safe-logger.ts` | 白名单字段日志器（原文类字段直接丢弃） | `createSafeLogger` |
| `commands/command-catalog.ts` | 01 §6.2 的 20 行 = **23 个注册表键**（AI 白名单唯一真相） | `COMMAND_KEYS_V1`、`createDefaultCommandCatalog` |
| `providers/provider-profile.ts` | `ProviderProfile` 规范化/校验/预设/DTO | `createProviderProfile`、`canonicalizeBaseUrl`、`toProviderDto` |
| `providers/provider-store.ts` | 应用级配置读写（无密钥、原子写、损坏降级） | `createProviderStore` |
| `providers/capabilities.ts` | 三态能力矩阵与失败学习 → 生成通道 | `decideGenerationMode`、`degradeFromError` |
| `secrets/secret-manager.ts` | 密钥管理（**仅异步后端**，不可用即拒绝落盘） | `createSecretManager` |
| `client/model-client.ts` | OpenAI 兼容薄适配器（超时/取消/重试 1 次/错误分类） | `createModelClient` |
| `context/context-builder.ts` | `fastlda.ai-context/v1`：焦点裁剪、参数白名单、注入防护、体积上限 | `buildAiContext`、`sanitizeUserText` |
| `plan/plan-parser.ts` | 计划解析（工具通道 / JSON 通道）与规范化 | `normalizePlan`、`parsePlanFromText`、`PLAN_JSON_SCHEMA` |
| `plan/plan-validator.ts` | 六步校验（schema/命名空间/引用/单位/范围/权限） | `validatePlan`、`ParamRangePort` |
| `tools/tool-registry.ts` | AI 可见工具 + 权限位（R0/W1/W2/W3/W4） | `createToolRegistry` |
| `session/ai-service.ts` | 回合编排：上下文 → 模型 → 计划 → 预览；接受/拒绝 | `createAiService`、`createAiPolicy` |
| `simplecad/*` | SimpleCADAPI 协议与独立适配器（不碰进程/文件） | `createScadAdapter`、`buildAssetReplaceCommand`、`filteredChildEnv` |

## 宿主（主进程）需要提供什么

```ts
// 命令系统（packages/core 的 CommandBus）
export interface CommandGatewayPort {
  preview(commands: DesignCommand[], opts: { source: 'ai'; baseRevision: number; label?: string }): PreviewSessionLike | Promise<PreviewSessionLike>
  applyPreview(previewId: string, expectedRevision: number): CommandResultLike | Promise<CommandResultLike>
  rejectPreview(previewId: string): void | Promise<void>
}

// 只读设计快照
export interface DesignLookupPort {
  getRevision(): number
  getComponent(id): ContextComponent | null
  listComponents(): ContextComponent[]
  getRelation(id): ContextRelation | null
  listRelations(): ContextRelation[]
  getLink(id): ContextLink | null
  listAvailableRules(): AvailableRule[]
  getSelection(): string[]
  validate(scope?): CommandWarningLike[]
}
```

其余 port：`ClockPort`、`TimerPort`、`FetchLike`、`AbortFactoryPort`、`IdFactoryPort`、
`ConfigFilePort`、`SecretFilePort`、`SecretBackendPort`、`ScadRunnerPort`、`ScadInspectPort`。
主进程实现见 `apps/desktop/src/main/ai/`。

## 与其它领域的边界

- **核心契约（01）**：命令 `type` 只认 `COMMAND_KEYS_V1`；`design.*` 是工具名，出现即 `E_UNKNOWN_COMMAND`；
  `previewId` 不是命令字段；冲突后 AI **不**自行改 `baseRevision`。
- **界面交互（03）**：主进程 IPC 通道 `fastlda:ai/{list-providers,save-provider,update-provider,
  delete-provider,set-default-provider,get-provider,test-connection,run-turn,accept-preview,
  reject-preview,get-status,clear-secrets,scad-probe}`；渲染进程只见 `hasSecret` 布尔值。
- **交换校验（05）**：`ScadInspectPort` 复用同一套单位/包围盒/锚点检查器，AI 不自建量纲规则。
- **工程交付（06）**：本包 `dependencies: {}`、`lib: ["ES2022"]`、`types: []`；
  真实实现里的网络/时钟/文件全部在主进程。

## 测试

```bash
pnpm --filter @fastlda/ai test        # vitest，node 环境
pnpm --filter @fastlda/ai typecheck   # tsc -p tsconfig.json（lib 只有 ES2022，无 node 全局）
```

覆盖的验收点：A1/A2/A3/A4（无配置、密钥不泄漏、图像默认关闭）、A6–A9（四类连接错误）、
A12/A13/A26（引用/范围/命名空间拦截）、A14–A17/A28/A29/A30（预览单事务、冲突不重试、不重发命令）、
A20–A23（SimpleCADAPI 可用性、超时、离线降级）。
