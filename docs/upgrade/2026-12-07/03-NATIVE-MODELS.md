# 03 · 原生结构化输出、推理档位与计量任务书

> 日期：2026-12-07。基线：`86d4479`。上游：`00-INTEGRATION.md` 与 `docs/MULTIAGENT_LOW_ALTITUDE_RESEARCH.md`。
>
> 状态：**已实施并通过离线协议测试及本地确定性贯线验收**。未调用真实 Step 科研 API；五档原样发送、严格 Schema、缓存 token、请求模型与实际响应模型均已覆盖。最终证据见 `05-INTEGRATION-REPORT.md`。

## 1. 当前情况

- 桌面主进程 `apps/desktop/src/main/ai/service.ts` 使用的是 `packages/ai/src/client/model-client.ts` 经 `packages/ai/src/index.ts` 导出的 OpenAI 兼容客户端。
- 基线客户端在 JSON Schema 请求中固定发送 `strict:false`；`ProviderParams.reasoningEffort` 只有 `none/low/high/max`，未覆盖 Step 5 的 `low/medium/high/xhigh/max` 五档。
- 基线结果只保留 prompt／completion tokens，尚未完整保留 cached tokens；响应模型 ID 也需要与请求模型 ID 区分。
- `packages/ai/src/provider/model-client.ts` 是另一套旧路径，不是上述桌面组合的当前入口。本任务不得同时改两套来制造“都已适配”的假象。
- 现有客户端通过注入 fetch／时钟／计时器测试，且有无密钥泄漏、错误分类、超时和重试测试；新增能力必须沿用这些边界。

## 2. 目标与非目标

### 目标

1. 让 `json_schema.strict` 由请求显式值或 provider 能力决定，Step 5 可发送 `strict:true`，旧 provider 不被全局静默改变。
2. 补齐 `medium/xhigh`，保证五档原样传递；保留既有 `none/null` 兼容语义，但不声称 Step 5 支持 `none`。
3. 对不支持档位保留真实错误，或使用显式、可观察的能力降级；不得把 `xhigh` 偷换成 `high` 后仍宣称 xhigh。
4. 记录请求模型、响应实际模型 ID、实际发送的推理档位，以及输入／输出／缓存 token；缺字段用 null，不猜数。
5. 保持现有脱敏、取消、超时、重试、流式解析和零运行时依赖约束。

### 非目标

- 不为 Step 5 新建独立 SDK、harness、UI 工作台或跨会话存储。
- 不自动开通科研权益、不保存账号额度、不进行大批量真实模型实验。
- 不因 Schema 合法就宣称设计、物理或求解结论正确。
- 不修改旧 `provider/model-client.ts`，不重写当前模型服务编排。

## 3. 输入与输出

### 输入

- 当前 `ProviderProfile`、`ChatRequest`、`ChatCompletionResult` 与 `ProviderCapabilities`。
- Step 5 请求 fixture、旧 provider 不支持能力时的脱敏错误 fixture、含／不含 cached tokens 的响应 fixture。
- 现有 `createScriptedFetch`、假时钟和 logger；真实账号仅用于用户另行授权的小规模冒烟。

### 输出

- 当前客户端、类型和 provider 能力适配的最小修改。
- 新测试 `packages/ai/tests/native-models.test.ts`，以及对既有测试 fixture 的必要兼容性更新。
- 给集成人的 UI／IPC／harness 贯线和真实冒烟清单。
- 实际请求形态、响应计量和错误诊断测试证据；未联网验证时明确写明。

## 4. 文件边界

| 范围 | 文件 |
|---|---|
| 允许修改 | `packages/ai/src/types.ts` |
| 允许修改 | `packages/ai/src/client/model-client.ts` |
| 允许修改 | `packages/ai/src/providers/provider-profile.ts` |
| 条件允许修改 | `packages/ai/src/providers/capabilities.ts`，仅限能力校验／显式降级确实需要时 |
| 允许新增 | `packages/ai/tests/native-models.test.ts` |
| 条件允许修改 | `packages/ai/tests/helpers.ts`、`model-client.test.ts`、`providers.test.ts`，只同步公共类型与 fixture，不删除原覆盖 |
| 禁止修改 | `packages/ai/src/provider/**` 旧客户端路径 |
| 禁止修改 | `packages/ui/**`、renderer bridge、preload／IPC、主进程组合根、会话／咨询存储 |
| 集成人负责 | `ai-service.ts` 的事件投影，以及 `main-module.ts`、`ipc-handlers.ts`、`sessions.ts`、UI 类型与档位选项的贯线 |

