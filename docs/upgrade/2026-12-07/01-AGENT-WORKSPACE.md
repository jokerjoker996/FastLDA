# 01 · Agent 全页会话工作台任务书

> 日期：2026-12-07。基线：`86d4479`。上游：`00-INTEGRATION.md`。
>
> 状态：**已实施，已做真实 Electron 窗口验收**。当前实现与最终证据见 `05-INTEGRATION-REPORT.md`；下文保留任务拆分时的基线和约束，供后续变更追溯。

## 1. 当前情况

- 当前 `packages/ui/src/components/AiPanel.tsx` 已包含对话、模式、审批、计划、附件、设计候选和子智能体入口；它是本任务必须复用的会话主体。
- 当前会话列表位于 `AiSettings`，只支持列表和打开。`AiSessionSummary` 基线字段为 `id/title/updatedAtMs/messageCount`，搜索、置顶、分组、重命名、删除及全页工作台尚未形成完整工作流。
- `EditorStore` 已持有当前会话、运行事件、审批、预览、附件、检查点和子智能体状态；正式设计仍由唯一 CommandBus 写路径管理。
- 基线 `AppShell` 只在右侧栏渲染 `<AiPanel />`。本任务新增全页呈现，但不新建应用、store、设计文档或模型运行器。

## 2. 目标与非目标

### 目标

1. 新增全页 `AgentWorkspace`，形成“会话与任务 / 当前 Agent 会话 / 证据与产物”三栏布局。
2. 支持会话搜索、新建、打开、置顶、分组、重命名、删除；保留原有边栏模式。
3. 工作台中央直接复用同一个 `AiPanel`，右侧组织现有计划、工具活动、附件、检查点、子任务及跨会话咨询状态。
4. 边栏与全页切换只改变呈现，不打断运行、不清空对话、不拒绝待审预览、不伪造完成状态。
5. 主界面保持克制；高级解释进入帮助或说明菜单，不增加常驻教学文案和模板卡堆叠。

### 非目标

- 不实现会话文件存储、preload／IPC、主进程咨询逻辑或模型客户端。
- 不重写 `AiPanel`、`EditorStore`、`AppShell`；这些共享文件的接入由集成人完成。
- 不新增第二套设计预览、接受、撤销或项目保存路径。
- 不在本模块实现 `04-FRONTIER-RUNTIME.md` 的任务图和产物账本。

## 3. 输入与输出

### 输入

- 现有 `EditorStore` 快照与方法，以及 `AiPort` 已提供的会话、审批、附件、检查点和子智能体能力。
- 集成人补齐的会话元数据与管理操作、跨会话咨询只读投影。
- `00-INTEGRATION.md` 的 UI 状态、`AiPanel` 呈现属性和全局安全约束。

### 输出

- `packages/ui/src/components/AgentWorkspace.tsx`。
- 独立测试 `packages/ui/test/agent-workspace.test.tsx`；如 DOM 测试确需调整配置，先交集成人处理，不自行扩大依赖。
- 给集成人的 props、所需 store／port 方法、测试记录和未完成事项清单。

## 4. 文件边界

| 范围 | 文件 |
|---|---|
| 允许新增 | `packages/ui/src/components/AgentWorkspace.tsx` |
| 允许新增 | `packages/ui/test/agent-workspace.test.tsx` |
| 禁止修改 | `apps/desktop/src/main/**`、`apps/desktop/src/preload/**`、模型客户端、`sessions.ts`、`conversation-bridge.ts` |
| 禁止直接修改 | `packages/ui/src/components/AiPanel.tsx`、`AppShell.tsx`、`packages/ui/src/session/store.ts`、`packages/ui/src/ports.ts`；由集成人统一接入 |
| 禁止修改 | CommandBus、设计文档、项目格式、求解器及无关 UI |

若共享接口尚未落地，组件应通过明确、可模拟的端口等待集成，不得用本地临时文件、直接 `fetch` 或 `window` 任意调用绕过。

## 5. 接口契约

### 5.1 固定共享契约

```ts
// packages/ui/src/session/store.ts，由集成人修改
interface PanelState {
  // 保留既有字段
  agentWorkspaceOpen: boolean // 默认 false
}

// packages/ui/src/components/AiPanel.tsx，由集成人修改
interface AiPanelProps {
  presentation?: 'sidebar' | 'workspace' // 默认 sidebar
}
```

- `AgentWorkspace` 中央使用 `<AiPanel presentation="workspace" />`，不得复制其对话和审批实现。
- “返回设计”只执行 `store.setPanels({ agentWorkspaceOpen: false })`；不得调用 `clearAiConversation()`、`cancelAi()`、`rejectAiPreview()` 或审批拒绝。
- 边栏仍使用 `<AiPanel />` 或显式 `presentation="sidebar"`。两种呈现读取同一个 `store.snap.ai`。
- 条件渲染导致组件重挂载时，不得再次恢复“最新会话”覆盖用户当前选择，也不得把 `busy/running` 改成完成。

### 5.2 会话元数据与操作语义

现有摘要类型需要由集成人做向后兼容扩展，建议最小形态：

```ts
interface AiSessionSummary {
  id: string
  title: string
  updatedAtMs: number
  messageCount: number
  pinned?: boolean       // 缺省 false
  group?: string | null  // 缺省 null，即“未分组”
}
```

