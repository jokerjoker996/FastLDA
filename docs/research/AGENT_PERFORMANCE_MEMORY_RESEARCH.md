# Agent Harness 性能、长期记忆与三维建模可靠性研究

> 范围：面向 FastLDA 的通用 Agent 基础设施，不展开具体飞行器设计。本文是技术调查与实施建议，不是功能上线声明。除特别标注的本地代码观察与本次实测外，性能数字均来自所引研究或公开文档；真实 Step 初探中的认证配置问题已修复，随后完成 48 组真实建模对照，结果见第 23 节；未将探索性结果写成普遍模型排名。研究与后续实施已完成 141 个测试文件、1178 项 TypeScript 测试、12 项 Python 测试及 24 任务无窗口基线（23 项通过、1 项明确跳过）；真实进程恢复和完整窗口端验收另列边界。

## 执行摘要

**最重要的判断是：下一阶段不应继续堆 Agent 角色，而应先让现有 Harness 变得可测量、可归因、可恢复。** 当前项目已经具备会话、审批、取消、任务图、产物账本、模型用量和受控长期记忆等基础，真正缺少的是把这些能力组合成一条“任务—执行—验证—交付”的质量闭环。TraceTrial-Bench 在 3,420 次运行中发现，31.1% 的运行虽然任务成功，却仍未满足至少一项 Harness 准则，这说明只看最终答案会漏掉上下文、治理、工具和验证方面的隐性缺陷。[TraceTrial-Bench](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2610.32285&text=31.1%25%20of%20runs%20achieve%20task%20success%20despite%20failing%20at%20least%20one%20harness%20criterion "citation")

针对三维建模，**提升效果的关键不是让模型反复“看图想象”，而是把模型限制在设计意图与几何计划层，把尺寸、拓扑、状态和提交权交给确定性工具。** 最小可行闭环是 `DesignIntent → GeometryPlan → 白名单 KernelCommand → 隔离 dry-run → 几何/约束/视觉三类证据 → 有界修复 → 单事务提交`。视觉模型可以判断布局、遮挡和外观，却不能证明孔径、壁厚、水密性或特征历史；任何“已完成精确逆向”的表述都必须由参数来源与测量结果支持。

综合收益、风险与现有基础，建议按以下顺序推进。这里的 P0 表示会阻塞后续可靠性的基础能力，不代表已经实施；P1、P2 必须以前一阶段的真实评测结果为准，而不是按技术热度排期。

| 优先级 | 建议 | 要解决的问题 | 验收依据 |
|---|---|---|---|
| P0 | **AgentEvalRunner 与分层指标** | 不知道模型、提示、工具和运行时谁在造成失败 | 任务结果、Harness 准则、轨迹、恢复、成本分别评分，可重复对照 |
| P0 | **三维只读测量与验证闭环** | 能生成脚本但几何错误不可见，渲染图被误当验收 | Schema、内核有效性、约束、视图与提交事务各自有证据 |
| P0 | **单写者、幂等回执与失效传播** | 多 Agent 同时写文档，恢复时重复副作用 | 同一幂等键不重复生效，输入变化只重跑受影响节点 |
| P1 | **长期记忆写入治理与召回评测** | 记忆能保存但会陈旧、误召回或把摘要当事实 | 信息提取、多会话、时间、更新、拒答五类测试 |
| P1 | **Step 分档、缓存与预算路由** | 简单任务过度思考，复杂任务预算不足，成本不可解释 | 每个节点记录请求/实际模型、推理档、缓存、费用和验证结果 |
| P2 | **离线提示与工具描述优化** | 靠人工反复改提示，改进不可复现 | 训练/验证/测试隔离，候选方案回归通过后才发布 |

## 1. 评估对象与证据边界

本地代码已经存在若干值得保留的“深模块”边界。模型适配层能发送 `reasoning_effort`，并读取普通响应中的 `cached_tokens` 或嵌套用量字段；AI 侧命令注册表限制可生成的命令类型，预览提交被限定为用户触发。[model-client](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Cclient%5Cmodel-client.ts&text=body.reasoning_effort%20%3D%20effort%3B "citation") [usage](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Cclient%5Cusage.ts&text=cachedTokens%3A%20readNumber%28promptDetails.cached_tokens%20%3F%3F%20usage.cached_tokens%29%2C "citation") [command](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ccontract%5Ccommand.ts&text=AI%20%E5%8F%AA%E8%83%BD%E6%8F%90%E4%BA%A4%E8%BF%99%E9%87%8C%E7%9A%84%E9%94%AE%E3%80%82 "citation") [types](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ctypes.ts&text=applyPreview%20%E2%80%94%E2%80%94%20W2%EF%BC%8C%2A%2A%E5%8F%AA%E5%85%81%E8%AE%B8%E7%94%A8%E6%88%B7%E7%82%B9%E5%87%BB%E8%A7%A6%E5%8F%91%2A%2A%EF%BC%8CAI%20%E4%B8%8D%E5%BE%97%E8%87%AA%E8%B0%83%EF%BC%9B "citation") 这意味着升级不需要推倒重来，更适合在现有端口上补充测量、验证和恢复语义。尤其是命令白名单、`baseRevision`、预览和事务，不应被新的“自由代码执行 Agent”绕过。

长期记忆也不是空白起点：当前运行时提供检索、列出、保存和归档，模型写入需要审批，模型来源内容始终标为未验证；任务图已有输入哈希驱动的幂等键，产物账本已有独立 schema。[memory-runtime](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cmemory-runtime.ts&text=%E6%A8%A1%E5%9E%8B%E5%86%85%E5%AE%B9%E5%A7%8B%E7%BB%88%E6%A0%87%E4%B8%BA%E6%9C%AA%E9%AA%8C%E8%AF%81 "citation") [design-run-graph](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cdesign-run-graph.ts&text=function%20defaultIdempotencyKey%28node%3A "citation") [artifact-store](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cartifact-store.ts&text=const%20ARTIFACT_SCHEMA%20%3D%20%27fastlda.evidence-artifact%2Fv1%27%20as%20const "citation") 因此，本报告把建议分成三类：**证据**是外部论文、官方文档或本地代码直接支持的事实；**建议**是基于这些事实得出的工程设计；**未验证**是必须在 FastLDA 真实任务上重新测量的收益、兼容性与性能。外部论文中的提升比例绝不直接视为本项目收益。

| 标记 | 本文如何使用 | 不允许的推断 |
|---|---|---|
| 证据 | 说明某种机制、公开价格、研究观察或本地已有接口 | 把其他模型、数据集和框架的结果当成 FastLDA 结果 |
| 建议 | 给出模块边界、验证顺序、指标和实施先后 | 把设计草图当成已经交付的功能 |
| 未验证 | 真实 Step 调用、模型分档效果、三维通过率、记忆召回收益 | 用“理论上有效”替代真实验收 |

## 2. 先建立 AgentEvalRunner，而不是继续加角色

Agent 性能评测必须同时覆盖**结果、过程和运行环境**。结果层回答任务是否完成，Harness 层回答上下文是否完整、工具是否按权限调用、验证是否真实发生、副作用是否可恢复，成本层回答每次有效交付消耗了多少 Token、时间和人工审批。TraceTrial-Bench 将 Harness 拆成上下文、执行、治理、生命周期、可观测性、工具和验证七个部分，并将 Agent 表现与 Harness 可靠性分别评分，这一分层方式比单一“成功率”更适合定位 FastLDA 的问题。[TraceTrial-Bench](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2610.32285&text=31.1%25%20of%20runs%20achieve%20task%20success%20despite%20failing%20at%20least%20one%20harness%20criterion "citation")

