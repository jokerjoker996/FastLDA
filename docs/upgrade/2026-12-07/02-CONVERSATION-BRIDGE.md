# 02 · 跨会话咨询记录与幂等桥任务书

> 日期：2026-12-07。基线：`86d4479`。上游：`00-INTEGRATION.md`。
>
> 状态：**已实施并完成专项及真实窗口验收**。除独立记录模块外，集成人已新增 `conversation-runtime.ts` 接入真实 `AiService.runTurn`、可信来源、目标历史与工具审批。最终证据见 `05-INTEGRATION-REPORT.md`。

## 1. 当前情况

- 现有 `subagents.ts` 支持角色工具隔离、审批、取消和有界留言，但留言主要在子任务启动时注入，不等于跨独立会话的正式咨询记录。
- 现有 `sessions.ts` 能原子保存、列出和恢复会话正文，但没有咨询 correlationId、双方共享状态或答复幂等语义。
- 当前子任务有每会话 32 个、并发 4 个、留言 80 条等资源边界。新模块可以借鉴这些边界，但不得把咨询状态继续塞入内存 Map 后宣称可重启恢复。
- 目标行为：会话 A 向会话 B 发起有界咨询，双方看到同一记录；B 的真实答复返回 A；取消、失败、刷新和重启均有明确状态，不重复运行模型。

## 2. 目标与非目标

### 目标

1. 新增 `conversation-bridge.ts`，提供校验、原子持久化、双方查询、状态机、并发／深度限制、取消传播和幂等完成。
2. 将模型执行作为注入端口，保持本模块可用假 runner 做纯逻辑和文件测试。
3. 为集成人提供清晰的组合根、IPC 和工作台投影接口。
4. 保证默认上下文最小化：不读取或发送完整设计、密钥、原始科研数据和本地绝对路径。

### 非目标

- 不实现无限群聊、自动持续重规划或无限转发链。
- 不修改 UI、AI service、设计文档命令和现有子智能体角色策略。
- 不在本模块复制一套审批、工具白名单、模型客户端或速率限制器；由集成人在调用链复用现有能力。
- 不把“已写记录”当成“模型已回答”，不把重启后的中断运行当成成功。

## 3. 输入与输出

### 输入

- 可信主进程调用上下文：当前 sessionId、aiRunId、mode、父取消信号及受信任的转发深度。
- 模型工具可见参数：目标 sessionId、问题；任何额外上下文必须显式、有界并视为不可信数据。
- 注入的 `runConsult` 执行器，由集成人连接到现有 `AiService.runTurn`、审批、工具白名单、取消和限流链路。
- 应用数据目录、时钟和 ID 生成器；测试全部使用临时目录与固定替身。

### 输出

- `apps/desktop/src/main/ai/harness/conversation-bridge.ts`。
- `tests/unit/conversation-bridge.test.ts`。
- 状态迁移、错误码、事件载荷和集成接线说明。
- 真实测试结果；未进行真实模型或真实窗口验证时明确标注。

## 4. 文件边界

| 范围 | 文件 |
|---|---|
| 允许新增 | `apps/desktop/src/main/ai/harness/conversation-bridge.ts` |
| 允许新增 | `tests/unit/conversation-bridge.test.ts` |
| 禁止修改 | `packages/ui/**`、renderer bridge、preload、全部 React 组件 |
| 禁止修改 | `packages/ai/src/session/ai-service.ts`、模型客户端、provider 文件 |
| 禁止修改 | `subagents.ts`、`sessions.ts`、设计文档、CommandBus、求解器 |
| 集成人负责 | `runtime.ts`、`main-module.ts`、IPC 通道／preload、renderer bridge、`EditorStore` 与工作台展示 |

如果实现确实需要共享类型，优先从本模块导出纯 TypeScript 类型供集成人引用；不得为图方便把主进程 Node API 泄露到 UI 包。

## 5. 接口契约

### 5.1 持久记录

字段与总任务书保持一致：

```ts
interface ConversationConsultRecord {
  schema: 'fastlda.conversation-consult/v1'
  id: string                 // 同时是 correlationId
  fromSessionId: string
  toSessionId: string
  query: string
  status: 'pending' | 'running' | 'answered' | 'failed' | 'cancelled'
  response: string | null
  error: string | null
  depth: number              // 初始 0，最大 2
  createdAtMs: number
  updatedAtMs: number
}
```

约束：

