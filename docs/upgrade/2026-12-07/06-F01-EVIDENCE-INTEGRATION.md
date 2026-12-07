# F01 不可变产物账本与最小任务图 · 实施任务书

> 基线：`8ade17e`。上游：`04-FRONTIER-RUNTIME.md`。
>
> 状态：F01 与用量／公开价估算已实施并完成离线及真实窗口验收；真实 `step-5` 最小冒烟待用户确认本机安全配置。最终证据见 `07-F01-INTEGRATION-REPORT.md`。本任务不提前宣称完成 F02 调度、F03 语义检查点、F04 SkillForge 或 F05/F06 实验。

## 当前问题

- `subagents.ts` 的任务、结果和留言主要在内存中，无法可靠回答输入、执行者、模型、工具版本与产物的对应关系。
- 模型文本不是计算证据。即使角色叫 solver，没有真实求解结果引用也只能标 `assumption`，不能标 `computed`。
- 已有 Step 适配保留请求模型、实际响应模型、档位与 token；F01 要把它们绑定到不可变产物，而不是重新建模型客户端。

## 固定架构

```text
现有 SubagentCoordinator / AiService（唯一模型与工具入口）
                  │ 受控包装，不改变权限
                  ▼
        SubagentEvidence（组合根）
          ├─ ArtifactStore：不可变内容与引用
          └─ DesignRunGraph：DAG、状态、预算、恢复与失效传播
                  │ 仅元数据只读投影
                  ▼
        AgentWorkspace 的“证据”区域
```

禁止把图状态继续塞入 `subagents.ts`，禁止绕过 CommandBus、审批、文件边界或真实求解器。恢复图记录不等于恢复运行，不得自动重放模型、预览接受、文件写入或外部求解。

## 共享契约

唯一数据定义：`apps/desktop/src/main/ai/harness/evidence-types.ts`。所有模块使用该文件，不另建同义 schema。

- ArtifactRef 含 `id/kind/contentHash/sourceRevision/producer/parents/evidence/execution/createdAtMs`。
- 执行信息含 `runnerId/requestedModel/actualModel/reasoningEffort/modelCalls/usage`；实际模型或 token 缺失必须为 null。
- 节点含 `dependsOn/inputRefs/outputRefs/baseRevision/idempotencyKey/budget/status/attempt`。
- `graphVersion + nodeId + canonicalInputHash` 的编码必须稳定；对象键顺序不影响 hash，时间戳不进入内容 hash。
- 同 ID 不同内容拒绝；缺父产物、循环 DAG、非法预算、越界大小、路径穿越拒绝。
- `recover` 只把旧活动状态恢复为待显式处理，不执行副作用；`revise` 创建新 attempt，旧分支及后代标 stale，无关分支保留。

## 并行所有权

| 模块 | 文件 | 责任 |
|---|---|---|
| 产物账本 | `artifact-store.ts`、`tests/unit/artifact-store.test.ts` | 规范化、hash、原子落盘、不可变、父引用、损坏隔离 |
| 任务图 | `design-run-graph.ts`、`tests/unit/design-run-graph.test.ts` | DAG、预算、幂等状态、恢复、revise 与 stale 传播 |
| 子任务证据适配 | `subagent-evidence.ts`、`tests/unit/subagent-evidence.test.ts` | 真实 runTurn 包装、Step 执行身份、结果证据等级与只读快照 |
| 主线集成 | AI service 计量、`main-module.ts`、renderer bridge、UI、IPC、报告 | 保留现有权限；接工作台证据区、全量与窗口验收 |

并行执行者不得修改他人文件，不得读取密钥、调用真实 API、提交或推送。所有执行者真实模型身份仍按运行环境记录，不冒充不同模型。

## 集成接口

主进程只在带可信 `agentId` 的子任务回合上包装证据；普通聊天和跨会话咨询不自动建图。子任务额外提供可信 `parentSessionId/evidenceRole/evidenceTask`，不把角色指令或共享留言全文默认写入证据。

`runTurn` 聚合真实 `modelCalls`、输入／输出／缓存 token、请求模型、实际响应模型和推理档位。包装器调用下游 exactly once；失败、取消和成功走不同图状态。模型生成的文字及命令默认 `assumption`，只有真实机器结果才能标 `computed` 或 `measured`。

UI 使用只读 `AI_AGENTS action=evidence` 获取图与产物元数据，不读取正文、不暴露本地路径。无数据时不显示模板卡或伪造统计。

## 验收

1. 固定 hash fixture、键顺序、重复提交、同 ID 冲突、缺父、损坏与重启。
2. 循环、超长图、非法预算、重复 start/complete、取消、恢复、revise 和无关分支保留。
3. 子任务成功／失败／取消的真实执行身份、证据等级、恢复后只读快照；下游只调用一次。
4. 全量 TypeScript、Python、类型、纯度、边界、许可与 Electron 构建。
5. 真实窗口：启动一个子任务，证据区出现真实节点与产物；进程重启后仍可追溯，无自动重放。
6. 真实 `step-5` 仅在用户本机安全存储中已有密钥后做最小冒烟；不把密钥、专属接口信息或原始科研数据写入仓库和报告。