若为避免破坏性变更需要增加独立 provider policy 文件，必须先与集成人锁定路径和导出；不得绕过 `@fastlda/ai` 公共入口形成暗中分叉。

## 5. 接口契约

### 5.1 推理类型

建议抽出唯一类型，供 provider、harness 和 UI 集成引用：

```ts
type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

interface ProviderParams {
  // 保留既有字段
  reasoningEffort: ReasoningEffort | null
}
```

- Step 5 的可声明五档为 `low/medium/high/xhigh/max`；`none` 只用于保留旧 provider 的关闭思考语义。
- `null` 表示本次不覆盖 provider 默认；不得变成字符串 `"null"`。
- 请求体只在最终 effort 非 null 时发送 `reasoning_effort` 和对应 `thinking`；`none` 继续使用既有 disabled 行为，其余档位 enabled。
- 五档必须逐字出现在 wire body 中。禁止 `medium→low`、`xhigh→high` 等隐式映射。
- provider 能力可用显式支持集合表示，例如 `reasoningEfforts: ReasoningEffort[] | 'unverified'`。`unverified` 时可原样试发并保留真实错误；已知不支持时应在发送前返回可诊断的 `AI_E_CAPABILITY_MISSING`，或执行调用方明确选择且会记入结果的降级。
- 默认不自动降级。若后续增加降级，必须同时记录 `requestedReasoningEffort`、`effectiveReasoningEffort` 和 `degraded:true`；UI 不得仍显示原档位已生效。

### 5.2 严格 Schema

最小请求扩展：

```ts
interface ChatRequest {
  // 保留既有字段
  responseFormat?: {
    name: string
    schema: Record<string, unknown>
    strict?: boolean
  }
}
```

provider 可增加独立三态能力 `jsonSchemaStrict: 'verified' | 'unsupported' | 'unverified'`，不要把“支持 JSON Schema”等同于“支持 strict”。解析顺序固定为：

1. `responseFormat.strict` 为 boolean 时，以请求显式值为准。
2. 未显式给出且 provider `jsonSchemaStrict==='verified'` 时发送 `strict:true`。
3. 其他情况保持兼容默认 `strict:false`；已知 unsupported 却显式要求 true 时，返回能力错误，不静默改 false。
4. `response_format` 的其余结构不变；本地 Schema 校验、计划校验和 CommandBus 权限仍继续执行。

集成人需要为 Step 5 配置／请求显式提供 strict 能力，并将该选择贯通到 `ai-service.ts` 的 `responseFormat` 调用。只让客户端“支持 strict 字段”但没有实际调用方开启，不算 Step 5 集成完成。

### 5.3 响应模型与 token 计量

建议结果契约：

```ts
interface TokenUsage {
  promptTokens: number | null
  completionTokens: number | null
  cachedTokens: number | null
}

interface ChatCompletionResult {
  // 保留 content/toolCalls/finishReason/status/latencyMs 等字段
  requestedModel: string
  model: string | null       // 仅取响应 model；缺失时为 null
  usage: TokenUsage
  requestShape: {
    sentTools: boolean
    sentToolChoice: ToolChoiceSupport
    sentJsonSchema: boolean
    sentJsonSchemaStrict: boolean
    sentImage: boolean
    sentReasoningEffort: ReasoningEffort | null
  }
}
```

- `requestedModel` 来自 profile；`model` 只来自服务端响应。响应缺失 model 时可显示请求模型，但必须标注“请求值”，不能冒充服务端实际值。
- cached tokens 按已核实的兼容响应字段解析，例如 `usage.prompt_tokens_details.cached_tokens`；其他字段名必须有真实／官方 fixture 后再支持。缺失、非有限数或负数一律归一为 null。
- cached tokens 不重复计入 promptTokens，不用 `promptTokens-completionTokens` 猜算；无缓存时只有服务明确返回 0 才记录 0。
- 日志和 `model.completed` 事件至少保留 requestedModel、响应 model、sentReasoningEffort、promptTokens、completionTokens、cachedTokens。科研额度和实际权益不在代码中写死。
- 不记录 Authorization、apiKey、完整 prompt／response、原始科研数据或绝对路径；错误摘要继续脱敏和截断。
- `requestShape` 描述“实际发出”，不是“模型内部一定使用”；界面和报告应使用这一准确措辞。

### 5.4 兼容与错误