- `id` 由主进程生成，建议使用可安全作为文件名的 `consult_<id>`；不得接受模型提供的源会话、完成状态或伪造答复。
- 一个咨询只有一份规范记录，以 id 寻址；源和目标通过参与者索引／过滤读取同一记录，不维护两份可独立修改的答复。
- `createdAtMs` 创建后不变；每次真实状态迁移更新 `updatedAtMs`。重复读取或重复完成不得无意义刷新时间。
- `response/error` 按状态归一化：`answered` 必须有非空 response 且 error 为 null；`failed/cancelled` 的 response 为 null；pending/running 两者均为 null。
- query、response、error 必须 trim／截断并设置上限。建议 query 4,000 字符、response 32,000 字符、error 1,000 字符；超出应拒绝或显式截断，策略须固定并测试。
- 存储采用纯 JSON、原子写入、文件权限与现有会话存储一致；拒绝路径穿越、非法 schema、非法状态组合和超大记录。

### 5.2 建议模块端口

名称可在集成前做一次统一调整，但语义不得削弱：

```ts
interface ConsultCaller {
  fromSessionId: string       // 来自可信 HarnessToolContext／主进程，不来自工具 args
  aiRunId: string
  mode: 'plan' | 'approval' | 'auto' | 'develop'
  depth?: number              // 由受信任的父咨询链传递，默认 0
  signal?: AbortSignal
}

interface ConsultInput {
  toSessionId: string
  query: string               // 调用方明确提供、自包含且有界的问题／上下文
}

interface RunConsultInput {
  record: ConversationConsultRecord
  caller: ConsultCaller
  signal: AbortSignal
}

interface ConversationBridgeOptions {
  appDataDir: string
  runConsult(input: RunConsultInput): Promise<string>
  now?(): number
  newId?(): string
  maxConcurrentPerSession?: number // 默认 2
  maxConcurrentTotal?: number      // 默认 4
  emit?(record: ConversationConsultRecord): void
}

interface ConversationBridge {
  request(input: ConsultInput, caller: ConsultCaller): Promise<ConversationConsultRecord>
  get(id: string, participantSessionId: string): Promise<ConversationConsultRecord | null>
  list(participantSessionId: string): Promise<ConversationConsultRecord[]>
  cancel(id: string, participantSessionId: string): Promise<ConversationConsultRecord | null>
  settled(id: string): Promise<ConversationConsultRecord | null> // 测试及内部等待
  dispose(): void
}
```

`v1` 不暗含隐藏的设计上下文字段。若后续确需结构化上下文，应升级 schema、定义大小和脱敏规则；不能临时把完整设计拼入 query。

### 5.3 状态机与幂等

```text
创建并落盘 pending → running → answered
                         ├────→ failed
pending/running ─────────┴────→ cancelled
```

- 必须先在源和目标可查询的持久存储中建立 pending，再启动 runner；随后持久化 running。
- 同一 id 的完成、失败、取消通过每 id 串行化／原子比较处理。第一个有效终态获胜。
- 已为 `answered` 的记录再次完成，返回原记录；不调用模型、不追加历史、不改变 response。不同答复也不能覆盖首个有效答复。
- `failed/cancelled` 为终态；重试必须新建咨询 id，并可在新 query 中引用旧 correlationId。旧记录保持可追溯。
- 重复取消和重复失败处理不得抛出假成功或重复发事件；返回当前记录。
- runner 返回后若信号已取消，不得写入 answered。
- `request` 可在 pending 落盘后返回；`settled` 只等待本进程已有的 Promise，不得触发重新运行。

### 5.4 深度、并发和取消

- A→B 初始记录 depth=0；处理 depth=d 的会话再次咨询时，新记录 depth=d+1；0、1、2 合法，3 及以上拒绝。
- depth 只能由宿主从父记录传递。工具 args 中的 depth 一律忽略或拒绝，不能由模型降低深度绕过限制。
- 默认每个源会话最多 2 个活动外发咨询、全局最多 4 个；达到上限以稳定错误码拒绝，不建立无界等待队列。
- 父 signal 取消必须 abort 对应子 controller，并持久化 cancelled；监听器在结束后移除。
- `dispose()` 取消本进程全部活动咨询，清理 listener 和 Promise 引用，但不删除历史记录。

### 5.5 重启与权限

- 重启后已落盘记录可按双方 sessionId 读取，answered 记录不重新执行。
- 上次进程遗留的 pending/running 不得自动重跑。默认恢复策略是标记 `failed`，error 使用稳定的 `E_CONSULT_INTERRUPTED`；必须可读、可诊断。若以后支持真正恢复，另升契约并保证副作用幂等。
- 集成人将 `runConsult` 接到目标会话的 `runTurn`，传递目标 sessionId、同一权限模式、允许工具集和 signal。目标工具仍逐项审批，模型不能批准自己。
- 发起咨询的模型工具不得包含 `fromSessionId/fromAgentId/status/response` 等可伪造字段。查询接口也必须校验参与者身份，不能凭 id 读取任意会话咨询。
- 速率限制应在现有模型／工具调用链执行；若当前没有可用限流入口，交接为集成阻塞项，不得声称已有限流。