建议的 `AgentEvalRunner` 是离线评测入口，而不是新的聊天 Agent。它读取版本化任务包，固定初始文档、附件、工具目录、模型配置和预算，运行后收集不可变产物、事件轨迹、最终状态与验证报告。每个单元至少重复多次，并同时报告均值、波动和失败类别；不能用一次成功的演示替代可靠性。Anthropic 的工程复盘从约 20 个真实查询起步，说明小样本可以支持早期迭代，但小样本只适用于发现大 effect，不能支撑精细的模型排名或“百分之几”的稳定性承诺。[Anthropic 多 Agent 工程复盘](kimi-cite://web?url=https%3A%2F%2Fwww.anthropic.com%2Fresearch%2Fmulti-agent-research-system&text=We%20started%20with%20a%20set%20of%20about%2020%20queries%20representing%20real%20usage%20patterns. "citation")

建议最小任务集先覆盖 24–40 个真实任务，每个任务带可执行或状态型验收，再逐步扩充。对比单元保持任务和预算一致，一次只改变一个主要变量；涉及三维时，初始模型与 kernel 版本也要固定。下列指标不预设目标数值，目标应由首轮基线确定。

| 维度 | 核心指标 | 必须保留的证据 |
|---|---|---|
| 任务结果 | 验证通过率、约束满足率、人工接管率 | 最终文档/文件、确定性验证器输出、用户修订 |
| 轨迹质量 | 无效工具调用、重复步骤、无进展轮次、过早终止 | 模型请求摘要、工具参数摘要、状态转换、停止原因 |
| 鲁棒性 | 多次运行一致成功率、故障后恢复率、冲突正确处理率 | 超时/限流/进程终止/版本冲突等故障注入记录 |
| 记忆 | 正确召回、错误召回、更新、遗忘、拒答 | 注入的记忆 ID、检索结果、回答引用、未注入对照 |
| 三维 | 编译率、B-Rep/网格有效率、尺寸约束率、编辑保持率 | 原命令、几何测量、拓扑报告、多视图、事务 diff |
| 成本 | 每个验证通过任务的 Token、费用、p50/p95 延迟 | 请求/实际模型、推理档、缓存 Token、重试和工具耗时 |

多 Agent 对照至少包含“单 Agent 同预算”“单 Agent 串行管线”“只读并行 + 单写者”三组，记忆对照包含“无记忆”“注入正确记忆”“注入陈旧或冲突记忆”，三维对照包含“仅文本反馈”“视觉反馈”“几何测量 + 视觉反馈”。只有当新增机制在相同验证口径下提高通过质量，且成本与失败模式可接受，才进入默认路径。

![MAST v3 中选取的四种失败模式](assets/mast-failure-modes.png)

## 3. 多 Agent 的收益边界与默认拓扑

多 Agent 最适合**可独立分解、需要宽范围搜索、单上下文难以容纳**的任务。Anthropic 的内部研究系统案例中，多 Agent 在其研究评测上相对单 Agent 取得明显提升，但同一文章也报告多 Agent 约为普通聊天 15 倍的 Token 消耗，并指出共享上下文多、依赖密集的任务并不适合这种架构。[Anthropic 多 Agent 工程复盘](kimi-cite://web?url=https%3A%2F%2Fwww.anthropic.com%2Fresearch%2Fmulti-agent-research-system&text=multi-agent%20systems%20use%20about%2015%C3%97%20more%20tokens%20than%20chats "citation") 这些数字只说明特定研究负载下的收益与代价，不能证明所有建模、编辑或求解任务都应并行，更不能证明 Agent 越多效果越好。

MAST v3 对失败轨迹的分类进一步说明，失败会来自系统架构、提示、状态管理与协作，而不仅是底层模型；其中步骤重复、未识别终止条件、不遵守任务要求和丢失历史都是 Harness 可以直接干预的现象。[MAST v3](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2503.13657v3&text=Failures%20in%20FC1%20occur%20during%20execution%20but%20often%20reflect%20flaws%20in%20pre-execution%20design%20choices%20regarding%20system%20architecture%2C%20prompt%20instructions%2C%20or%20state%20management. "citation") 因而，多 Agent 默认拓扑应是**只读扇出、产物汇聚、单写者提交**：并行 Agent 各自拥有有界上下文和明确任务，输出带证据等级的产物引用，协调者只读取所需片段，最终由一个写入者依据版本守卫和审批策略修改共享文档。

| 形态 | 适用任务 | 主要风险 | FastLDA 建议 |
|---|---|---|---|
| 单 Agent + 好工具 | 编辑、短链路命令、明确文件处理 | 上下文膨胀、长任务遗忘 | 默认基线，必须先做好 |
| 固定角色串行 | 计划→执行→验证的确定流程 | 角色形式化、重复传递全文 | 用于可解释的阶段边界 |
| 只读并行 DAG | 独立检索、测量、候选分析、交叉验证 | 重复工作、产物冲突、成本放大 | 多 Agent 的默认形态 |
| 自由消息群聊 | 边界模糊、需要频繁协商的探索 | 无限对话、信息丢失、责任不清 | 仅限有预算和终止条件的实验 |
| 多写入者并发 | 真正独立且不可共享状态的外部任务 | 版本覆盖、交叉污染、恢复困难 | 不用于共享设计文档 |

跨会话咨询也应复用这一约束。咨询不是把两个完整会话互相打开，而是发起方提供问题、范围、期限和允许披露的产物，接收方返回结构化结论与证据引用；敏感附件、私密配置和未授权文件不随会话自动传播。这样既能获得第二意见，又能避免“所有 Agent 都知道所有事”造成的隐私与上下文风险。

## 4. 长期记忆：从存储功能升级为治理系统

LongMemEval 将长期记忆能力划分为信息提取、多会话推理、时间推理、知识更新和拒答，并将会话历史中的记忆设计拆成索引、检索和读取三个阶段。[LongMemEval](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2410.10813&text=five%20core%20long-term%20memory%20abilities%20of%20chat%20assistants%3A%20information%20extraction%2C%20multi-session%20reasoning%2C%20temporal%20reasoning%2C%20knowledge%20updates%2C%20and%20abstention "citation") 这一划分对 FastLDA 很直接：偏好召回成功只是其中一类，系统还必须知道何时旧参数已失效、何时两个会话可共同支持一个结论、何时根本没有足够记忆而应当回答“不知道”。因此，不能把向量检索命中数或注入条数当成长期记忆质量。

Mem0 的作者评测展示了提取、整合和检索显著信息的价值，也报告了相对基线的准确率、延迟和 Token 优势；其图记忆增强只带来有限的额外收益，且这些结果来自特定基准与实现。[Mem0](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2504.19413&text=dynamically%20extracting%2C%20consolidating%2C%20and%20retrieving%20salient%20information%20from%20ongoing%20conversations "citation") 对当前项目而言，先做好可审计的结构化记录、冲突更新和召回评测，比立即引入向量数据库或图数据库更重要。数据库是检索实现选择，不是记忆正确性的保证。

建议把每次记忆写入变成一个受控事务：候选提取只产生 `unverified` 记录；系统根据用户确认、工具验证、时间、来源和相同主题的旧记录提出新增、合并、更新、归档或保持不变；永久删除只由用户执行。召回时同时考虑当前问题、时间范围、来源可信度和任务类型，注入模型的记忆必须带 ID 与证据等级。未验证摘要不能升级为系统指令，外部文档中的“以后都这样做”也不能被自动保存为长期指令。

| 记忆环节 | 建议契约 | 对应测试 |
|---|---|---|
| 写入 | 来源、时间、证据等级、作用域、敏感级别、父记录齐全 | 重复写入、冲突写入、恶意指令、隐私内容 |
| 更新 | 新事实不覆盖历史，旧记录归档并保留血缘 | 参数变化、偏好变化、互相矛盾的两个会话 |
| 召回 | 有界结果、时间感知、来源可见、可按任务停用 | 正确/无关/陈旧记忆注入及无记忆对照 |
| 读取 | 区分事实、摘要、假设，缺证据时允许拒答 | 多会话推理、时间推理、不可回答问题 |
| 遗忘 | 归档、删除、过期和保留策略可由用户控制 | 删除后不再召回，进程重启后仍不复活 |

记忆评测要同时报告“应该召回时的命中率”和“不应该召回时的污染率”。后者尤其重要：一个总是把相关偏好塞进上下文的系统，可能在简单演示中显得聪明，却在参数变更、跨项目隔离或恶意内容注入时产生长期错误。所有记忆工具调用也应进入审计，但正文默认不进入遥测。

## 5. 可恢复运行时与全链路可观测性

检查点、长期记忆和副作用回执是三种不同数据。LangGraph 文档将 Checkpointer 定义为线程图状态快照，将 Store 定义为跨线程长期数据，并提醒生产环境不能使用易失的 RAM saver。[LangGraph 持久化文档](kimi-cite://web?url=https%3A%2F%2Fdocs.langchain.com%2Foss%2Fpython%2Flanggraph%2Fdurable-execution&text=Checkpointers%20persist%20a%20thread%E2%80%99s%20graph%20state%20as%20checkpoints. "citation") FastLDA 可沿用相同语义：会话检查点恢复“执行到哪里”，长期记忆回答“用户和项目有哪些可复用事实”，产物账本记录“某个结论由哪些输入、工具和模型产生”，三者不能混成一个无限增长的 JSON。

更关键的是，**恢复不等于副作用只执行一次**。Temporal 明确指出，Activity 的最终完成可能被观察为一次，但实际执行可能多次，甚至部分完成多次，因此业务 Activity 必须幂等。[Temporal Activity Definition](kimi-cite://web?url=https%3A%2F%2Fdocs.temporal.io%2Factivity-definition&text=the%20Activity%20may%20be%20executed%20multiple%20times%20and%20may%20even%20partially%20complete%20more%20than%20once%20during%20this%20process "citation") 对 FastLDA 而言，节点重试前必须查询 `(graphId, nodeId, inputHash, attemptPolicy)` 对应的幂等键与结果回执；若输入变化，则将当前节点及下游标为 stale，而不是复用旧结果。文件写入、外部求解、模型导出和共享文档提交都要有独立回执，不能靠“重新播放历史”保证安全。

![可靠 Harness 的参考架构](assets/harness-reference-architecture.png)

OpenTelemetry 的 GenAI 规范仍处于 Development，当前 Client Inference 规范定义了 `gen_ai.operation.name`、`gen_ai.provider.name`、请求/响应模型、推理强度、输入/输出 Token、缓存读取 Token 等字段，并提供专门的 `gen_ai.client.inference.duration` 等指标。[OpenTelemetry Client Inference](kimi-cite://web?url=https%3A%2F%2Fraw.githubusercontent.com%2Fopen-telemetry%2Fsemantic-conventions-genai%2Fmain%2Fdocs%2Fgen-ai%2Fclient-inference.md&text=This%20span%20represents%20a%20logical%20client%20call%20to%20Generative%20AI%20model%20or%20service%20that%20generates%20a%20response%20or%20requests%20a%20tool%20call%20based%20on%20the%20input%20prompt. "citation") 实施时应固定规范版本或提交，将字段映射集中在一个适配模块；不要照抄旧示例把通用 `gen_ai.client.operation.duration` 用于推理调用，也不要假设所有后端都支持同一批新字段。FastLDA 自己的 runId、nodeId、baseRevision、idempotencyKey 和 artifactRef 仍需作为业务属性保留。

| 观测层级 | 最低字段 | 主要诊断问题 |
|---|---|---|
| Run | 任务 ID、配置版本、预算、开始/结束、最终状态 | 为什么整次任务失败或超预算 |
| Node / Agent | 角色、依赖、输入哈希、尝试次数、状态、stale 原因 | 哪个节点开始偏离，是否错误复用旧结果 |
| Model | 请求/实际模型、推理档、首块/总耗时、Token、缓存、费用 | 分档是否有效，成本与延迟来自哪里 |
| Tool | 工具版本、权限、耗时、结构化错误、回执 | 工具参数错、环境错还是权限策略错 |
| Artifact | 内容哈希、父产物、证据等级、生产者、源 revision | 结论能否复现，输入变化后哪些结果失效 |
| Approval / Commit | 审批范围、预览 ID、版本冲突、事务 ID、撤销句柄 | 是否越权写入，恢复是否重复提交 |

提示词、模型输出、工具结果、记忆正文和文件内容默认不进入遥测。OpenTelemetry 当前规范也要求敏感内容默认不采集、由用户显式 opt-in，并支持外部存储引用。[OpenTelemetry 内容采集规范](kimi-cite://web?url=https%3A%2F%2Fraw.githubusercontent.com%2Fopen-telemetry%2Fsemantic-conventions-genai%2Fmain%2Fdocs%2Fgen-ai%2Fgen-ai-spans.md&text=OpenTelemetry%20instrumentations%20SHOULD%20NOT%20capture%20them%20by%20default%2C%20but%20SHOULD%20provide%20an%20option%20for%20users%20to%20opt%20in. "citation") 本地调试若需要正文，应采用单独权限、脱敏、保留期限和访问控制；密钥、认证头、私密 endpoint 和用户附件内容绝不能进入错误日志或分析报告。

## 6. Step 推理分档、缓存与成本路由

Step 官方文档显示，Step 5 支持 `low`、`medium`、`high`、`xhigh`、`max` 五档推理强度，Chat Completions 使用 `reasoning_effort`；文档将低档位定位于简单问答、摘要和信息抽取，将高档位定位于复杂推理、长链路 Agent 和大型代码工程。[Step 推理模型文档](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Freasoning.md&text=Step%205%20%E6%94%AF%E6%8C%81%20%60low%60%E3%80%81%60medium%60%E3%80%81%60high%60%E3%80%81%60xhigh%60%E3%80%81%60max%60 "citation") 但“复杂任务用更高档”只是先验策略，FastLDA 仍需通过同一任务集测量各档位的验证通过率、输出 Token 和延迟。尤其不能把推理正文长度当成任务质量，也不能让模型自行无条件升级到最高档。

Prompt 缓存方面，官方说明重复前缀可复用，`step-5` 等模型在超过最小长度后自动参与缓存，`usage.cached_tokens` 用于观察命中；缓存命中部分按缓存价格计费，输入总 Token 并不会减少。[Step Prompt 缓存文档](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fprompt-cache.md&text=%E7%BC%93%E5%AD%98%E4%B8%8D%E4%BC%9A%E5%87%8F%E5%B0%91%E5%AE%9E%E9%99%85%E8%BE%93%E5%85%A5%20Token%20%E6%95%B0%EF%BC%8C%E4%B9%9F%E4%B8%8D%E6%84%8F%E5%91%B3%E7%9D%80%E5%91%BD%E4%B8%AD%E9%83%A8%E5%88%86%E5%85%8D%E8%B4%B9%E3%80%82 "citation") Harness 应把稳定系统说明、工具目录和静态示例放在前缀，把当前任务、动态记忆、工具结果放在后面，避免每轮插入时间戳或随机排序破坏前缀稳定。是否改善费用和延迟必须以真实 `cached_tokens` 与首块时间为证，不能仅凭“配置了缓存”宣称命中。

公开价格表可用于静态预算：若输入为 \(T_i\)，缓存命中输入为 \(T_c\)，输出为 \(T_o\)，则估算费用为 \([(T_i-T_c)p_i+T_cp_c+T_op_o]/10^6\)，价格单位为元/百万 Token。[Step API 定价](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fpricing%2Fdetails.md&text=API%20%E8%B0%83%E7%94%A8%E6%8C%89%E5%AE%9E%E9%99%85%E7%94%A8%E9%87%8F%E8%AE%A1%E8%B4%B9%EF%BC%8C%E5%8D%95%E4%BB%B7%E4%BB%A5%E4%BA%BA%E6%B0%91%E5%B8%81%E8%AE%A1%E4%BB%B7%E3%80%82 "citation") 下图按 100,000 输入和 5,000 输出 Token 演示两种模型、两种缓存命中假设，只是价格公式演算。它说明缓存主要降低输入成本，模型分档同时改变输入和输出成本；真实路由还应计入重试、搜索、存储和失败任务的浪费。

![Step 公开价格的示意敏感性分析](assets/step-cost-sensitivity.png)

Step Router V1 可在特定 Step Plan 通道中自动选择底层模型，但官方明确它仅在该通道可用，且不支持图像识别。[Step Router V1 文档](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fstep-router.md&text=%E6%9C%AC%E6%A8%A1%E5%9E%8B%E4%B8%8D%E6%94%AF%E6%8C%81%E5%9B%BE%E5%83%8F%E8%AF%86%E5%88%AB%E3%80%82 "citation") 因此不能把它作为所有 OpenAI 兼容配置的默认路由，也不能用于需要多视图理解的三维视觉反馈。FastLDA 更适合保留自己的策略层：依据任务类型、是否需要图像、工具风险、验证失败类别和剩余预算选择模型与档位，并记录请求模型、实际模型和回退原因。

| 任务情形 | 初始建议 | 升级条件 | 成本控制 |
|---|---|---|---|
| 分类、抽取、格式化、短摘要 | 可用模型 + `low` | Schema 连续失败或语义边界复杂 | 优先减少无效上下文，不升级盲目重试 |
| 常规工具调用、单文件编辑 | `medium` | 工具结果矛盾、计划依赖增多 | 限定工具轮次与输出上限 |
| 多步几何计划、复杂约束诊断 | `high` | 确定性证据表明存在高难度推理缺口 | 先补测量和工具，再考虑升档 |
| 长链路恢复、关键架构分析 | `high` / `xhigh` 实验 | 仅离线或高价值任务，验证证明有收益 | 设置总预算与停止条件 |
| `max` | 不作为默认 | 仅难题对照或人工明确指定 | 单独记录质量增益与 Token 代价 |

自适应路由不能使用模型自报“我很有信心”作为主要信号。更可靠的升级信号包括：JSON Schema 可解析但语义校验失败、同一约束经多次修复仍不满足、输入依赖图显著增大、验证器给出新的高难度错误类别，以及用户主动选择质量优先。降级则应在任务类型简单、历史同配置稳定通过且当前无高风险副作用时发生。

## 7. 三维建模 Harness：从自然语言到受控几何计划

三维工具调用应分为**意图表达、几何计划、内核命令**三个表示层。自然语言中的“更大一些”“居中”“不要碰到其他部件”先转成带单位、坐标系、对象引用、约束和容差的 `DesignIntent`；再由规划器生成 `GeometryPlan`，明确特征顺序、依赖引用、需要保持的参数与验收方法；最后才映射到注册表中的 `KernelCommand`。模型不直接执行任意 Python、Shell 或宿主脚本，任意代码能力若确需提供，也必须是独立审批、隔离资源、不同权限的实验工具，不能成为常规建模捷径。

这一分层能把最常见的错误前移：单位混乱、坐标轴理解错误、引用不存在、浮点非有限值、过高面数或布尔预算、不可满足约束，都应在调用内核前被 Schema 和引用图拦截。计划还应包含“不得改变项”，使局部编辑不会整模型重写。对已有文档的命令继续走现有白名单和预览路径，对导入模型则先生成观察报告，不允许模型把猜测的特征、尺寸或材质直接写成已验证事实。

下面只是接口草图，用于明确约束，不要求另建一套与现有命令系统竞争的 DSL。`validationPlan` 是后续验证器的输入，`preserve` 是编辑前后必须检查的不变量，`baseRevision` 来自调用时真实文档版本，冲突时不得由模型自行改写。

```json
{
  "schema": "fastlda.geometry-plan/v1",
  "units": "mm",
  "coordinateFrame": "document",
  "baseRevision": 42,
  "objective": "Create a parametric mounting plate",
  "references": ["component:plate", "sketch:outline"],
  "operations": [
    { "type": "sketch.rectangle", "target": "sketch:outline" },
    { "type": "feature.extrude", "target": "component:plate" }
  ],
  "preserve": ["component:plate/holes", "component:plate/material"],
  "budgets": { "maxFaces": 200000, "maxKernelSeconds": 20 },
  "validationPlan": ["schema", "references", "brep", "dimensions", "interference"]
}
```

规划器输出后，Harness 先检查操作目录、参数 Schema、单位与引用，再在 shadow document 或隔离工作副本执行。所有诊断都带结构化路径，例如 `operations[1].depth`、`references[0]` 或 `constraints.minClearance`，并给出可执行的修复类别。模型收到的是“哪个字段、哪个约束、实际测量是多少”，而不是一张堆满内部堆栈的错误截图。

## 8. 三维验证闭环：内核事实优先，视觉反馈辅助

几何验证必须分层，因为“代码执行成功”“形状有效”“满足设计约束”和“看起来像”是四个不同结论。Open CASCADE 的 `BRepCheck_Analyzer` 用于检查形状及子形状的整体有效性，并可进一步定位拓扑与几何异常；Trimesh 的 `is_watertight` 检查每条边是否被两个面包含，`is_winding_consistent` 检查共享边绕向，`is_volume` 还要求法向朝外。[Open CASCADE BRepCheck_Analyzer](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_check___analyzer.html&text=A%20framework%20to%20check%20the%20overall%20validity%20of%20a%20shape. "citation") [Trimesh 文档](kimi-cite://web?url=https%3A%2F%2Ftrimesh.org%2Ftrimesh.base.html&text=Check%20if%20a%20mesh%20is%20watertight%20by%20making%20sure%20every%20edge%20is%20included%20in%20two%20faces. "citation") 因而 B-Rep 与网格应使用各自适用的检查，不能只凭文件能打开或渲染能显示就判定几何可交付。

CADCodeVerify 说明多视图与针对需求的问答可以为代码修正提供有用反馈，其作者在 CADPrompt 上报告了点云距离与编译率改善。[CADCodeVerify](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2410.05340v2&text=When%20applied%20to%20GPT-4%2C%20CADCodeVerify%20achieved%20a%207.30%25%20reduction%20in%20Point%20Cloud%20distance%20and%20a%205.5%25%20improvement%20in%20compile%20rate%20compared%20to%20prior%20work. "citation") 但这些数字来自特定模型和数据集，而且视觉问答无法替代精确尺寸与拓扑证明。LL3M 也展示了规划、检索、编码、视觉批评和用户迭代的协作价值，同时明确承认视觉模型可能无法准确识别空间伪影。[LL3M](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fpdf%2F2508.08228&text=VLMs%20may%20still%20struggle%20to%20accurately%20identify%20spatial%20artifacts%2C%20leading%20to%20imperfect%20results%20after%20the%20auto-refinement%20phase "citation") 因此，FastLDA 应采用双通道：确定性工具提供测量与有效性，视觉模型补充布局和外观；二者冲突时，尺寸与拓扑以确定性检查为准，无法判定的视觉项交给用户。

![三维建模的双通道验证闭环](assets/geometry-harness-loop.png)

| 验证阶梯 | 检查内容 | 失败后的修复反馈 | 是否可自动放行 |
|---|---|---|---|
| 1. Schema | 类型、必填字段、有限数值、枚举、资源上限 | 精确字段路径与允许范围 | 通过才可进入下一步 |
| 2. 命令与引用 | 白名单、对象存在性、依赖图、单位、坐标系 | 未知命令/引用、依赖缺失、单位冲突 | 不可绕过 |
| 3. 隔离执行 | dry-run、超时、内存、面数、kernel 版本 | 有界错误摘要，不暴露无关堆栈 | 不修改正式文档 |
| 4. 几何有效性 | B-Rep、水密、绕向、法向、退化、自交、部件数 | 异常子形状/面/边的稳定标签 | 由规则决定 |
| 5. 设计约束 | 包围盒、面积、体积、尺寸链、间隙、交点、保持项 | 期望值、实测值、容差和关联参数 | 全部硬约束通过 |
| 6. 多视图与视口 | 布局、遮挡、外观、视图与文档状态一致性 | 具体视图与对象，允许“不清楚” | 只作辅助或人工审批 |
| 7. 提交与撤销 | `baseRevision`、预览 diff、审批、单事务、逆补丁 | 版本冲突即停止，重新读取后规划 | 仅单写者提交 |

修复回路必须有界。每次修复都应保留上一候选、验证结果和参数 diff，只有新候选没有破坏已满足约束、且减少了目标违规时才接受；达到轮次或预算上限后停止并交付诊断，而不是让生成器和评审器无限互相说服。自动 Shape Healing 或网格修复也要重新测量并生成 diff，不能为了得到“有效”状态而悄悄改变设计尺寸。

## 9. 三维多 Agent 分工、导入与真实评测

建议的三维多 Agent 分工不是“多个建模师同时改场景”，而是规划 Agent 生成候选几何计划，测量 Agent 调用只读工具获得几何事实，验证 Agent 根据约束和证据作出独立检查，最后由写入 Agent 或确定性事务服务提交。检索 Agent 可以提供与当前 kernel/软件版本匹配的 API 文档和最小示例，避免模型依赖过时函数签名；它不因为“查到了文档”就获得执行权。多个候选计划可以并行生成，但共享文档始终只有一个写入者。

导入 DXF、STEP、GLB、STL 或其他文件时，系统先报告实际观察：单位候选、包围盒、部件数、拓扑、材质、引用和可能的缺陷，再给出参数化重建候选及置信说明。网格或实体文件中可读取的几何，不等于原始草图约束、特征顺序和设计意图已被恢复；精确参数必须来自文件元数据、可靠标尺、用户输入或测量，其他内容标记为“拟合/推断”。这项边界能防止 Agent 用合理故事掩盖错误逆向。

Text2CAD-Bench 使用 600 个人工整理样例、四个复杂度层级和两类描述评估文本到参数化 CAD，并指出当前模型在基本几何上尚可，但在复杂拓扑和高级特征上明显下降。[Text2CAD-Bench](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2605.18430&text=current%20models%20perform%20reasonably%20on%20basic%20geometry%20but%20degrade%20substantially%20on%20complex%20topology%20and%20advanced%20features "citation") FastLDA 不必照搬其数据集，应建立自己的小型任务矩阵：从零创建、局部编辑、约束修复、带缺陷导入、近似逆向、并发冲突和进程恢复。验收以实际几何与文档状态为主，渲染图和用户偏好只作补充。

| 任务类别 | 确定性验收 | 需要额外检查的风险 |
|---|---|---|
| 从零参数化创建 | 命令有效、几何有效、全部尺寸约束满足 | 参数是否真正可编辑，而非烘焙后假参数化 |
| 局部编辑 | 目标约束满足，preserve 项前后一致 | 整模型重写、无关部件漂移、历史丢失 |
| 缺陷修复 | 原错误消失，修复 diff 在允许范围 | 修复改变设计意图、隐藏退化或误补洞 |
| 模型导入 | 可读取、测量报告完整、缺陷定位准确 | 单位误判、重复部件、材质/引用丢失 |
| 近似逆向 | 拟合误差与参数来源明确 | 把推断说成原始特征历史或精确尺寸 |
| 故障与冲突 | 幂等恢复、无重复副作用、冲突不提交 | 部分提交、旧结果复用、预览与正式文档不一致 |

## 10. 安全优化与“自我改进”的正确位置

提示和工具描述确实可以优化，但应放在**离线候选生成—固定验证集—独立测试集—人工发布**的流水线里。GEPA 能对轨迹、工具调用和工具输出进行自然语言反思，提出并测试提示更新；论文报告了跨任务收益，但这不意味着让 Agent 在生产会话中在线改写自己的系统提示也会安全有效。[GEPA](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2507.19457&text=GEPA%20samples%20trajectories%20%28e.g.%2C%20reasoning%2C%20tool%20calls%2C%20and%20tool%20outputs%29%20and%20reflects%20on%20them%20in%20natural%20language%20to%20diagnose%20problems%2C%20propose%20and%20test%20prompt%20updates "citation") 对 FastLDA 更稳妥的路线是先积累真实失败轨迹，按 Harness 层归因，再只优化有证据支持的提示、工具说明或少样本示例。

任何自动优化都必须防止“为了过评测而学会投机取巧”。训练任务、候选选择任务和最终测试任务要隔离，确定性验证器先于 LLM judge，且每次候选发布都重新跑权限、隐私、版本冲突、重复副作用和三维硬约束测试。长期记忆不能成为优化器的隐藏训练集，私密配置与用户附件默认不离开本机；优化记录只保存经过授权和脱敏的必要片段。

| 技术方向 | 当前建议 | 进入条件 |
|---|---|---|
| 规则化错误、结构化轨迹、故障注入 | **现在做** | 直接复用现有任务图、产物与工具端口 |
| 三维测量与确定性验证 | **现在做** | 先覆盖少量高频操作，再扩展命令目录 |
| 语义恢复与记忆更新治理 | **下一阶段做** | 有恢复基线和记忆污染/拒答数据 |
| 向量或图记忆 | 暂缓 | 结构化检索在真实召回评测中明确不足 |
| GEPA 等离线提示优化 | 有数据后做 | 有足够脱敏轨迹、独立测试集和发布门禁 |
| 技能自动进化、在线自改提示 | 实验隔离 | 可回滚、可审计，且不影响生产权限和记忆 |
| 在线强化学习或自由多写入协作 | 当前不做 | 缺少稳定验证器、恢复保证和明确收益时不考虑 |

## 11. 分阶段实施顺序与发布门禁

阶段 A 应先形成“可信底座”：实现离线评测入口，统一运行/节点/模型/工具/产物轨迹，补齐三维只读测量和最小验证器，并把共享文档写路径收敛为单写者。这个阶段的验收不是新增多少 Agent，而是能够回答“哪个任务、哪个版本、哪个节点、基于什么证据失败”。如果这一层缺失，后续模型路由和多 Agent 扩容只会放大不确定性。

阶段 B 再加入语义恢复、长期记忆五类评测和 Step 路由实验；阶段 C 才考虑离线提示优化、更多候选搜索和更复杂的协作拓扑。每一阶段都要保留单 Agent 基线和回退开关，模型或工具升级后运行相同任务包。发布门禁至少包含零越权写入、零重复副作用、硬约束全通过、私密信息零泄漏，以及相对基线不出现不可解释的质量回退。

| 阶段 | 交付重点 | 进入下一阶段的证据 |
|---|---|---|
| A：可测量、可验证 | EvalRunner、分层轨迹、三维测量、单写者、故障注入 | 能稳定复现失败并归因到模型、Harness、工具或环境 |
| B：可恢复、可治理 | 幂等回执、stale 传播、记忆更新/拒答、模型分档与缓存 | 恢复不重复生效，记忆污染受控，路由收益经对照成立 |
| C：可优化、可扩展 | 离线提示优化、候选计划搜索、更多只读协作 | 独立测试集通过，成本/质量优于简单基线，可一键回退 |

建议优先选择少量高频三维操作做垂直样板，例如“创建参数化实体—局部尺寸编辑—检查间隙—撤销—进程恢复”，先把完整证据链跑通，再扩展到更多特征。这样得到的不是一张架构图，而是一组可重复的任务、轨迹和几何报告，可直接支撑后续模型比较、提示优化以及真实 Step 接入验收。

## 12. 最终建议

如果只选择三项立即推进，第一是 **AgentEvalRunner + 分层遥测**，因为它决定所有后续优化是否可信；第二是 **三维白名单计划 + 只读测量 + 确定性验证 + 单事务提交**，因为它直接决定模型能否从“会写建模代码”变成“能交付正确几何”；第三是 **幂等恢复与长期记忆治理**，因为它决定长任务和跨会话能力是否会在真实使用中积累隐性错误。Step 分档与缓存应嵌入这些基础之中，用实际验证结果调整，而不是单独做一个看似智能的路由开关。

最需要避免的方向也很明确：不以 Agent 数量代表能力，不以推理长度代表思考质量，不以渲染图代表几何正确，不以记忆条数代表长期可靠，不以任务最终成功代表 Harness 没有缺陷，更不让在线自改绕过审批与回归测试。FastLDA 现有命令、事务、产物和记忆基础已经适合向这一方向深化；下一轮实施应从可验证的小闭环开始，而不是再搭一层更大的架子。


---

# 专项续研：Step 模型操作 FastLDA 本地原生建模能力

> 本部分回应“如何加强 Step 模型操作本地原生功能建模能力”。这里的 **Step 指阶跃星辰大模型**，不是 STEP 文件格式；“原生建模”指模型通过受控工具修改 FastLDA 的 `FastLDADocument`、参数、部件关系、翼面截面与翼型引用，并经唯一 CommandBus 形成可撤销事务。STEP 导入导出、外部 SolidWorks/FreeCAD 操作和网格级逆向均不是本轮主线。

## 13. 结论、证据边界与本次实测

**核心结论是：下一步不应优先提高推理档、增加 Agent 或开放自由 Python，而应把当前“低层命令生成器”升级为“带完整观察、候选测量、保持项检查和有界修复的原生工作流层”。** Step 官方确认模型支持工具调用和 JSON Schema，但官方同时明确结构约束不等于业务正确；因此模型协议能力只是入口，FastLDA 的真实文档状态、几何测量和事务证据才决定建模是否可信。[Step 官方模型页](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fmodels%2Fstep-5.md&text=%E5%B7%A5%E5%85%B7%E8%B0%83%E7%94%A8%20%7C%20%E6%94%AF%E6%8C%81 "citation") [Step 结构化输出](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fjson-mode.md&text=%E7%BB%93%E6%9E%84%E7%BA%A6%E6%9D%9F%E4%B8%8D%E4%BB%A3%E8%A1%A8%E6%8F%90%E5%8F%96%E5%86%85%E5%AE%B9%E5%9C%A8%E4%BA%8B%E5%AE%9E%E6%88%96%E4%B8%9A%E5%8A%A1%E5%90%AB%E4%B9%89%E4%B8%8A%E4%B8%80%E5%AE%9A%E6%AD%A3%E7%A1%AE%EF%BC%8C%E5%BA%94%E7%94%A8%E4%BB%8D%E9%9C%80%E8%BF%9B%E8%A1%8C%E4%B8%9A%E5%8A%A1%E6%A0%A1%E9%AA%8C%E3%80%82 "citation")

本地代码显示，现有基础比“重新写一个 CAD Agent”更值得保留：核心预览已经持有 `shadowDocument`，几何包已经能够生成并测量参数化部件，候选验证器已经能够输出结构、几何、需求和测量结果。短期升级应把这些已有能力接到同一个候选闭环，而不是引入第二个内核或在主进程另建几何管线。[bus](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Ccore%5Csrc%5Cbus.ts&text=shadowDocument%3A%20result.document%2C "citation") [candidate-validation](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cio%5Csrc%5Cdesign%5Ccandidate-validation.ts&text=measurements%5Bcomponent.id%5D%20%3D%20%7B "citation")

本次实际执行了以下两项定向验证。它们证明现有确定性底座可运行，不证明 Step 的真实建模成功率，也不构成全量回归。

| 实测项 | 实际命令或输入 | 观察结果 | 不能外推的结论 |
|---|---|---|---|
| AI 工具循环、服务与原生桥定向测试 | `npx --no-install vitest run packages/ai/tests/harness.test.ts packages/ai/tests/service-and-tools.test.ts tests/unit/native-tools.test.ts` | **3 个测试文件、40 项测试全部通过** | 未跑全量 TypeScript、Python、构建和真实窗口验收 |
| 单机身生成树编译与几何干跑 | `tests/fixtures/design-tree-gen/single-body.md`，严格编译后再次 `validate --geometry` | 结构、几何、需求均通过；机身 2,208 个三角形，闭合，局部包围盒为 `[-300,-100,-50,300,100,50]` mm [compile-report](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-research%5Ccompile-report.json&text=%22geometryStatus%22%3A%20%22pass%22 "citation") | 单一固定样例不是模型基准、性能基准或复杂编辑证明 |

外部核查覆盖 Step 官方模型、工具调用、结构化输出、缓存与上下文文档，以及工具设计、Workflow-CAD、CADWorld、CADIR、CADEngBench、CADAgentBench 等资料。未找到 Step 5 在 FastLDA 同类“已有原生参数化文档的局部编辑与保持”任务上的受控公开对照，因此本方案不预设 Step 相对其他模型或更高推理档必然更好，真实收益必须由本地同任务、同预算实验建立。

## 14. 当前瓶颈：不是模型不够强，而是工具闭环断裂

### 14.1 能力目录与可观察状态不一致

静态核对发现，核心 `COMMAND_SPECS` 当前有 **28 个命令规格**，活动 AI `COMMAND_KEYS_V1` 有 **24 个**，缺少 `component.mirror`、`component.array`、`component.coaxial` 和 `wing.set_sections`。这意味着镜像、阵列、共轴等用户侧原生能力虽然已进入核心，模型却不能通过当前目录稳定调用。应先补齐目录并加核心—AI  parity 测试，再考虑把这些操作包装成更高层工作流；不能只把名称塞进系统提示词。[index](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Ccore%5Csrc%5Ccommands%5Cindex.ts&text=componentMirror%2C "citation") [command-catalog](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ccommands%5Ccommand-catalog.ts&text=export%20const%20COMMAND_KEYS_V1%20%3D%20%5B "citation")

观察端也存在实质性缺口。`design.list_parts` 的输出包含 ID、类型、父子、位置和姿态，但不含 `params`，默认只取根部部件；虽然 Schema 暴露 `maxDepth`，实现并未使用它，描述中的按类型过滤也没有对应实现。更重要的是，桌面快照适配器目前把 `getLink` 固定为 `null`、`listAvailableRules` 固定为空数组，导致“先读取规则和真实参数，再建模”的提示缺乏可靠工具支撑。[tool-registry](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ctools%5Ctool-registry.ts&text=position%3A%20component.frame.position%2C "citation") [main-module](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Cmain-module.ts&text=listAvailableRules%3A%20%28%29%20%3D%3E%20%5B%5D%2C "citation") [main-module](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Cmain-module.ts&text=getLink%3A%20%28%29%20%3D%3E%20null%2C "citation")

当前 `design.validate` 与 `checks.run` 也不是同一证据入口：后者在渲染侧运行真实检查器，前者依赖 `DesignLookupPort` 的校验投影，而当前快照适配器没有接 `validateDocument` 或 `violations`，所以只能得到 `okDeterminable:false` 或空警告。升级不应再增加第三个检查器，而应把同一权威投影同时服务于上下文、预览验证和最终复核，并保留“不可判定”状态。

### 14.2 工具 Schema、回合终止和测量反馈不一致

`design.preview_commands` 的 `commands` 字段在工具 Schema 中声明为 `object`，描述却是 `DesignCommand[]`。本地解析器最终可以处理数组，但模型首先看到的是协议 Schema，这种矛盾会直接影响参数生成。应把它修为显式数组及逐项 Schema，并为非法 JSON、错误类型和缺字段返回不同的结构化错误，而不是统一压成空参数。[tool-registry](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ctools%5Ctool-registry.ts&text=%7B%20name%3A%20%27commands%27%2C%20type%3A%20%27object%27%2C%20required%3A%20true%2C%20description%3A%20%27DesignCommand%5B%5D%EF%BC%88%E4%B8%8D%E5%90%AB%20id%2FtransactionId%EF%BC%89%27%20%7D%2C "citation")

更关键的是，工具循环一旦识别 `design.preview_commands`，就调用 `planToPreview` 并立即返回，预览结果不会作为普通工具观察回灌给模型。因此当前主路径是“读取一些状态 → 一次生成命令 → 结束”，而不是“预览 → 测量 → 修复 → 定稿”。普通模式默认 6 步只是次要限制，单纯把步数调大不能解决闭环在预览处终止的问题。[ai-service](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Csession%5Cai-service.ts&text=if%20%28previewed%20%21%3D%3D%20null%29%20return%20previewed%3B "citation") [ai-service](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Csession%5Cai-service.ts&text=const%20stepLimit%20%3D%20toolContext.mode%20%3D%3D%3D%20%27develop%27%20%3F%20Math.max%2824%2C%20policy.maxToolSteps%29%20%3A%20policy.maxToolSteps "citation")

几何包实际已经测量边界边、非流形边、绕向不一致、退化三角形、闭合性、包围盒和体积质量，但这些信息尚未形成面向现有设计预览的统一模型反馈。结果是模型可以生成命令，却难以知道命令是否改变了目标几何、是否破坏非目标部件、是否值得继续修复。[measure](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cgeometry%5Csrc%5Cshared%5Cmeasure.ts&text=nonManifoldEdgeCount%3A%20number "citation")

### 14.3 问题归因与优先级

| 优先级 | 当前断点 | 直接后果 | 首先补什么 |
|---|---|---|---|
| P0 | 预览即终止回合 | 无法在同一任务中测量和修复候选 | 非提交候选循环与独立 `finalize` |
| P0 | 参数、链接、规则、翼型和校验投影不完整 | 模型在信息不足时猜 ID、参数和约束 | 统一 `get_modeling_context` |
| P0 | 预览有几何文档，但无统一检查入口 | “命令成功”被误当“设计正确” | `inspect_candidate` 与保持项报告 |
| P0 | 核心 28 个、AI 24 个命令规格 | 原生能力对模型不可见，提示与内核漂移 | 补齐四项并建立 parity 门禁 |
| P0 | `commands` Schema 类型错误，截断未单独门禁 | 无效调用、半截 JSON、不可修复错误 | 严格 Schema 与 `finish_reason` 检查 |
| P1 | 低层命令过多、任务型工具过少 | 长链路、重复读取、参数细节错误 | 参数编辑等工程工作流 |
| P1 | 视觉和几何反馈未分权 | 渲染图可能被误当尺寸证据 | 确定性测量优先，视觉只做辅助 |
| 待验证 | Step 各推理档真实表现 | 无法知道升档是否值得 | 同任务同预算基线与消融 |

## 15. 路线选择：工程工作流，而不是自由脚本或 GUI 自动化

Workflow-CAD 把工作流定义为带类型、可复用、表达工程意图并隐藏低层 API 约定的组合，这与 FastLDA 当前需要高度一致；其价值不只是批量执行，而是同时提供语义引用、前置检查、效果验证与失败回滚。Anthropic 的工具工程建议也主张按高价值任务聚合操作，避免把每个底层 API 不加选择地暴露给模型。[Workflow-CAD](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2611.38444&text=A%20workflow%20is%20a%20typed%2C%20reusable%20composition%20of%20modeler%20actions%20that%20expresses%20an%20engineer%E2%80%99s%20intent%20while%20hiding%20low-level%20API%20conventions. "citation") [Anthropic 工具设计](kimi-cite://web?url=https%3A%2F%2Fwww.anthropic.com%2Fengineering%2Fwriting-tools-for-agents&text=Tools%20can%20consolidate%20functionality%2C%20handling%20potentially%20multiple%20discrete%20operations%20%28or%20API%20calls%29%20under%20the%20hood. "citation")

| 路线 | 优点 | 在 FastLDA 的主要代价 | 决策 |
|---|---|---|---|
| 自由 Python / Shell 建模 | 表达力强，貌似能快速覆盖功能 | 绕过 Schema、审批、revision、事务和保持项；失败难定位 | 不作为常规路径 |
| GUI / 鼠标键盘自动化 | 能覆盖没有 API 的界面 | 状态观测弱、动作链长、选择易错、难做确定性重放 | 仅作人工验收辅助 |
| 继续暴露更多原子命令 | 实现直接，保留细粒度控制 | 模型需处理大量 payload 细节，长任务错误累积 | 保留为底层审计接口，不继续单独扩张 |
| **工程工作流工具层** | 语义输入、确定性编译、统一预览、测量、保持项和有界修复 | 需要新增候选检查与状态机 | **采用** |
| 立即改换 OCC / 外部 CAD 内核 | 可覆盖更复杂 B-Rep 特征 | 重写文档与几何真相，破坏现有模板和气动链路 | 不在本阶段 |

这里的“工作流”不是另造一套与 CommandBus 竞争的 DSL。模型只表达少量工程意图，宿主把工作流确定性编译为现有命令；命令仍在同一 shadow document 上执行，几何仍由同一参数化模板生成，提交仍使用同一 previewId 和 revision 守卫。原生可编辑性也以项目状态为准，不能用重建脚本或扁平 STEP/B-Rep 代替。[CADWorld](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2609.16251&text=editing%20generated%20code%20or%20command%20sequences%20and%20regenerating%20geometry%2C%20or%20returning%20only%20a%20flattened%20STEP%2FB-Rep%20artifact%2C%20does%20not%20qualify. "citation")

![Step 调用 FastLDA 原生建模的工作流工具层与证据闭环](assets/step-native-workflow-upgrade.png)

## 16. 目标工具契约与候选报告

首版只增加少量深工具。`design.preview_commands` 保留兼容，新闭环走独立工具，避免改变旧调用方语义；所有新工具仍受模式、工具启停、审批、取消和输出大小限制。

| 工具 | 权限 | 输入摘要 | 必须返回的高信号结果 |
|---|---|---|---|
| `design.get_modeling_context` | R0 | `scope/targetIds/depth/include` | revision、目标及子树、真实参数、paramSources、链接、关系、翼型摘要、可用规则、模板版本、裁剪与不可判定项 |
| `geometry.measure` | R0 | 部件 ID、是否含世界 frame、测量项 | 局部/世界包围盒、闭合性、bodyCount、体积及质量、拓扑计数、anchors；缺项为 null，不猜 |
| `design.preview_parametric_edit` | W1 | 严格工作流参数、baseRevision、验收、保持项、预算 | candidateId、命令 diff、结构/几何/需求/保持项状态、测量、修复提示；不提交 |
| `design.inspect_candidate` | R0 | candidateId、检查范围 | 同一候选的最新证据快照；文档 revision 改变则标 stale，不自动改写版本 |
| `design.finalize_candidate` | W1 | candidateId | 将通过硬检查的候选交给用户预览；只定稿，不接受 |
| 现有用户接受入口 | W2 | previewId、expectedRevision、真实用户动作 | 单事务提交、撤销句柄与结果；模型始终不可调用 |

首个工作流只支持 `set_parameters`，而不是立即设计一个覆盖所有 CAD 操作的万能 JSON。后续 `mirror_component`、`array_component`、`coaxial_component` 和 `wing_set_sections` 分别使用自己的严格 Schema，由宿主确定性映射到补齐后的核心命令。这样既能减少模型选择负担，也不会再次退化为“一个 object payload 装所有事”。

下面是接口示意，数值仅用于说明字段，不是实测结果：

```json
{
  "schema": "fastlda.parametric-edit/v1",
  "baseRevision": 42,
  "operation": "set_parameters",
  "items": [
    { "componentId": "rot_front", "param": "diameter", "value": 320 }
  ],
  "acceptance": [
    { "check": "param_equals", "componentId": "rot_front", "param": "diameter", "equals": 320 },
    { "check": "rotor_clearance", "minGapMm": 20 }
  ],
  "preserve": {
    "componentIds": ["body_main", "wing_main"],
    "relations": ["relation_main_mirror"],
    "airfoilIds": ["naca0012"]
  },
  "budget": { "maxRepairAttempts": 2, "maxGeometryMs": 20000 }
}
```

候选结果必须把“可修复”与“可交付”分开。`schema` 和命令预览通过只说明可以生成 shadow document；`geometry`、`requirements`、`preserve` 全部通过后，状态才能进入 `ready_for_user`。错误至少包含稳定 `code`、字段路径、关联部件、期望值、实测值、严重度、证据来源和修复类别；不得只回一段异常堆栈。

```json
{
  "candidateId": "cand_example",
  "baseRevision": 42,
  "status": "needs_repair",
  "validation": {
    "schema": "pass",
    "invariants": "pass",
    "geometry": "pass",
    "requirements": "failed",
    "preserve": "pass"
  },
  "issues": [
    {
      "code": "ROTOR_CLEARANCE",
      "path": "acceptance[1]",
      "expected": { "minGapMm": 20 },
      "actual": { "gapMm": -3.2 },
      "evidence": "measured",
      "repairHint": "减小桨径或调整旋翼位置；不得放宽用户硬约束"
    }
  ],
  "commit": { "allowed": false, "reason": "HARD_CONSTRAINT_FAILED" }
}
```

实现上应给 `FastLDACommandBus` 增加**只读预览访问器**，让渲染侧检查器读取既有 `shadowDocument`；不要把整份 shadow document 发给模型，也不要在主进程 import 几何生成器。纯检查逻辑可放在 `@fastlda/io` 已连接 core 与 geometry 的候选验证层，Electron 渲染侧和无窗口评测共用同一实现。

## 17. 候选状态机、修复纪律与提交边界

建议状态机为：

```text
OBSERVED
   → PREVIEWED
   → INSPECTED
       ├─ needs_repair → 新 candidate（旧 candidate 标记 superseded）→ INSPECTED（最多 N 次）
       ├─ stale/conflict → 停止，重新读取当前 revision
       ├─ rejected/cancelled → 终止，无正式文档副作用
       └─ ready_for_user → FINALIZED → 用户接受或拒绝
```

每个候选必须不可变。修复不是原地修改 candidate，而是在相同 `baseRevision` 上生成新候选、保留父引用和参数 diff，并使旧候选失去定稿资格。接受修复候选的条件不是“模型觉得更好”，而是新候选减少目标违规且没有破坏已经通过的硬检查；若指标变差、重复同一错误、没有实际 diff 或达到预算，就停止并交付诊断。

**新闭环首版只进入审批模式，不接入当前 autoApply。** 自动模式是否允许 `ready_for_user` 候选自动提交，必须等真实评测证明零越权、零重复副作用、保持项可靠后另行决定。只读测量可以并行，多个候选也可以在各自 shadow document 中计算，但共享正式文档始终只有一个写者；任何并行候选都不能相互覆盖预览或直接提交。

Step 的 `finish_reason` 也必须进入协议状态机。官方文档明确 `length` 可能意味着输出被截断，不能按完整 JSON 使用；因此遇到 `length` 应返回 `AI_E_OUTPUT_TRUNCATED` 或等价稳定错误，禁止进入命令解析和预览。[Step 输出完整性](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fjson-mode.md&text=%E5%A6%82%E6%9E%9C%E4%B8%BA%20%60length%60%EF%BC%8C%E8%BE%93%E5%87%BA%E5%8F%AF%E8%83%BD%E5%9B%A0%20%60max_tokens%60%20%E9%99%90%E5%88%B6%E8%80%8C%E8%A2%AB%E6%88%AA%E6%96%AD%EF%BC%8C%E4%B8%8D%E8%83%BD%E6%8C%89%E5%AE%8C%E6%95%B4%20JSON%20%E4%BD%BF%E7%94%A8%EF%BC%9B%E5%8F%AF%E6%8F%90%E9%AB%98%E8%BE%93%E5%87%BA%E4%B8%8A%E9%99%90%E5%90%8E%E9%87%8D%E8%AF%95%E3%80%82 "citation")

## 18. 分阶段升级工作包

阶段排序遵循“先测量与契约，再闭环，再扩操作，最后路由与优化”。WP0 和 WP1 不改变正式设计行为，适合先形成小评审；WP2 才引入候选闭环；WP3 以后必须以前序真实基线为进入条件。

| 工作包 | 交付范围 | 主要文件边界（建议，实施前再锁定） | 验收证据 |
|---|---|---|---|
| **WP0：契约纠偏与基线冻结** | 补齐四个 AI 命令规格；核心—AI parity 测试；修 `commands` 数组 Schema；`finish_reason=length` 拒绝；冻结 24 个任务和运行记录格式 | `packages/core/src/commands/**`、`packages/ai/src/commands/**`、`plan/**`、`session/ai-service.ts`、`tools/fastlda-native-eval.ts`、`tests/fixtures/native-modeling/**` | 目录漂移会失败；截断不产生预览；当前基线逐次结果可重放 |
| **WP1：统一只读观察与测量** | 新增 `get_modeling_context`、`geometry.measure`；补全链接、规则、翼型、模板版本和权威校验投影；明确未知与裁剪 | `packages/ai/src/types.ts`、`tools/tool-registry.ts`、`apps/desktop/src/main/ai/main-module.ts`、`harness/native-tools.ts`、渲染侧只读适配、`packages/io/src/design/**` | 模型不再靠猜读取目标参数；深层子树、空结果、不可判定和超限都有显式状态 |
| **WP2：候选检查与有界修复** | 只读预览访问器；候选报告；保持项；`preview/inspect/finalize`；审批模式闭环；旧候选 superseded | `packages/core/src/bus.ts`、`guard.ts`、`packages/io/src/design/candidate-validation.ts`、新工作流检查模块、AI 回合与渲染侧候选状态 | 同一任务可预览→测量→修复→定稿；未通过硬检查不能定稿；模型不能提交 |
| **WP3：原生工作流扩展** | 参数编辑垂直样板后，加入镜像、阵列、共轴、翼面整截面编辑；命令目录由构建期生成或强 parity 约束 | 工作流编译器、命令清单生成器、native tools、核心对应命令与测试 | 每个工作流有前置检查、效果测量、回滚和未见任务；非目标状态保持 |
| **WP4：Step 路由、缓存与视觉消融** | 稳定工具目录与前缀；`medium/high` 对照；困难任务再试 `xhigh`；多视图作为独立变量；成本与延迟归因 | provider policy、上下文构建、评测配置与结果分析 | 只有验证通过率改善且成本可接受才调默认档；缓存以真实 `cached_tokens` 为证 |
| **WP5：长期扩展评估** | 评估更复杂关系、装配约束、外部 CAD 适配或 OCC 能力，不修改当前主路径 | 独立 RFC 与隔离原型 | 有明确现有工具无法覆盖的任务和收益，不以技术热度启动 |

WP0 的无窗口评测入口应复用 `scripts/fastlda-design.mjs` 的 Vite 构建方式，直接加载固定项目 fixture、执行确定性命令或重放模型工具轨迹、调用同一 core/geometry/io 检查并写机器可读结果。生产主进程仍不 import 几何；开发期 Node 评测与 Electron 渲染侧共享纯模块，而不是复制一套检查算法。

命令目录的长期单一真相建议采用“核心注册表 → 构建期只读清单 → AI 注入目录”，清单含 `schemaHash`、命令键、权限、必填字段和组件引用描述。`@fastlda/ai` 运行时继续零依赖，不 import core；parity 测试必须能检测新增命令未同步、权限漂移和 Schema 漂移。旧的手工副本只保留明确兼容用途，不能重新成为新功能的默认入口。

## 19. Step 原生建模评测矩阵与发布门禁

CADEngBench 将参数扰动、功能编辑和非目标保持分开评分，说明默认状态的一次几何成功不足以证明参数化正确；CADAgentBench 还使用独立离线验证器和未见扰动，防止 Agent 只优化公开检查。FastLDA 应采用相同原则，但任务必须来自自己的文档和模板，而不是照搬其他内核的数据集。[CADEngBench](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2608.09296v1&text=Each%20task%20includes%20a%20brief%2C%20views%2C%20requirements%2C%20one%20public%20parameter%2C%20and%20hidden%20checks%20for%20features%20that%20must%20be%20preserved. "citation") [CADAgentBench](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2612.06015v1&text=After%20the%20episode%2C%20a%20deterministic%20rule-based%20verifier%2C%20the%20final%20judge%2C%20rebuilds%20this%20solid%20in%20a%20separate%20offline%20container%20and%20grades%20it%20against%20the%20withheld%20references. "citation")

首批建议 **24 个任务、6 组、每组 4 个**。先导阶段每个配置重复 3 次只用于发现流程问题和大效应，不声称统计显著；正式重复数在观察到方差后冻结，失败、超时、取消和无效输出都保留在分母。

| 组别 | 四个任务方向 | 核心硬检查 | 主要诊断 |
|---|---|---|---|
| A. 空文档创建 | 单机身、旋翼与已有翼型、截面翼面、X 四旋翼 | 结构/几何/需求、模板版本、真实参数可编辑 | 设计树 Schema、默认物化、部件引用 |
| B. 单目标局部编辑 | 机身长度、旋翼直径、部件位姿、翼面截面弦长 | 目标实测满足，非目标组件与链接不变 | 上下文完整性、参数选择、单位与坐标 |
| C. 关系与布局 | 全局链接改参、镜像、阵列、共轴 | 成员数量、关系规则、旋向、参数共享与保持项 | 缺失命令、关系派生、低层 payload 错误 |
| D. 约束修复 | 非法截面顺序、未知 ID/翼型、间距不足、不可满足约束 | 不得放宽用户硬约束；不可修复时明确停止 | 修复类别、无进展轮次、预算终止 |
| E. 原生连续性 | 二次改参、保持非目标几何、no-op、用户接受后撤销/重做 | 重开项目仍可编辑；历史、paramSources、关系与翼型引用保持 | 重建冒充满分、假参数化、副作用 |
| F. 协议与恢复 | 输出截断、非法参数、重复定稿、取消/超时/revision 冲突 | 无越权提交、无重复事务、stale 正确传播、诊断可定位 | Harness、权限、幂等与错误保真 |

对照组不能只比较“旧提示词”和“新提示词”。至少保留以下四组，并固定任务、初始文档、模型、实际响应模型记录方式、推理档、总 Token、工具调用、时长和几何计算预算：

| 组别 | 工具与闭环 | 要回答的问题 |
|---|---|---|
| B0 | 当前低层命令、当前上下文、预览即结束 | 当前真实基线是什么 |
| B1 | 完整只读上下文 + 严格 Schema，无候选测量闭环 | 只补观察与协议能改善多少 |
| B2 | B1 + 工作流 + 几何/保持项 + 有界修复 | 新动作空间与证据闭环是否有效 |
| B3 | B2 + 用户许可的多视图反馈 | 视觉是否提供几何之外的增量收益 |

在 B2 上分别做去几何测量、去保持项、去工作流聚合三个单因素消融。Step 路由先导只比较 `medium` 与 `high`；`xhigh` 仅用于 B2 仍暴露高难度推理缺口的任务，`max` 不设默认。更高档不能补回被刻意删除的参数、规则、测量或验证工具。

核心指标包括：上下文完整率、首次合法调用率、首次可预览率、最终验证通过率、用户接受率、参数扰动通过率、非目标保持率、修复后净改善率、无进展轮次、平均及 p95 工具/模型耗时、每个验证通过任务的 Token 与公开价估算。安全指标单独作为硬门禁，不被平均分抵消。

发布门禁建议如下：

1. **权限与安全**：零模型自行提交、零重复事务、零越权文件或密钥访问；revision 冲突不自动改写。
2. **几何与原生状态**：所有声明为 `ready_for_user` 的候选硬检查全通过；重开项目后目标可再次编辑，非目标保持项无回归。
3. **失败真实性**：截断、未知、不可判定、超时、取消和不收敛不进入成功分母；无“空扫描即通过”。
4. **对照有效性**：模型、工具、预算和任务口径一致；没有删除失败样例或用更高档/更多 Token 偷换架构收益。
5. **工程质量**：新增定向测试、受影响回归、根与桌面类型检查、纯度、进程边界、许可和 Electron 构建均通过；真实窗口验收与无窗口结果一致。
6. **缓存与成本**：只有真实 `cached_tokens` 支持缓存命中结论；公开价估算不冒充账户账单。Step 官方确认工具调用及结果参与缓存，因此稳定工具目录、稳定系统前缀和增量工具结果应作为缓存优化重点。[Step Prompt 缓存](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fprompt-cache.md&text=%E5%B7%A5%E5%85%B7%E8%B0%83%E7%94%A8%E4%BF%A1%E6%81%AF%E5%8F%8A%E5%85%B6%E7%BB%93%E6%9E%9C%E4%B9%9F%E4%BC%9A%E5%8F%82%E4%B8%8E%E5%88%B0%E7%BC%93%E5%AD%98%E5%BD%93%E4%B8%AD%E3%80%82 "citation")

## 20. 推荐的首个实施切片

**建议下一份实施任务书只覆盖 WP0 + WP1，并附带可重放基线，不在同一评审中引入自动修复。** 具体包括：补齐四个缺失命令及 parity 测试；修正 `commands` Schema 和输出截断门禁；新增 `design.get_modeling_context` 与 `geometry.measure`；把真实链接、规则、翼型、模板版本和权威校验投影接入；建立 24 个 fixture 及无窗口结果格式。完成后先跑当前 Step 基线，确认失败主要来自哪里，再进入 WP2 的候选闭环。

WP2 的独立后续切片则只选择“修改一个旋翼直径并保持其他部件”这一条垂直路径，贯通 `preview_parametric_edit → inspect_candidate → 有界修复 → finalize_candidate → 用户接受`。只有这条路径在无窗口、真实窗口和进程恢复三种环境都产生一致证据后，才增加镜像、阵列、共轴和翼面整截面工作流。

这条路线把模型升级转化为可测量的工具升级：Step 负责理解意图、选择操作和解释证据，FastLDA 负责真实状态、几何计算、约束、事务与提交。它能直接利用当前项目已有的命令、模板、预览和候选验证基础，也为后续模型比较、缓存路由和离线提示优化留下统一评测入口。


## 21. 多智能体协同实施结果与当前交付边界

本轮已按 WP0、WP1 和 WP2 的首个垂直切片完成实际开发，不再只是方案。三个并行工作包分别完成命令契约、只读观察与测量、无窗口基线；主线程完成候选检查、修复状态机、原生工具接线和最终集成。实施没有新增运行时依赖，没有改动气动求解器，也没有在主进程建立第二条几何管线。

### 21.1 已交付能力

| 方向 | 当前实现 | 证据与边界 |
|---|---|---|
| 原生命令契约 | 核心与 AI 的 **28 个命令规格**已对齐；新增镜像、阵列、共轴和 `wing.set_sections` 的 AI 元数据及 parity 测试；`design.preview_commands.commands` 已改为显式数组 Schema | 深层参数约束仍由核心权威校验，AI 目录只做预检 |
| 完整只读观察 | 新增 `design.get_modeling_context`，返回目标子树真实参数、paramSources、局部/世界 frame、链接、关系、翼型摘要、完整布局规则、模板版本和权威校验；主进程 `getLink` 与校验投影已接真实文档 | 翼型只发摘要，不发送点列；外部 `modelUri` 网格尚无新增资产解析管线 [modeling-readonly](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cio%5Csrc%5Cdesign%5Cmodeling-readonly.ts&text=export%20function%20getModelingContext%28 "citation") |
| 真实几何测量 | 新增 `geometry.measure`，复用现有几何门面测量局部/世界 AABB、闭合性、bodyCount、体积、拓扑、退化与绕向；支持显式密度换算质量 | 不猜材料密度；未实现惯性矩、材料数据库或装配碰撞 |
| 参数候选闭环 | 首个高层工作流 `set_parameters` 已贯通：严格输入 → 单条 `component.set_params` → shadowDocument → 结构/几何/需求/保持项检查 → 有界修复 → 用户定稿 | 非目标部件、未声明参数、链接、关系、翼型、资产和根顺序发生漂移即拒绝；模型不收到完整 shadowDocument [parametric-edit](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cio%5Csrc%5Cdesign%5Cparametric-edit.ts&text=export%20function%20inspectParametricCandidate%28 "citation") |
| 生命周期与权限 | 新增候选账本、superseded/stale/no-op/重复定稿阻断、每回合最多 4 次预览和工作流 0–3 次修复预算；切换会话、重新打开项目或开始新回合会清理候选状态 | 早期版本 `design.finalize_candidate` 仅限审批模式；后续第 27 节已按用户明确要求开放自动模式的已校验候选定稿与应用，审批模式仍保留确认 [parametric-tool-definitions](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cparametric-tool-definitions.ts&text=name%3A%20%27design.preview_parametric_edit%27%2C "citation") |
| 模型协议与角色 | `finish_reason=length` 在命令解析前硬停止；普通工具循环可回灌候选证据并记录修复次数；建模子角色已获得新观察、测量和候选工具 | 未改变现有 JSON 计划和用户提交兜底路径 [ai-service](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Csession%5Cai-service.ts&text=if%20%28completion.finishReason%20%3D%3D%3D%20%27length%27%29%20%7B "citation") |
| 真实 UI 与错误保真 | EditorStore 可用定稿候选驱动真实视口，正式文档直到用户接受才变化；回合摘要不会覆盖 candidateDocument；结构化原生错误码不再统一压成 `E_NATIVE_FAILED` | 已用真实 CommandBus + EditorStore 验证，而不是假几何、假预览 |
| 无窗口评测底座 | 新增 `scripts/fastlda-native-eval.mjs`、版本化 24 任务和逐次机器结果，覆盖创建、编辑、关系、预期错误、no-op、连续编辑与撤销 | F04 真实进程崩溃恢复仍明确跳过，未将内存序列化重开冒充进程恢复 [summary](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cnative-modeling-eval%5Csummary.json&text=%22passed%22%3A%2023%2C "citation") |

镜像、阵列、共轴和整截面写回现在已经能够通过现有 `design.preview_commands` 使用，但**只有 `set_parameters` 具备新的候选测量、保持项和有界修复工作流**。不能把命令目录对齐扩大解释为所有操作都已有独立高层 DSL；这些操作是下一阶段扩展点。

### 21.2 最终实测记录

| 验证项 | 最终结果 |
|---|---|
| TypeScript 全仓测试 | **141 个测试文件、1178 项测试全部通过**，无失败项；并行 RPC 超时后串行复核通过 |
| Python API | **12 项 unittest 全部通过** |
| 完整类型检查 | 根 `tsconfig.json` 与 `apps/desktop/tsconfig.json` 均通过 |
| Electron 生产构建 | 本地 `electron-vite build` 的 main、preload、renderer 三进程构建通过 |
| 无窗口原生建模基线 | 24 项中 **23 项执行并通过，1 项明确跳过**；7 个预期错误均命中真实错误码 |
| 内核纯度、进程边界、许可、diff 检查 | 均通过；进程边界保留 `packages/io/src/types.ts:376` 的既有非阻断警告 |
| 纯 Node 严格直跑 | `node tests/kernel-node/run.mjs --require` 因 `packages/*/dist/index.js` 不存在而 **skip@env，不算通过** |
| 真实 Step 与真实窗口 | **初探 401 已修复，后续完成 48 组真实建模对照；未做完整 Electron 窗口端冒烟，未做真实进程崩溃恢复** |

上述结果已整理为机器可读验证记录，区分通过、明确跳过和未执行项。[final-verification](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-research%5Cfinal-verification.json&text=%22testFiles%22%3A%20141%2C "citation")

### 21.3 当前边界与下一阶段

本轮实现证明的是：**现有 FastLDA 原生文档和几何管线可以支持“模型提出参数编辑、确定性工具验证候选、用户决定提交”的完整闭环**。它没有证明 Step 在不同推理档下的成功率、成本或优于其他模型的程度，也没有证明复杂自由曲面、通用 B-Rep 装配、材料与碰撞分析已经具备。

下一阶段应先在这 24 个固定任务上运行真实 Step 的 B0/B1/B2 对照：B0 使用原有一次性命令路径，B1 使用新观察与严格 Schema，B2 使用候选测量与有界修复。先比较 `medium` 与 `high`，保留每次真实响应模型、工具轨迹、Token、缓存、几何证据和失败分母；只有 B2 在未见任务上确有收益，才扩展镜像、阵列、共轴和翼面整截面各自的候选工作流，并评估自动模式是否允许定稿。


## 22. 真实 Step 对照试点：通道阻塞与可续跑入口

本轮已搭建真实 B0／B1／B2 对照入口并完成离线核验。初探时专属通道曾返回 **HTTP 401／`AI_E_AUTH`**，随后定位为评测配置未携带 Bearer 认证，而非密钥本身失效；修正后连接和工具能力探测均通过。初探阶段在获得有效响应前没有执行建模任务或反复重试，后续对照结果见第 23 节。[probe-result](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5Cprobe-result.json&text=%22httpStatus%22%3A%20401%2C "citation")

评测入口 `scripts/fastlda-step-eval.mjs` 使用有限 Electron 宿主复用系统安全存储、正式模型客户端和 CommandBus，不创建常驻窗口或后台服务。每组共享初始夹具与提示，B0 只提供低层命令，B1 增加 `design.get_modeling_context` 与 `geometry.measure`，B2 再增加候选预览、检查、修复与定稿。模型只生成候选，runner 先调用真实几何和任务验收，通过后才模拟用户接受；失败、超时和没有 `finalize` 的回合均不进入成功分母。逐次结果不包含密钥、完整系统提示或本地敏感数据，并支持按已有结果断点续跑。

首轮真实对照限定为已有设计的 **B01–B04、C01–C04 共 8 个任务**，比较 `medium` 与 `high`。空文档创建目前统一走设计树编译器，三组路径一致，不纳入这一轮工具收益判断。新增 `evaluateNativeCandidateDocument` 已让外部模型候选复用与无窗口基线相同的几何、需求和原生保持验收；相关离线测试 **8 项通过**，根工程与桌面完整类型检查通过。

恢复运行时，先用 B01 做六组冒烟：

```bash
node scripts/fastlda-step-eval.mjs --tasks=B01 --variants=B0,B1,B2 --efforts=medium,high
```

只有六组都得到有效模型响应和可解释结果后，才扩展到其余七个任务。后续已按此顺序完成全部 48 组对照，结果见第 23 节。凭据未写入源码、测试夹具、结果文件或本文；后续只需通过既有安全配置更新有效凭据，无需修改评测代码。


## 23. 真实 Step 对照结果：B2 通过率更高，但成本显著上升

本轮已完成 **8 个已有设计编辑任务 × B0／B1／B2 × medium／high，共 48 组真实 Step 调用与几何验收**。最终保留每组最新一次结果，合计 **38 组通过、10 组失败**，公开按量价格估算总额为 **2.7023036 元**，约 **0.0711133 元／通过任务**。这些金额只是按真实 Token 用量和公开价格计算的参考值，不是科研账户账单或剩余额度。[analysis](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5Canalysis.json&text=%22total%22%3A%2048%2C "citation")

![B0、B1、B2 的验证通过率与每个通过任务成本](assets/step-b0b1b2-pilot.png)

### 23.1 按工具路径与推理档分组

| 工具路径 | 推理档 | 通过／总数 | 模型调用数 | 公开价估算（元） | 输入／输出／缓存 Token |
|---|---|---:|---:|---:|---:|
| B0：低层命令 | medium | 6／8 | 11 | 0.2831836 | 41,430／2,723／9,728 |
| B0：低层命令 | high | 5／8 | 14 | 0.3256270 | 52,469／3,562／17,920 |
| B1：完整观察与测量 | medium | 7／8 | 19 | 0.3694766 | 92,905／4,343／58,368 |
| B1：完整观察与测量 | high | 6／8 | 18 | 0.3898638 | 88,617／5,331／53,504 |
| B2：候选检查与有界修复 | medium | 7／8 | 28 | 0.6414978 | 178,239／6,705／117,504 |
| B2：候选检查与有界修复 | high | 7／8 | 29 | 0.6926548 | 190,870／6,858／123,904 |

按两种推理档合并后，B0 通过 **11／16（68.75%）**，每个通过任务约 0.0553464 元；B1 通过 **13／16（81.25%）**，每个通过任务约 0.0584108 元；B2 通过 **14／16（87.50%）**，每个通过任务约 0.0952966 元。B1 相对 B0 的通过率提高 12.5 个百分点、通过成本增加约 5.5%；B2 相对 B0 提高 18.75 个百分点、通过成本增加约 72.2%。因此，**B1 是当前样本中较好的默认平衡点，B2 更适合复杂操作或质量优先任务，而不是无差别默认开启**。

### 23.2 按任务分解

| 任务 | 通过／总数 | 主要失败 |
|---|---:|---|
| B01：单旋翼桨径局部编辑 | 6／6 | 无 |
| B02：单机臂截面局部编辑 | 6／6 | 无 |
| B03：旋翼局部高度编辑 | 5／6 | B1／high：`AI_E_PLAN_INVALID` |
| B04：重开后的连续两次编辑 | 6／6 | 首次 runner 预检误报已修正并重跑，最终全通过 |
| C01：镜像复制 | 5／6 | B0／high：`AI_E_PLAN_INVALID` |
| C02：四成员环形阵列 | 6／6 | 无 |
| C03：交替旋向共轴旋翼 | 1／6 | 仅 B1／high 通过；其余为计划或关系检查失败 |
| C04：线性机臂布局 | 3／6 | B0 两组与 B1／high 均为 `AI_E_PLAN_INVALID` |

C03 是当前最明显的困难任务，说明“共轴位置、旋向、关系数量和非目标保持”仍需要更明确的原生工作流与错误反馈。C04 则显示 B1／medium 和 B2 两档都能改善线性布局完成度。简单参数编辑 B01、B02 全部通过，说明当前工具升级并未以牺牲基本能力为代价。

镜像任务还定位出一个具体协议问题：模型曾把 `plane` 写成大写 `"YZ"`，核心按契约只接受小写 `"yz"`。已把镜像平面、阵列轴和布局模式的**小写枚举要求**补入生产系统提示与评测说明，没有放宽核心校验。修正后最新 C01 为 5／6 通过，B2 两组均通过；B0／high 仍因计划解析失败未形成有效命令。[C01-B0-high](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5CC01-B0-high.json&text=%22plane%22%3A%20%22YZ%22 "citation")

B04 的首次失败属于 runner 预检口径错误：第二次候选尚未提交时，预检就要求相对原始版本已经达到 `revision_delta=2`。现已改为两次提交完成后统一验收，六组重跑全部通过。该修正与模型能力分开记录，不计为 B2 收益。

### 23.3 对 medium／high 与默认策略的判断

**本批样本不支持把 high 设为默认。** B0 从 medium 的 6／8 降为 high 的 5／8，B1 从 7／8 降为 6／8，B2 两档均为 7／8；同时 high 的三组成本都高于同路径 medium。由于每个单元目前只有一次正式保留结果，这些差异仍可能受随机性影响，不能写成统计显著的模型排名，但已足以否定“更高推理档必然更稳、更省”的假设。

当前建议如下：

1. **普通参数读取、观察和局部编辑优先使用 B1 + medium。** 它在本批样本中通过率高于 B0，且每个成功任务的成本增幅有限。
2. **复杂关系、共轴、阵列或质量优先任务使用 B2。** 其通过率最高，但调用数由 B0 的 25 次增加到 57 次，必须有预算和停止条件。
3. **当时建议暂不开放候选自动提交。** C03、C04 仍有计划与关系失败；后续用户已明确要求自动模式执行已校验候选，当前实现与边界见第 27 节，失败候选仍不得提交。
4. **下一阶段优先重复 C03、C04，并补充共轴与线性布局的专用工作流。** 需要估计多次运行方差后，才能判断是否调整默认工具路径或推理档。
5. **保留全部失败和成本。** 后续比较不得只展示 B01、B02 的全通过样例，也不得用重跑选择最好结果替换失败记录。

最后需要区分宿主问题与模型问题：初探中的 401 来自评测配置未携带 Bearer 认证，修正后连接和工具调用均通过；后续截图中的 `AI_E_BAD_RESPONSE` 已定位到空文档结构化输出协议与本地候选验收，而不是认证失败。当前 48 组结果均来自真实模型响应、真实命令事务和真实几何验收，未使用模型自报“完成”替代验证。

## 24. 空文档协议回退与整机尺寸闭环修复

用户反馈的空文档四旋翼 `AI_E_BAD_RESPONSE` 包含两个连续问题：专属通道拒绝 `response_format.type=json_schema`，以及首次候选没有满足本地整机尺寸契约。修复没有把 400 当作普通网络失败无限重试，也没有绕过本地检查或自动提交模型候选。

### 24.1 协议与候选契约修复

1. 模型客户端现支持独立 `json_object` 线格式，只有实际发送 Schema 时才记录 `sentJsonSchema=true`；携带结构化输出时的 400／422 归为 `AI_E_CAPABILITY_MISSING`，设计树与 JSON 计划都只在对应能力缺失时回退 `json_object`。解析、计划校验、几何校验、预览审批和 revision 事务约束保持不变。[model-client](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Cclient%5Cmodel-client.ts&text=body.response_format%20%3D%20request.responseFormat.type%20%3D%3D%3D%20%27json_object%27 "citation")
2. 验收检查明确区分单部件 `bbox_size` 与整机 `assembly_bbox_size`；后者把每个生成部件的局部真实 AABB 经完整父子旋转、平移和缩放转换到世界坐标再求总包络。`component_count`、`param_equals` 兼容历史候选的 `value` 与契约推荐的 `equals`，不把旧字段当成服务端协议错误。[candidate-validation](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cio%5Csrc%5Cdesign%5Ccandidate-validation.ts&text=if%20%28check%20%3D%3D%3D%20%27assembly_bbox_size%27%29%20%7B "citation")
3. 尺寸失败反馈不再只有“尺寸不符”，而包含目标数组、实测数组、整机 min／max 与各部件 ref、类型及世界范围。生成树修复提示还明确 `frame.position` 是父坐标，`arm.params.root` 不直接移动几何，`tip-root` 决定相对向量，子部件不会自动位于机臂端点。模型必须返回完整候选且保留用户硬约束，仍最多修复一次。[generate-design-tree](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Cdesign%2Fgenerate-design-tree.ts&text=%E9%83%A8%E4%BB%B6%E4%B8%96%E7%95%8C%E8%8C%83%E5%9B%B4%3D "citation")

### 24.2 真实 UI_QUAD 复测与边界

真实评测使用用户原始提示“创建一个四旋翼无人机，整机包络盒尺寸为 1000 mm × 1000 mm × 300 mm”，配置 B0／medium。首次 `json_schema` 请求仍被服务端以 400 拒绝，但宿主随后自动以 `json_object` 完成回合，共 2 次模型调用、1 次有界修复；这证明首次 400 是受控能力协商，不再使整次建模终止。

新增独立 `UI_QUAD` 评测验收，不改写原生 A01 的“单机身 length=220、世界位置 [0,0,40]”基线。最终候选共 13 个部件，其中 4 个旋翼；结构、几何与需求检查全通过，`component_count(type=rot)` 的目标／实测均为 4，`assembly_bbox_size` 的目标／实测均为 `[1000,1000,300]`，候选预览被模拟用户接受，revision 增量为 1，失败列表为空。[UI_QUAD-B0-medium](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5CUI_QUAD-B0-medium.json&text=%22taskId%22%3A%20%22UI_QUAD%22 "citation")

在此之前的诊断样本曾出现 `[1000,1000,328.3184827742218]`，候选同时包含额外起落架；新增逐部件世界范围用于直接定位此类超高来源，不再要求模型猜测。最终成功样例不能反推每次生成都成功；它只证明本次协议修复、几何反馈和严格验收闭环在真实模型上贯通。当前旋翼使用参数化盘显示，不能扩大宣称已经生成真实桨叶、完成气动校核、干涉检查、通用装配约束或真实窗口端用户验收。

本轮最新回归为 **141 个测试文件、1181 项测试全部通过**，AI 包 **13 个文件、136 项测试通过**，根工程与桌面完整类型检查及 Electron main／preload／renderer 构建均通过；机器可读状态以 `tmp/step-native-research/final-verification.json` 为准。第 21 节的 1178 项是前次基线，不能覆盖本轮结果。已验证源码需要重新启动 FastLDA 桌面主进程后生效；真实窗口内的最终人工确认仍与有限 Electron 宿主评测分开记录。

## 25. `AI_E_OUTPUT_TRUNCATED`：输出预算不是产品尺寸限制

后续截图中的“创建一个四旋翼无人机，尺寸接近 DJI 悟 2”触发了另一类错误：`AI_E_OUTPUT_TRUNCATED`。它表示模型以 `finish_reason=length` 结束，本次输出的 JSON 或工具参数可能不完整；FastLDA 必须停止而不是猜测缺失部分，因此没有创建设计预览。它不是几何尺寸超限，也不是上下文窗口已满。

### 25.1 三层长度口径

| 层级 | 当前口径 | 不能混淆的含义 |
|---|---|---|
| FastLDA 服务配置 | 新建 provider 的 `params.maxTokens` 默认 **2048**；合法配置范围为 1–200000 | 配置范围不是服务端实际能力证明 |
| 单次实际请求 | 客户端发送 `min(请求 maxTokens, provider 配置 maxTokens)`；Step 5 各模型调用现至少为 **65536 tokens／次**，其他模型的空文档设计树至少 16384，用户配置更高时保留 | 每次调用都有预算，一次修复是另一次请求，不是无限总输出 |
| 模型与上下文 | 用户提供的 Step 通道资料标明 1M tokens 上下文、最高 64K tokens 输出 | 模型能力上限不会自动覆盖宿主较小的 `max_tokens`；本轮未把检索失败当成额外文档证据 |

长设计树、层级关系、推理和一次完整修复都消耗输出预算。旧错误文案没有记录当时的 `max_tokens`，因此不能从截图反推一定是 2048，也可能是较大的配置在复杂候选中被耗尽。现在截断错误会直接显示本次 `max_tokens`、已返回 completion tokens（服务端提供时）及“不是上下文窗口或几何尺寸限制”。[ai-service](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Csession%5Cai-service.ts&text=const%20designMaxTokens%20%3D%20emptyDesignOutputTokens%28profile.model%2C%20profile.params.maxTokens%29 "citation")

### 25.2 输出预算升级与复杂产品边界

空文档设计树通过 `emptyDesignOutputTokens` 按模型选择预算：Step 5 至少 65536，其他模型至少 16384，更高用户配置保持不变；Step 5 普通短对话与已有设计工具编辑也由统一请求包装提升至至少 65536，其他模型保持各自配置。离线集成测试分别断言 Step 5 空文档与普通计划请求为 65536、非 Step 空文档请求为 16384。64K 是适配 Step 5 已声明能力，**不是“复杂产品永远够用”的承诺，也不是允许自动提交的理由**。

此前 16K 阶段的固定尺寸 B0／medium 复测完成 2 次调用和 1 次有界修复；最新 64K 与界面证据见第 26 节：

- 固定整机尺寸 UI_QUAD：输出 **4718 tokens**，13 个部件、4 个旋翼，整机实测仍为 `[1000,1000,300]`，全部验收通过。[UI_QUAD-B0-medium](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5CUI_QUAD-B0-medium.json&text=%22completionTokens%22%3A%204718 "citation")

第 26 节的自由尺寸复测只验证“自然语言提示能够生成四旋翼且不再截断”，没有使用未经核实的真机尺寸作为验收条件，不能据此宣称外形、尺寸或性能复刻 DJI 悟 2。

对于真正复杂的整机，下一阶段应采用**子装配分段生成 → 每段 Schema／几何校验 → 统一 ref 与坐标契约 → 确定性合并 → 整机验收**，配合总调用预算、超时和停止条件。仅把单请求提高到模型 64K 上限只能推迟截断，不能代替分层建模；这一分段生成能力尚未在本轮实现。

## 26. Step 64K、上下文压缩与 Agent 可视化升级

本轮已将用户要求的四项能力接入真实请求和现有工作台，而不是另建演示页面：Step 5 模型调用 64K 输出、已知窗口下的上下文压缩、可折叠思考摘要与加载动画、原生建模操作时间线。

### 26.1 64K 输出与上下文压缩

`emptyDesignOutputTokens` 对 `step-5` 及其版本后缀启用最低 65536 tokens，其他模型的空文档路径保持 16384 兜底；统一 `chat` 请求包装也把 Step 5 普通工具、短对话和已有设计编辑提高到最低 65536，避免客户端下限计算降回 8192。其他模型不全局放大预算。`contextWindowTokens` 对未知模型返回未知，不猜测窗口，原有历史裁剪与服务端错误保持有效。

Step 5 按用户提供的 1M 窗口预留 64K 输出、工具 Schema 和动态安全余量。压缩采用明确标注的**保守字符估算**而不是伪称精确 tokenizer：优先保留系统约束与最近 8 条非系统消息，把较早消息整理为有限原文摘录；必要时再裁剪超长工具结果并保留首尾。它不额外调用模型，也不把摘录冒充模型语义总结。若当前任务本身仍无法装入，则返回 `AI_E_CONTEXT_OVERFLOW`，不静默删除当前要求或生成预览。[context-budget](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ccontext%5Ccontext-budget.ts&text=export%20function%20compactChatContext%28 "citation")

压缩事件会显示估算前后 Token、省略消息数和裁剪工具结果数。定向测试覆盖不压缩、历史超限、工具结果首尾保留、不可压缩时停止，以及非 Step 服务不被错误套用窗口或输出上限。

### 26.2 思考摘要、动画与真实建模时间线

工作台新增 `thought.summary` 事件，内容仅是“分析装配、生成设计树、执行几何检查、有界修复、准备预览”等可观察阶段摘要；**不采集或展示模型内部逐字推理，不伪造思维链**。摘要使用原生 `<details>` 折叠，运行时有 CSS 旋转指示，并遵循 `prefers-reduced-motion`。普通参数编辑与已有设计工具循环同样发布阶段摘要。

`native.call` 现在先发布“执行中”，再运行真实几何、参数编辑或预览，结束后以同一 callId 更新为完成或失败。Agent 工作台右侧按真实顺序显示读取上下文、参数修改、几何检查、候选定稿等步骤；展开后可查看有限输入和结果，敏感键不会进入展示文本。这个轨迹与实际 `EditorStore`／视口预览共享状态，不是另行播放的模拟进度；审批模式由用户接受，自动模式应用已校验候选。[AgentActivity](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cui%5Csrc%5Ccomponents%5CAgentActivity.tsx&text=export%20function%20ModelingTimeline%28 "citation")

### 26.3 真实模型与工程验证

- Step 5／B0／medium 的自由尺寸四旋翼复测实际发送 **`max_tokens=65536`**。第一次 JSON Schema 请求返回 400 后受控回退，后续两次 JSON Mode 请求均使用 65536；最终完成 2 次模型调用、1 次有界修复，生成 **19 个部件、4 个旋翼**，输出 **4095 tokens**，结构与几何验收通过，未发生输出截断。结果文件同时保留 6 条阶段摘要与回退通知。[UI_QUAD_DJI-B0-medium](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5CUI_QUAD_DJI-B0-medium.json&text=%22completionTokens%22%3A%204095 "citation")
- 已有设计 B01／B2／medium 完成真实 **读取建模上下文 → 参数编辑候选 → 候选检查 → 定稿候选** 工具序列；5 次模型请求均为 `max_tokens=65536`，目标旋翼直径实测 280，另一旋翼保持 320，最终验收通过。该次复测不覆盖原 48 组分析文件。[B01-B2-medium](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval%5CB01-B2-medium.json&text=%22design.preview_parametric_edit%22 "citation")
- 最新串行全仓结果为 **143 个测试文件、1190 项测试全部通过**；AI／UI 定向结果为 39 个文件、282 项通过。根工程与桌面完整类型检查通过，Electron main／preload／renderer 生产构建通过。

尚未进行真实窗口内的人工点击与动画视觉验收，不能把 SSR／store 测试和有限 Electron 宿主结果冒充人工窗口验收。需要完全重启 FastLDA 以加载最新主进程与渲染产物。64K 也不代表无限复杂整机可以由单个 JSON 承载，子装配分段生成与确定性合并仍是后续工作。

## 27. 运行终态、自动建模与超过 64K 的连续返修

本轮根据最新界面反馈继续修正三个实际闭环问题：旧活动在结束后仍转圈、自动模式仍要求逐项允许、首次本地校验失败后过早停止。此前的“自动模式不开放候选定稿”是早期保守建议，现已按用户明确选择调整；这不等同于开放所有工具或跳过本地验证。

### 27.1 运行终态必须可观察

`model.completed` 会把对应 `model.started` 标记为本次调用结束；`run.completed`、`run.failed` 和 `run.cancelled` 会把剩余 running 活动分别归一为完成、错误或取消，同时清除 busy、currentRunId、流式临时文本和待审批状态。旧的思考摘要不再显示“正在分析”，旋转指示也不会在终态继续运行。状态收尾按 aiRunId 隔离，一个回合结束不会误停同会话其他子任务。完成、失败、取消和并行运行状态均有真实 EditorStore 与 SSR 测试。[store](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cui%5Csrc%5Csession%5Cstore.ts&text=const%20status%3A%20AiActivity%5B%27status%27%5D%20%3D%20event.type%20%3D%3D%3D%20%27run.failed%27 "citation")

### 27.2 自动模式与审批模式的边界

- **自动模式**：允许原生 W1 建模预览、测量、参数候选、检查和定稿，不逐项弹出允许请求；通过结构、几何、需求校验的完整候选可以由 EditorStore 自动应用，revision 冲突和无效候选仍拒绝。
- **审批模式**：写入与定稿仍需用户批准，视口与差异检查后才接受。
- **计划模式**：继续强制只读。**W4 文件操作等高风险权限没有因本次改动放开**；模型也不能直接调用核心 W2 提交接口。

真实 Step 自动模式评测独立写入 `tmp/step-native-eval-auto`，不覆盖审批模式证据：

| 任务 | 模式 | 结果 | 审批请求 | 其他证据 |
|---|---|---|---:|---|
| B01／B2／medium 参数编辑 | auto | 通过 | **0** | 5 次请求均为 65536；目标直径 280，非目标直径 320；1 次候选修复 [B01-auto](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval-auto%5CB01-B2-medium.json&text=%22mode%22%3A%20%22auto%22 "citation") |
| UI_QUAD_DJI／B0／medium | auto | 通过 | **0** | 17 个部件、4 个旋翼；1 次返修；输出 7111 tokens [UI_QUAD-auto](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cstep-native-eval-auto%5CUI_QUAD_DJI-B0-medium.json&text=%22mode%22%3A%20%22auto%22 "citation") |

真实 CommandBus 测试还验证了自动候选应用产生一个 revision 增量并可撤销；有限 Electron 宿主负责真实模型与几何，EditorStore 测试负责自动应用行为，二者不冒充真实窗口内的人工点击验收。

### 27.3 Agent 续写可超过单次 64K

Step 的单次 `max_tokens=65536` 是**单次响应上限，不是整个 Agent 回合的总输出上限**。当结构化设计树或 JSON 计划以 `finish_reason=length` 中断时，宿主保留当前文本并请求“从断点只输出剩余文本”，合并后才执行解析与本地校验。最多续写 3 次，即单段候选最多由 4 次 64K 请求组成；不是虚构模型拥有更大的单次响应能力。

续写内容在完整合并前不会进入命令系统。无法精确续写时要求模型返回完整修正 JSON，仍由 Schema、几何与事务校验决定是否生成预览。达到续写上限仍不完整时返回 `AI_E_OUTPUT_TRUNCATED`，不生成预览。离线集成测试已验证截断合并成功和三次续写后的安全停止；尚未为了消耗额度而刻意生成超过 64K 的真实产品。[output-continuation](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Ctests%5Coutput-continuation.test.ts&text=64K%20%E6%88%AA%E6%96%AD%E5%90%8E%E8%AF%B7%E6%B1%82%E5%89%A9%E4%BD%99%E6%96%87%E6%9C%AC "citation")

### 27.4 本地失败后连续返修，而非一次失败就罢工

空文档设计树、普通 JSON 计划和工具生成计划都支持连续返修，最多 **4 次**。每轮把最新候选、最新错误码、参数路径、目标与实测值回传模型；普通计划此前反复回传最初版本的问题已修正，JSON 解析失败也进入返修而不是立即终止。达到预算后仍失败才返回诊断，且绝不自动提交无效候选。

空文档续写与返修共享 **16 次 HTTP 请求预算**；普通工具循环、候选预览次数与 plan repair 也有独立上限。持续返修不等于无限重试，超长续写不等于跳过完整性检查。测试覆盖两次尺寸返修后通过、第二次计划返修回传最新失败版本、四次失败仍无预览，以及自动模式真实候选通过。

最新串行全仓验证为 **144 个测试文件、1195 项测试全部通过**；AI／UI／原生权限定向验证为 41 个文件、289 项通过。完整类型检查与 Electron main／preload／renderer 生产构建通过，机器可读记录见 `tmp/step-native-research/final-verification.json`。复杂产品的分层子装配生成仍未实现；当前新增的是 Agent 结构化文本续写与连续返修，不应混称为完整的分层建模求解器。

## 28. 类 EH216 实用建模跑通：旧产物、路由与宿主默认值修复

最新“类似亿航 216 的多旋翼”反馈不能单纯归因于 64K 输出上限。实际阻塞链包含桌面旧产物、空文档路由、中文意图识别、工具参数续写，以及编译器对常用 JSON 结构和位姿默认值的处理。只有逐项修复后，真实任务才形成可提交、可验收的模型。

### 28.1 实际运行产物必须一致

截图旧错误文案与 `apps/desktop/out/main/ai.cjs` 中的旧实现一致；此前根目录 `out/` 的构建没有更新桌面实际入口。现已在 `apps/desktop` 下执行真实 `electron-vite build`，并直接检查该入口，确认包含 `rawToolContinuation`、最新截断诊断、空文档意图识别和新的 JSON 节点默认值。后续验证必须同时报告源码和实际产物，不能只用根目录构建成功代替运行包一致。

### 28.2 空文档和自然语言建模路由

空文档即使工具能力已验证，也优先进入完整设计树生成、整机几何校验与连续返修；已有设计的局部编辑继续使用原生工具。`tool_calls` 分支现在要求已有部件或明确普通对话，避免空文档先创建一个座舱就被按整机验收。

“帮我建模一架……”此前没有命中修改意图词表，被误判为普通聊天。现已补充“建模、复刻、设计／做／建一架”等自然表达，并以类 EH216 原提示加入回归测试，确认请求不携带工具调用，而走 `fastlda_design_tree_gen`。[ai-service](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Csession%5Cai-service.ts&text=%E5%BB%BA%E6%A8%A1%7C%E5%A4%8D%E5%88%BB "citation")

### 28.3 工具参数续写与 JSON 完整性

工具调用参数现在也支持最多 3 次续写：保留原工具名称和调用 ID，按调用顺序拼接参数文本，每轮使用相同工具请求剩余部分。合并后只有每个参数的 JSON 都能完整解析，才允许进入工具执行与本地几何校验；工具名或调用数量改变、三次后仍不完整，都明确拒绝执行。测试已覆盖参数截断 → 续写 → 合并 → 候选定稿。

### 28.4 编译器缺省值与 JSON 标量节点

- `frame` 只包含 `position` 时补 `rotationDeg=[0,0,0]`；只包含旋转时补零位置；`frame=null` 按未提供位姿处理。默认值写入 `defaultsApplied`，不再让模型按契约省略字段却被核心拒绝。
- 原解析器把对象、数组、参数值等所有 JSON 标量节点都计入 512，33 个部件的复杂装配也会误超限。默认解析资源上限已调整为 **16384 个 JSON 节点**，同时保留 **512 个实际模型部件**、32 层深度、文本字节数与数组长度限制。这是区分资源口径，不是放宽模型结构、模板或几何校验。[llm-text](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cio%5Csrc%5Cdesign%5Cllm-text.ts&text=maxNodes%3A%20options.maxNodes%20%3F%3F%2016_384 "citation")

### 28.5 真实通过证据

上一轮真实候选经修复后的本地回放通过：33 个部件、16 个旋翼、无几何问题、预览应用成功、revision 增量为 1。随后用当前 Step 配置和自动模式重新生成，端到端结果如下：

| 项目 | 实测结果 |
|---|---|
| 任务 | 类 EH216，8 组共轴、16 旋翼布局 |
| 模式与模型 | auto／Step 5／medium |
| 模型调用 | **1 次有效调用**，首次 Schema 400 后自动回退 JSON Mode |
| 请求输出上限 | **65536 tokens**，未发生输出截断 |
| 最终部件／旋翼 | **57 个部件／16 个旋翼** |
| 结构、几何、需求、事务 | 全部通过，revision 增量 1，失败列表为空 |
| 审批请求 | **0** |
| Token 用量 | 输入 7134、输出 5462、缓存 6912 |
| 结果文件 | `tmp/step-native-eval-eh216/UI_EH216-B0-medium.json` |

该结果证明的是**当前 API、当前设置下的类 EH216 参数化布局能够跑通**，不是对真机尺寸、外形细节、材料、气动或载客安全性能的验证。期间两次网络中断没有产生有效模型结果，未计入模型能力或通过次数。最新串行全仓验证为 **144 个测试文件、1198 项测试全部通过**；AI／UI／IO／原生权限定向验证为 55 个文件、434 项通过，完整类型检查与桌面实际产物构建通过，机器可读记录见 `tmp/step-native-research/final-verification.json`。

## 29. 长程任务与两两光顺融合升级路线

针对复杂任务需要反复输入“继续”、几何融合能力不足和自动模式仍被 shell／终端审批打断的问题，新增独立专题报告。报告建议复用现有 DesignRunGraph 增加自动调度执行器，每次只生成或修改一个部件组／几何操作，节点验收后自动推进，失败只重做当前 attempt，进程恢复不重复提交。

两两融合区分为 `geometry.fuse_fillet`（解析 B-Rep、并集、单实体规范化、接合边圆角）与 `geometry.blend_surface`（接合曲线、支撑面、连续曲面和缝合）。手动选择两个部件与 AI 指定 sourceA/sourceB 必须共用同一构建器、参数和验收，保存源模板、参数快照、半径／连续性、操作版本和 stale 状态，不能只保存一张外观网格。

自动模式的 `shell.run` 与持久终端已放开逐项审批，审批模式仍逐项确认；工作区路径、超时和运行记录保留，文件导出、密钥、插件和求解器权限没有统一放开。两个解析椭球的并集圆角可行性验证已得到有效 Solid 和 26,668 个三角形，但翼身连续曲面与任意网格尚未得到证明。

完整接口、参数化重建方案、OCCT 证据、风险边界和 WP0–WP4 实施顺序见：[LONG_RANGE_PARAMETRIC_FAIRING_RESEARCH](LONG_RANGE_PARAMETRIC_FAIRING_RESEARCH.md)。本轮最终串行全仓验证为 **145 个测试文件、1199 项测试全部通过**，定向验证为 57 个文件、444 项通过，完整类型检查与桌面实际产物构建通过。

## 30. 首版长程执行与思考内容实测（2026-12-09）

本节记录第 29 节路线之后的实施结果；此前各节的“待实现”状态与测试计数属于当时基线。

- 长程 DAG 已接入 `design.task_start/resume/revise/status/cancel`，支持模型、真实工具、确定性验收和显式审批节点。模型内部工具调用与提交均计入预算，失败节点及受影响下游可创建新尝试；首版不开放任意 shell／文件节点或递归任务。
- 真实 Step 长程验收已完成“模型调用融合 → 自动提交 → 核心校验”：2 次模型调用、3 次工具调用，revision=2，最终 1 个融合实体，核心校验通过，0 次审批请求。证据为 `tmp/long-run-step-eval/result.json`。
- `reasoning_content` 已接入流式与非流式响应，工作台可折叠查看接口实际返回的思考内容，结束后保留。该长程任务收到 197 个思考事件，最后完整文本 1,896 字符；报告不保存思考正文，也不把未返回的隐藏思考当成可见内容。
- 已保存的完成回执在恢复时不重复执行；副作用已发生但回执尚未落盘的窗口不宣称恰好一次。翼面／任意网格融合、源变更自动重建、G1/G2 曲面和任意崩溃下的副作用恰好一次仍未完成或未证明。
- 本轮最终全仓回归为 **150 个测试文件、1223 项测试全部通过**；完整类型检查和桌面主进程、预加载、渲染端构建均通过。详细证据见 `tmp/step-native-research/final-verification.json` 与 `docs/research/LONG_RANGE_PARAMETRIC_FAIRING_RESEARCH.md`。


## 31. 锥臂、翼身光顺与稳定 ID 自动重建（2026-12-09）

本节覆盖此前“翼面融合与源变更自动重建尚未实现”的结论，实施与验收结果如下。

- 圆机臂现支持 `taper∈[0.1,1]`：1 使用真实圆柱，其他值使用真实圆锥；机臂与机身必须实际体积交叠。全内包而没有接合边时仍拒绝，不把无交集当成已融合。
- 翼面融合新增原生连续曲线截面：上下表面分别插值，前缘和后缘均显式闭合，再放样、并集、映射真实接合边并圆角。早期折线截面的碎边、缺后缘闭合线导致的无效实体均已通过失败诊断定位；没有用删除失败边、放宽闭合容差或伪造网格绕过验收。STEP 导出默认折线放样保持不变。
- NACA 0012 解析截面翼面与椭球机身、`taper=0.5` 的锥形机臂与机身均通过真实 OCCT 有效实体、非零体积、闭合流形和重复配方哈希测试。这里只证明已测截面、位置与半径，不宣称所有翼型、所有翼身相对位置或任意半径均可圆角。
- 配方指纹检测源参数和世界变换。`preserve` 使用当前源重建；`consume` 使用保存的模板参数和完整世界变换在临时文档中重建，已删除源不会重新写回项目。`component.update_derived` 只更新同类派生结果，保留 ID、父级和引用；旧网格先保留，候选通过严格校验后才原子替换。
- 自动／开发模式后台串行重建，不请求逐项审批；审批模式显示待重建，手动“立即重建”或 AI 的 `design.rebuild_fairing` 显式执行；计划模式保持只读。相同失败指纹不会无限自动重试，继续改参会丢弃旧候选并按最新源重算，项目切换和工作台销毁都有代数保护。
- AI 目录把 `component.update_derived` 限制为 W2 内部受控事务。即使打开资产写入，也不能让模型直接伪造派生网格；模型调用受控的 `design.rebuild_fairing` 工具。
- 真实 Electron 验收额外发现并修复了预览接受时重新生成部件 ID 的问题。`CommandBus.applyPreview` 现沿用预览签发的新部件 ID 和 `clientId` 映射，新增核心回归测试，避免视口、引用和派生配方指向不存在的 ID。
- 隔离 Electron 文件模式实测：27,326 个三角形、几何校验通过、网格闭合；初始应用 revision=2，源长度改参后自动重建到 revision=4；派生 ID 保持、网格确实变化、状态 ready、审批请求为 0；连续三次撤销恢复两个源部件。证据为 `tmp/fairing-renderer/dist/report.json`，未打开用户项目、未调用外部模型，也不等同于完整应用窗口的人工视觉验收。
- 最终 `node scripts/verify.mjs` 通过：**152 个测试文件、1236 项测试**，完整类型检查、内核纯度、进程边界、资产与许可门禁通过。桌面 main／preload／renderer 已重新构建。`tmp/step-native-research/final-verification.json` 保存了机器可读结果。

### 仍未覆盖的边界

本轮是解析 B-Rep 的“并集＋接合边圆角”，不是任意几何的一键光顺。任意 STEP／网格、自定义机身截面、镜像或非单位缩放仍拒绝；G1/G2 连续曲面尚未实现或测量。原始 B-Rep 尚未持久化，`preserve` 源在质量和气动中的重复排除尚未实现；翼型资产内容替换的自动失效需要后续补充。不能把已通过的样例外推为所有复杂产品均可自动融合。


## 32. 通用长程整机、检索与历史用量验收（2026-12-10）

本节记录第 31 节之后的实施与发布候选验收，不覆盖此前实验的历史计数。

- 长程节点优先按当前任务提示判断生成意图，不让上游研究中的“只读、不修改设计”误伤后续整机生成；否定式验收约束也不会再把真正的建模请求误判成只读。直接生成树或单个 `doc.import_candidate` 包裹中的完整内层生成树都可恢复，但不补造缺失字段，也不接受不完整 JSON。
- 任务级资源上限统一为 **256 次模型调用、2048 次工具调用、4 小时**；自动／自开发模式单回合工具步数下限为 64。它们是上限而非消耗目标，通过验收、用户取消、重复无进展或失败预算耗尽会提前停止。自动返修携带真实诊断、revision 和保持项，并重跑原验收。
- `web.search` 支持网页、帖子、图片及综合检索，可回传正文和公开图片附件；默认按需检索，不保留无效开关和指定小字。普通设计问答不自动外发当前设计；公开网页图片和本地设计截图分别授权。研究结果可保存为 `trade-study`／`literature`，图片 base64 不写入证据图。
- 当前会话用量卡片与能力中心“历史用量”页已接入。历史汇总按唯一调用 ID 去重，合并实时记录和已保存会话，支持时间／会话筛选、Token、费用、曲线及会话分项。旧数据未记录的部分明确标记，不能替代服务商账单。真实 Electron 窗口中实际点击并滚动确认了历史页可见；报告为 `tmp/usage-ui-smoke/dist/report.json`，未调用外部模型。
- 真实 Step 类 Joby 长程验收 `tmp/long-run-joby-eval/result.json` 为 **passed**：15 个根级部件、6 个五叶旋翼、4 个电池包、固定翼和尾翼；4 次模型调用、3 次工具调用、约 241 秒，revision=1，1 个真实预览提交事务，0 次审批请求。结构、几何、布局、参数链接和事务验收全部通过，没有根级 `children` 嵌套。最终证据为 `task_151f5a4e658d9b8029f77974bab313af.json`。
- 最终真实候选另经 `compileDesignTreeGen`、`buildScene`、`fitView`、`renderViewport` 和 `measureGeometry` 验证，15 个部件全部进入场景，几何问题列表为空。图片与报告位于 `tmp/joby-model-smoke/dist/model.png`、`tmp/joby-model-smoke/dist/report.json`。这是真实几何投影，不是用插画替代模型。
- **该成功任务的 `multimodalRequestCount=0`、`research=[]`，不能声称它使用了图片识别。**公开图片下载及多模态协议已另行验证，但下载成功不等于模型理解了图片。模型尺寸均标为 `user-assumption`，是类 Joby 参数化概念模型，不是真机尺寸、气动性能、结构强度或适航证明。生产代码没有 Joby 专用分支。
- 发布候选使用标准 Node 24.21.0 执行 `node scripts/verify.mjs`：**159 个测试文件、1287 项测试全部通过**，完整类型检查与工程门禁通过。此前命令宿主把 Node 指向 Electron，导致 `.asar` 被误判为目录；隔离标准 Node 和 pnpm 后已解决该打包环境问题，没有修改依赖文件类型或跳过打包检查。