- 旧 provider 配置读取时获得安全默认值；新增能力字段不得令已有合法配置全部失效。若修改持久 schema，必须有明确归一化／迁移测试。
- 不支持的 strict／reasoning 字段返回真实、可定位错误，重试策略不得把稳定的 400 能力错误反复发送。
- 429、超时、取消、流式、tool_choice 和密钥脱敏的既有行为不得回归。
- `packages/ai` 继续不 import Electron／React／Node／DOM，保持零运行时依赖。

## 6. 实施顺序

1. 先用脚本化 fetch 固化 strict 决策表和五档 wire body，再改实现。
2. 扩展 provider 校验与默认值，覆盖旧配置读取和显式不支持。
3. 扩展响应模型与 usage 解析，再接入日志／事件投影。
4. 跑现有模型、provider、流式、service 测试，检查所有 fixture 的真实请求断言。
5. 由集成人贯通 UI／IPC 的 `medium/xhigh` 和 Step 5 strict 选择。
6. 仅在用户授权且账号可用时做最小真实冒烟；记录请求 ID、响应模型和 usage，不记录密钥或大段原文。

## 7. 测试与验收

### 独立自动化测试

- strict：显式 true／false 优先；provider verified 默认 true；unverified 兼容 false；unsupported+显式 true 可诊断且不改写。
- 推理：`low/medium/high/xhigh/max` 五档逐字发送；`none` 保持 disabled；`null` 不发送覆盖字段。
- 已知不支持某档时不发请求或显式降级，绝不发送另一档却记录原档。
- 未验证旧 provider 返回 400／422 时保留真实能力／参数错误，且不进行无意义重试。
- usage：完整缓存字段、缺字段、null、0、异常类型；输入／输出／缓存值互不猜算。
- 响应 model 与请求 model 不同则分别记录；响应缺 model 时 `model=null`，不得伪装实际 ID。
- 日志包含所需计量且不含密钥 canary、prompt 正文、响应正文和绝对路径。
- 现有重试、超时、取消、流式、tool_calls 与 provider 测试全部保留并通过。

建议命令：

```bash
pnpm exec vitest run packages/ai/tests/native-models.test.ts packages/ai/tests/model-client.test.ts packages/ai/tests/providers.test.ts packages/ai/tests/streaming.test.ts packages/ai/tests/service-and-tools.test.ts
pnpm typecheck
```

### 集成验收

1. 从 UI 选择五档，经 renderer／preload／主进程到 wire body 均保持原值；会话恢复后值不丢失、不变成其他档。
2. Step 5 的 JSON Schema 请求实际发送 `json_schema.strict:true`；其他 provider 的请求按各自显式配置，未被全局修改。
3. 一次真实响应可看到请求模型、响应实际模型、实际发送档位和三类 token；缺字段有明确未知状态。
4. 旧服务拒绝新字段时，界面显示可诊断错误／真实降级，不能显示“同档成功”。
5. 结构化结果仍经本地 Schema／计划／命令校验，模型不能借此直接接受设计候选。
6. 集成人执行全量 TypeScript、Python、纯度、边界、许可和 Electron 构建。真实账号未冒烟时必须标记“仅离线协议验收”。

## 8. 交接物

- 当前客户端与 provider 能力修改、公共类型导出、独立测试。
- strict 决策表、推理支持集合和 token 字段来源说明。
- UI／IPC／ai-service 贯线清单及真实请求样例的脱敏摘要。
- 测试命令与结果；真实模型冒烟单列账号环境、模型 ID、档位和结果，不附密钥。
- 未支持 provider、未验证字段和任何显式降级行为。

## 9. 常见坑

- 修改了旧 `provider/model-client.ts`，却没有改桌面实际使用的 `client/model-client.ts`。
- 全局把 strict 改为 true，导致所有本地／旧 provider 行为被暗改。
- 只补 TypeScript 字符串联合，IPC 白名单或 UI select 仍过滤 `medium/xhigh`。
- 把不支持的 xhigh 映射为 high，却继续记录 xhigh 已生效。
- 把 profile.model 当作响应实际模型，或把缺失 cached tokens 当成 0。
- 日志记录完整请求／响应、科研额度、密钥或本地路径。
- 为通过测试删除既有错误、脱敏、流式或重试用例。
- 将“Schema 解析成功”写成“工程结论已验证”；二者验收完全不同。
- 并行修改共享入口时覆盖他人工作；交接前必须重新核对实际文件和测试。