工作台需要以下操作语义；优先扩展现有 `EditorStore`／`AiPort`，不要在组件内另建存储：

| 操作 | 必须满足的语义 |
|---|---|
| 新建 | 先确保当前会话保存请求已发出；生成新 sessionId；当前有运行或待审批时须先明确取消／处理，不得静默伪造结束 |
| 打开 | 复用 `loadAiSession(id)`；加载失败保留当前会话并显示错误；不得先清空再加载 |
| 重命名 | 标题 trim 后非空、最长 100 字符；只改目标会话，不改首条用户消息 |
| 置顶／分组 | 元数据持久化；排序为置顶优先，其次 `updatedAtMs` 倒序，再以 id 稳定打破并列 |
| 删除 | 明确确认；只删除目标会话；删除当前会话后打开有效邻项或建立空会话，不留下指向已删除 id 的假状态 |
| 刷新列表 | 保留当前 `sessionId`；其他会话的更新不得覆盖当前对话、运行和审批 |

搜索只过滤标题、分组等已加载摘要，默认不读取所有会话正文。过滤与分组是纯 UI 投影，不回写会话，不改变 `updatedAtMs`。

### 5.3 工作台内容投影

- 左栏：搜索、新建、分组、会话列表及关键任务状态；操作按钮有可访问名称。
- 中央：同一个 `AiPanel`，包括输入、模式、对话、审批和候选预览。
- 右栏：按当前会话展示 `currentPlan`、`activities`、`attachments`、`checkpoints`、`agents`；咨询记录以 `conversation-consult/v1` 的同一 `id` 关联源与目标会话。
- 跨会话咨询的发起参数只包含目标会话、问题和调用方明确给出的有界上下文。模型参数不得决定 `fromSessionId`；默认不附完整设计。
- 无数据时显示简短空态；工具未运行、审批未恢复、检查点不存在时不得显示“成功”。
- 设计候选只能调用 `store.applyAiPreview()`／`rejectAiPreview()` 等现有动作。组件不得直接执行命令或接受子智能体结果。

## 6. 实施顺序

1. 先写会话过滤、稳定排序、分组和删除后选择的纯逻辑测试。
2. 用假的 `EditorStore`／`AiPort` 装配三栏组件，覆盖空态、错误态、运行态和待审批态。
3. 接入现有 `AiPanel` 与右侧证据投影，不增加第二份运行状态。
4. 给集成人提交所需共享修改清单，再完成 `AppShell` 切换和真实端口联调。
5. 最后做窄窗口、长标题、大量摘要和键盘操作检查；不得为了视觉演示生成虚假会话或求解结果。

## 7. 测试与验收

### 独立自动化测试

- 搜索大小写／空白处理、置顶与更新时间排序、分组和空列表。
- 新建、打开、重命名、置顶、分组、删除调用正确端口；失败时保留原状态。
- 删除当前与非当前会话的不同路径；重复点击不会重复删除或新建。
- 边栏／全页切换前后，当前 `sessionId`、消息、草稿、`busy/currentRunId`、待审批和预览引用保持一致。
- 长标题、空标题、同更新时间、损坏／缺失摘要不会使布局或排序崩溃。
- 右侧只展示当前会话证据；其他会话事件不能串入当前视图。
- 从工作台发起的设计预览仍经 store／CommandBus；接受一次只产生一个事务，并可撤销。

建议命令（执行结果须如实记录）：

```bash
pnpm exec vitest run packages/ui/test/agent-workspace.test.tsx packages/ui/test/copilot-harness.test.ts packages/ui/test/candidate-preview.test.ts
pnpm typecheck
```

### 集成验收

1. 在真实 Electron 窗口完成搜索、新建、打开、置顶、分组、重命名、删除，刷新后元数据和内容正确。
2. 会话运行中从边栏切到全页再返回，流式状态、审批卡和待处理预览不丢；返回设计不取消运行。
3. 会话 A 咨询会话 B 时，A/B 能查看同一 correlationId 的状态与答复；刷新后仍可查看。
4. 从全页工作台接受一个设计候选，正式文档只变更一次，随后一次撤销可回退；边栏行为不回归。
5. 集成人最终执行全量 `pnpm test`、`pnpm typecheck`、Python／纯度／边界／许可检查与 Electron 构建；本模块通过不等于全仓已验收。

## 8. 交接物

- 上述组件与独立测试。
- 实际调用的 store／port 方法清单，以及需要集成人补足的共享修改。
- 测试命令、真实结果、未运行项目和已知限制。
- 一段真实窗口验收记录：包含切换、会话管理、A→B 咨询、预览接受与撤销；没有执行就明确标为未执行。

## 9. 常见坑

- 把全页工作台做成第二个 React 根节点或第二份 `EditorStore`，导致设计和审批分叉。
- 为复用而复制整份 `AiPanel`，之后两边审批和预览行为漂移。
- 关闭工作台时顺便清理会话或拒绝预览；这违反“只切换呈现”。
- 用数组下标作为会话身份；搜索、删除和排序后必须使用稳定 sessionId。
- 在渲染进程直接拼会话文件路径、读文件或调用模型。
- 删除当前会话后仍显示其消息，或打开失败时把原会话清空。
- 用“界面已显示完成”代替真实运行事件；恢复历史时也不能把未完成任务标成完成。
- 共享文件可能存在并行修改；接手和交接都要重新核对，不得覆盖他人改动。