### 5.6 事件与 IPC 交接

- 每次真实迁移在落盘后 emit 完整记录投影，事件至少携带 id（correlationId）、fromSessionId、toSessionId、status、updatedAtMs。
- IPC 只暴露 request/get/list/cancel；complete/fail 只能由主进程内部 runner 调用，绝不暴露给 renderer 或模型工具。
- 源会话和目标会话接收同一 id 的投影；UI 不根据本地猜测修改状态。
- 建议错误码：`E_CONSULT_ID`、`E_CONSULT_NOT_FOUND`、`E_CONSULT_FORBIDDEN`、`E_CONSULT_QUERY`、`E_CONSULT_DEPTH`、`E_CONSULT_CONCURRENCY`、`E_CONSULT_INTERRUPTED`。保留底层已脱敏模型错误，不吞成 answered。

## 6. 测试与验收

### 独立自动化测试

全部使用临时目录、固定时钟／ID 和假 runner，不访问真实模型：

1. 创建、双方 get/list、非参与者拒绝、非法 id／路径穿越、损坏 JSON、超大输入。
2. pending→running→answered 的落盘次序；重新创建 bridge 后请求与答复仍在。
3. 同一 id 顺序及并发完成多次，runner 和答复写入只生效一次，返回同一首条记录。
4. 重复事件、重复取消、失败后重复完成、取消后 runner 晚到答复均不能覆盖终态。
5. 父取消传播到假 runner 的 AbortSignal；监听器和活动 Map 最终清理。
6. 深度 0／1／2 接受，3 拒绝；模型伪造 fromSessionId/depth/response 不进入执行。
7. 每会话及全局并发上限；拒绝后不产生隐藏队列和额外模型调用。
8. runner 抛错、超时或返回空答复时状态为 failed，不写成 answered。
9. 重启遗留 pending/running 按约定标记 interrupted，且模型调用次数不增加。
10. 日志／事件不含密钥、完整设计或本地绝对路径；runner 收到的文本仅为显式有界输入。

建议命令：

```bash
pnpm exec vitest run tests/unit/conversation-bridge.test.ts tests/unit/subagents.test.ts tests/unit/session-checkpoint.test.ts
pnpm typecheck
```

### 集成验收

1. 真实窗口中 A→B 发起咨询，B 使用真实目标 sessionId 运行；A/B 显示同一 correlationId 与相同状态迁移。
2. B 答复后 A 只收到一次结果；重复点击、重复事件和刷新不会再次运行模型或重复写对话历史。
3. A 取消正在进行的咨询，B 的模型／工具链收到取消；刷新后仍为 cancelled。
4. 进程重启后 answered 可恢复，中断运行不误报完成；双方访问控制仍有效。
5. 目标会话工具白名单、审批、取消和速率限制真实生效；设计写操作仍只走 CommandBus。
6. 集成人执行全量测试、类型、纯度、边界、许可及 Electron 构建；本模块单测通过不是完整验收。

## 7. 交接物

- 新 bridge 与独立测试。
- 持久目录／schema、状态机、错误码和事件字段说明。
- `runConsult` 接线示例及主进程／IPC／UI 集成清单。
- 假 runner 调用次数、取消和重启测试证据；真实模型／窗口验证另列，不能混写。
- 未解决问题，尤其是现有限流入口、跨进程锁是否由宿主保证、旧中断记录的恢复策略。

## 8. 常见坑

- 源、目标各写一份可变的 response，刷新后状态分叉。
- 只在内存 Map 标 answered，重启后再次执行同一模型请求。
- 先运行模型再创建记录，崩溃时无法追踪 correlationId。
- 把 fromSessionId、depth 或完成答复放进模型可编辑参数。
- 用 `finally` 把取消或异常覆盖成成功；晚到 Promise 也可能覆盖 cancelled。
- 恢复时自动重跑所有 running，造成重复审批、工具副作用或历史消息。
- 为“方便上下文”默认附完整设计、附件正文、密钥或绝对路径。
- 在本模块新增第二套权限系统；bridge 负责协调与记录，宿主负责真实授权。
- 无界重试、无界待办队列或超过 depth=2 的转发链。
