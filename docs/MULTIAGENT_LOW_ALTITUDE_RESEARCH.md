# 前沿多智能体与 StepThesis 科研创新调研：FastLDA 落地路线

> 调研日期：2026-12-06。代码基线：`86d4479`。
> 文中使用“现有”“已核实”“建议”“待验证”区分实现、外部事实、设计提案和研究假设。所有求解结果只适用于其声明的模型、输入和证据等级，不构成适航或制造结论。

## 执行摘要

**当前 FastLDA 的多智能体确实还只是受控子任务框架，而不是成熟的工程设计工作流。** 它已经具备角色工具隔离、审批、取消、共享留言、设计版本守卫和真实气动工具调用，但缺少任务依赖图、结构化产物、持续协作、持久化运行状态、可恢复审批、跨专业约束求解以及证明多智能体收益的对照实验。当前协调器只在子任务启动时把最近留言拼入提示词，后续留言不会自动触发重规划或继续执行。[subagents](kimi-cite://md-line?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Csubagents.ts&line=110&text=const+result+%3D+await+options.runTurn%28%7B "citation")

真正值得做的产品不是“更多角色聊天”，而是 **Mission-to-Evidence**：从任务需求和约束出发，动态识别未知项与证据缺口，选择合适的研究／建模／求解／审查工作包，在不可变产物账本中记录每个假设和验证结果，再通过语义化报告、受控优化和可进化技能产生下一轮行动。阶跃 `step-5` 可以承担需求分析、规划、文献与图像理解、结构化产物生成、冲突解释和优化建议；Step-DeepResearch 可作为独立深研工作包；数值几何与物理结论仍必须由 FastLDA 或受控外部工具给出。

阶跃官方已经确认 `step-5` 提供 1M tokens 上下文、64K tokens 最大输出、文本／图片／视频输入、工具调用、JSON Mode／JSON Schema、流式、提示缓存和 `low/medium/high/xhigh/max` 五档推理。[阶跃 Step 5 官方规格](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fmodels%2Fstep-5 "citation") 但现有 FastLDA 请求构造把 `strict` 固定为 `false`，与阶跃严格 Schema 的要求不一致，且推理档位类型缺少 `medium/xhigh`，这两处应在真正试用科研账号前优先修复。[model-client](kimi-cite://md-line?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Cclient%5Cmodel-client.ts&line=264&text=strict%3A+false%2C "citation") [types](kimi-cite://md-line?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Cai%5Csrc%5Ctypes.ts&line=342&text=reasoningEffort%3A+%27none%27+%7C+%27low%27+%7C+%27high%27+%7C+%27max%27+%7C+null "citation")

## 0. 前沿 Agent 主线：StepThesis 不只是模型额度

### 0.1 核心判断：从固定团队转向“认知任务市场”

成熟的多智能体不应预先固定“建模、求解、分析”三个角色，然后让每个任务都走同一条流水线。更有研究价值的形态是：协调器维护一份 `Task Ledger`，把已知事实、待验证假设、缺失证据、预算和当前计划放在一起；每当新证据到达，重新评估哪些未知项最值得解决，再按能力、权限、成本和可用工具选择工作包。Magentic-One 的外层任务账本与内层进度账本会追踪事实、猜测、计划、当前进展和下一步角色，并在停滞时重规划，而不是机械地让每个角色依次说话。[Magentic-One 官方研究](kimi-cite://web?url=https%3A%2F%2Fwww.microsoft.com%2Fresearch%2Farticles%2Fmagentic-one-a-generalist-multi-agent-system-for-solving-complex-tasks "citation")

在 FastLDA 中，可以把每次待补证据视为一个可比较的候选行动：它能改变哪个设计决策、能消除多大的不确定性、需要多少模型与计算预算、是否可能触发高权限动作。推荐用一个可解释的启发式优先级，而不是让模型随意决定团队规模：

```text
行动优先级 ≈ 决策影响 × 预期不确定性降低 ÷ 预计总成本
```

这是本报告提出的产品策略，不是现成算法结论。它需要记录每次行动实际带来的收益与成本，后续才能学习或校准。Token 预算、缓存、记忆与调度正在成为 Agent 系统的共同设计问题，不能只按单次模型调用价格判断。[Token Economics for LLM Agents](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2605.09104v1 "citation")

### 0.2 单智能体深研与多智能体系统不是对立关系

Step-DeepResearch 的官方技术报告把规划、信息获取、反思／交叉验证和专业报告写作训练为原子能力，采用单智能体 ReAct 循环完成深研任务。[Step-DeepResearch 技术报告](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2512.20491 "citation") 官方开源工程还提供浏览、文件、待办和交互命令等工具，使研究流程形成完整工作包。[Step-DeepResearch 开源工程](kimi-cite://web?url=https%3A%2F%2Fgithub.com%2Fstepfun-ai%2FStepDeepResearch "citation")

这对 FastLDA 的启发不是“再套一层角色就能更强”，而是采用**分层认知分工**：Step-DeepResearch 内部完成检索、阅读、反思与综述；外层多智能体运行把它产生的 `ResearchReport` 交给概念、建模、求解和独立验证节点。深研智能体不必知道如何修改设计文档，工程节点也不必重新做一遍文献检索。需要特别注意，Step-DeepResearch 的 beta 权限与 StepThesis 权益不能默认视为同一项开通，实际可用性必须以账号和接口返回为准。

### 0.3 前沿模式与 FastLDA 可形成的独特功能

| 前沿模式 | 核心思想 | 可落地的创新功能 | 研究护栏 |
|---|---|---|---|
| 账本式双循环 | 外层维护事实／假设／计划，内层评估进展／分派／重规划 | `ResearchLedger`：让用户看见当前知道什么、还缺什么、为什么调用下一个角色 | 重规划有预算；人工可以修改计划，不是模型无限自主 |
| 证据缺口驱动调度 | 新证据出现后计算最值得补的未知项 | `Evidence Radar`：自动发现缺工况、缺资产、过期结果和相互矛盾的结论 | 不将“缺失”默认判为通过；每次行动记录真实成本 |
| 原子能力工作包 | 把深研、建模、验证等完整能力作为边界，而非拆成碎聊 | `DeepResearchNode`：完整研究工作包输出可追溯报告，供其他节点消费 | 工作包必须有输入／输出 Schema 和引用来源 |
| 独立生成与独立验证 | 验证者不继承生成者的理由，减少确认偏差 | `Blind Review`：验证器只读取任务、原始要求和产物，另由确定性工具复核 | 独立模型意见仍不是物理真相 |
| 可进化技能 | 把成功流程封装成带测试的 Skill，失败诊断驱动下一版 | `SkillForge`：从一次真实课题生成候选技能、样例、回归测试和版本差异 | 人工批准安装；失败可回滚；禁止自动执行未知脚本 |
| 自适应上下文压缩 | 子任务完成且有进展时压缩；卡住或推导中段不盲目压缩 | `Semantic Checkpoint`：保留事实、引用、未决问题和当前假设，而不是只按 token 截断 | 需要保留原始记录，摘要不成为唯一真相；SelfCompact 提供了这一方向的研究实例。[SelfCompact 开源实现](kimi-cite://web?url=https%3A%2F%2Fgithub.com%2Ftianjianl%2Fselfcompact "citation") |
| 生成式研究界面 | 根据任务产物生成图形、比较、审查和回放，而非堆聊天消息 | `Research Workspace`：假设图、证据图、候选比较、运行时间线按任务组织 | 展示不能隐藏失败或覆盖原始数据 |

### 0.4 StepThesis 最值得利用的是“真实课题反馈循环”

StepThesis 官方强调让模型进入真实实验场景、计算任务与科研课题，并把模型用于数据分析、仿真代码、文献假设和科研 Agent。[StepThesis 官方页面](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fstepthesis "citation") 因此，不应把科研 API 只用于零散问答；应围绕一个可以长期积累的课题，建立标准研究包和失败反馈集。

建议每个课题都生成一个 `ResearchPack`：

| 组成 | 内容 | 能形成的长期价值 |
|---|---|---|
| 问题与边界 | 研究问题、已知条件、不可做假设、预期证据 | 让模型和评审能区分目标与猜测 |
| 数据与工具 | 数据来源、许可、输入哈希、工具版本、环境 | 可复现、可共享、可检查 |
| 运行与轨迹 | 任务图、模型档位、工具调用、产物、失败与恢复 | 定位失败发生在哪个原子能力 |
| 评价与基线 | 单模型／多模型、有／无多智能体、评价规则、成本 | 能证明是否真的有效，而非只看报告观感 |
| 结果与反馈 | 结论、证据等级、失败模式、人工修改、后续建议 | 沉淀模型改进线索和课题组经验 |

如果与阶跃进行科研反馈，优先提供**脱敏后的失败分类、最小复现、评测指标和版本信息**，不默认上传原始课题数据、身份信息或密钥。StepThesis 页面本身不能被解释为任意研究数据的共享授权。

### 0.5 一个更有创新性的端到端样板：HypothesisLab

不要把演示做成“四个角色聊天后生成一架飞机”。建议让系统围绕一个可检验问题工作，例如：**在指定尺寸、载荷、工况和模型精度范围内，哪种旋翼／翼面布局假设更值得进入下一轮计算？**

1. 协调器读取任务，生成事实、假设和证据缺口；用户批准研究边界与预算。
2. 深研工作包查找相近构型、方法和限制，输出带引用的候选假设，不直接写设计。
3. 概念节点在允许拓扑中提出少量候选，建模节点生成确定性设计树。
4. 求解与几何节点产生真实测量；独立审查节点只读取原始要求与产物，识别缺证据、过期和冲突。
5. 优化节点根据语义化报告提出下一轮最小改动；每个候选重新计算。
6. 系统输出假设—证据—决策链、候选比较和完整 ResearchPack；失败候选也进入数据资产。

这个样板的创新点不是“自动给出最优解”，而是把科研中的**提出假设、查证、计算、反驳、修正、沉淀技能**变成可观察、可恢复、可评价的运行过程。

### 0.6 SkillForge：把一次性成功变成可验证的能力增长

前沿 Agent 不应只积累聊天记忆，还应能把重复出现的任务流程转成可维护技能。`SkillForge` 可以从已完成课题中提取任务适用范围、工具顺序、参数 Schema、常见错误和黄金样例，生成候选 `SKILL.md` 与辅助文件；再由独立验证器生成或扩充测试，最后在隔离环境中重新执行。

EvoSkills 类研究采用生成者与独立验证者的分离、结构化失败诊断、迭代修复和新环境复验，说明“技能进化”需要验证机制，而不是模型自我宣布已经学会。[EvoSkills 研究](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fhtml%2F2604.01687v1 "citation") 对 FastLDA 而言，技能包必须有版本、差异、适用任务、回归测试、来源运行和人工批准状态；失败时回滚到上一个可用版本，不允许候选技能绕过工具权限或自动执行附带的任意代码。

### 0.7 前沿研究的优先级，而非又一次大规模堆功能

| 优先级 | 研究问题 | 最小原型 | 成功证据 |
|---|---|---|---|
| A | 证据缺口驱动是否优于固定角色顺序 | 同一课题分别运行固定 DAG 与动态缺口调度 | 更少无效工具调用、更少缺证据结论，成本可接受 |
| B | 深研单智能体＋工程多智能体是否比全群聊更稳定 | 同一文献任务分别使用群聊与完整 DeepResearchNode | 引用准确性、任务完成率和报告质量更高 |
| C | 语义化失败报告能否提高优化效率 | 标量分数 vs 结构化失败报告 | 达到同等约束所需的计算次数更少 |
| D | 可进化技能是否跨任务复用 | 同一技能在未见任务上重新运行 | 未见过任务仍有可测收益，无过拟合和权限扩张 |
| E | 语义检查点能否改善长任务 | 固定阈值压缩 vs 子任务完成时压缩 | 保留关键事实，减少无效恢复与 token 成本 |

这条路线把 StepThesis 提供的模型能力转化为**可持续的研究资产与实验证据**，也使 FastLDA 从“设计软件中的 Copilot”向“可进化的科研 Agent 工作台”迈进。它仍然需要后文所述的任务图、产物账本、权限和求解适配作为工程地基。

## 1. 当前实现的真实边界

### 1.1 已有基础不是零

FastLDA 已有比“聊天框加角色按钮”更可靠的基础：设计修改进入统一 CommandBus；候选绑定 `baseRevision`；模型不能直接接触用户专用的预览接受动作；角色拥有不同的工具集合；模型、文件和审批具有结构化事件；气动工具能读取真实结果并携带 `resultRevision`、收敛状态和告警。上述能力应该保留为下层运行时，不需要推倒重写。

现有协调器还实现了每会话最多 32 个子任务、最多 4 个并发、留言板最多 80 条，以及父任务取消传播。这些是有效的资源边界，但资源上限不等于工作流成熟度。当前子智能体记录主要保存 `task/result/error/commands`，没有可寻址的任务输入、依赖产物、证据等级、求解配置哈希或下游消费者；它们无法支持“某个输入改变后，只重跑受影响的分析”。

### 1.2 距离真正多智能体工作流的缺口

| 优先级 | 缺口 | 当前表现 | 对实际设计的影响 | 必须补上的能力 |
|---|---|---|---|---|
| P0 | 任务图与依赖 | 只有平铺的建模／求解／分析卡片 | 无法表达先后、并行、汇聚、失败分支 | 有向无环任务图、输入／输出依赖、节点预算 |
| P0 | 不可变产物账本 | 结果是文本和少量命令 | 无法确认报告属于哪个设计和求解配置 | 内容哈希、父版本、生产者、工具版本、证据等级 |
| P0 | 可恢复执行 | 子任务主要在内存 Map 中 | 重启后无法恢复原运行、审批与消息队列 | 超步检查点、持久化任务记录、幂等键 |
| P0 | 结果新鲜度 | 有设计 revision，但缺少跨产物失效传播 | 改了旋翼仍可能引用旧气动结果 | 输入哈希、失效标记、受影响子图重跑 |
| P1 | 持续协作 | 启动时读取留言快照 | 新证据不会驱动另一方自动修复或复核 | 消息触发器、条件边、显式继续／重规划 |
| P1 | 专业求解覆盖 | 几何、VLM/BEM、耦合与 XFOIL 各有局部能力 | 无任务能量、质量闭环、噪声、安全和操稳联动 | 统一 Mission／Mass／Power／Constraint 契约与适配器 |
| P1 | 优化与比较 | 没有正式 DOE／Pareto 工作流 | 只能说“这个方案不错”，不能比较设计空间 | 设计变量、目标、约束、DOE、候选集和优化历史 |
| P1 | 多智能体收益证据 | 没有单智能体基线和消融实验 | 无法证明多角色不是额外开销 | 相同任务、相同预算下的质量／成本／时延对照 |

因此，近期工作不应优先增加“总工程师”“气动专家”“结构专家”的更多文案，而应先建立可校验的共享产物和运行账本。角色只有在拥有独立输入、明确输出、独立工具权限和可验证责任时才有存在价值。

## 2. 成熟多智能体系统给出的工程约束

### 2.1 任务图、状态与恢复

LangGraph 将确定性节点和模型节点放在同一图中，提供持久化、流式、人工中断和恢复；其图 API 明确提醒，节点在恢复或重试时可能从头重跑，因此副作用需要幂等键、upsert 或读取后写入。[LangGraph 图执行与幂等](kimi-cite://web?url=https%3A%2F%2Fdocs.langchain.com%2Foss%2Fpython%2Flanggraph%2Fgraph-api "citation") Microsoft Agent Framework 的超步检查点会保存执行器状态、待处理消息、请求响应和共享状态，并提供内存、文件和分布式存储实现。[Microsoft Workflow Checkpoints](kimi-cite://web?url=https%3A%2F%2Flearn.microsoft.com%2Fen-us%2Fagent-framework%2Fworkflows%2Fcheckpoints "citation")

对 FastLDA 的直接含义是：**不能只在“保存会话”时存聊天文本。** 一个设计运行需要保存图定义版本、当前节点、每个节点的输入哈希、待处理审批、产物引用和预算。恢复时，已完成的纯计算可以读缓存；已产生过命令预览的节点不能再次自动应用；等待用户批准的节点必须恢复到同一个待决请求，而不是重新执行副作用。

### 2.2 交接、验证与审批

OpenAI Agents SDK 将 agent loop、handoff、guardrail、session、human approval 和 tracing 作为不同机制；交接参数需要结构化校验，人工审批可以序列化暂停并恢复，嵌套智能体的审批也会浮到外层运行。[OpenAI Agents SDK](kimi-cite://web?url=https%3A%2F%2Fopenai.github.io%2Fopenai-agents-python%2F "citation") [OpenAI 人工审批与恢复](kimi-cite://web?url=https%3A%2F%2Fopenai.github.io%2Fopenai-agents-python%2Fhuman_in_the_loop%2F "citation") Claude Code 的子智能体还体现了独立工具集、上下文隔离、工作区隔离、最大回合和记忆范围等责任边界。[Claude Code 子智能体](kimi-cite://web?url=https%3A%2F%2Fcode.claude.com%2Fdocs%2Fen%2Fsub-agents "citation")

FastLDA 应把“角色交接”从一句自然语言留言升级为带 Schema 的任务调用。比如求解节点不能只收到“请看看气动”，而应收到 `designRef + missionRef + conditions + expectedOutputs + budget`；返回不能只包含“结果正常”，而应包含结果文件、输入哈希、收敛、适用范围和告警。审批也必须位于当前顶层运行中，防止嵌套角色在界面上绕过用户。

## 3. 阶跃科研计划与 API：可以如何利用

### 3.1 已核实的开放边界

StepThesis 官方页面将目标场景描述为科研数据分析系统、实验与仿真代码、文献与可检验假设、课题组科研 Agent。计划绑定开放平台账号，经申请审核后开通专属模型；页面没有承诺固定免费额度或固定并发，实际权益应以账号审核结果为准。[StepThesis 官方页面](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fstepthesis "citation")

这意味着应把它视为一个可用于真实课题迭代的模型资源，而不是寻找一个专门的“航空科研黑盒接口”。FastLDA 需要把航空知识、设计工具、验证器和数据集接到模型周围，形成自己的领域壁垒。

| 能力 | 官方已确认内容 | 对 FastLDA 的用途 | 注意事项 |
|---|---|---|---|
| 模型与上下文 | `step-5`，1M 上下文，64K 最大输出 | 多文档研究、长任务规划、设计历史汇总 | 仍需预算和裁剪，不能无条件传全部历史 |
| 结构化输出 | JSON Mode 与 JSON Schema；严格模式设置 `json_schema.strict:true` | 任务图、MissionSpec、约束、语义报告、修复树 | Schema 合法不等于工程事实正确，必须本地校验。[结构化输出](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fjson-mode.md "citation") |
| 工具调用 | 由宿主声明工具、校验参数、执行并回传结果 | 复用现有 FastLDA 原生工具和 MCP | 模型只请求调用，不拥有宿主权限 |
| 多模态 | 文本、图片、视频输入；文本输出 | 设计截图、翼型图、结果云图、实验记录理解 | 图像理解不能代替数值尺寸提取和测量 |
| 推理档位 | `low/medium/high/xhigh/max` | 简单转换、常规推理、复杂规划、难题审查分档 | 需要按模型实际支持集合做能力适配。[推理强度](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Freasoning.md "citation") |
| 缓存 | 重复前缀自动缓存，响应可观察 cached tokens | 固定工具／规则／Schema 前缀复用 | 动态设计和结果放末尾；缓存不是免费。[Prompt 缓存](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fdeveloper%2Fprompt-cache.md "citation") |
| Token 计数 | Chat Completions 与 Messages 均有计数接口 | 大上下文发送前估算、预算控制 | 是独立 API 请求，需纳入配额和错误处理。[Token Count](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fapi-reference%2Ftoken-count.md "citation") |

### 3.2 成本、配额和并发不是同一概念

官方普通按量页当前列出：`step-5` 输入未命中缓存 7 元／百万 tokens、命中 0.70 元、输出 20 元；`step-3.7-flash` 分别为 1.35／0.27／8.1 元；`step-3.5-flash` 为 0.70／0.14／2.1 元。[阶跃 API 定价](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fpricing%2Fdetails.md "citation") 科研专属账号不能直接套用这张价格表，但它足以说明输出和无效长回复是路由时需要控制的成本。

![阶跃公开按量 API 单价与模型分工](assets/stepfun-cost-routing.png)

官方普通按量账户还有并发、RPM、TPM 等分档限制，页面示例的 V0 为 5 并发、100 RPM、2M TPM；资源达到容量上限时仍可能临时调整。[阶跃速率限制](kimi-cite://web?url=https%3A%2F%2Fplatform.stepfun.com%2Fdocs%2Fzh%2Fguides%2Fpricing%2Frate-limits.md "citation") 因此多智能体运行必须设置总预算、每节点预算、最大并行、最大修复次数和最大运行时长，不能因为“能并发”就默认所有角色同时满负荷运行。

### 3.3 建议的模型分工

- **Step 5 / high 或 xhigh**：需求澄清、任务图生成、复杂冲突分析、跨专业权衡、最终报告审查。
- **Step 5 / max**：仅用于高价值难题或最终复核，不能作为每次格式转换的默认档位。
- **Flash 类模型**：部件信息抽取、日志清洗、格式转换、常规摘要和已确定模板的填充。
- **FastLDA／外部工程工具**：所有 ID、尺寸、几何、物理测量、收敛、约束和导出；这些不是模型分工，而是权威计算边界。

## 4. 产品创新方向：从“角色协作”升级为“证据驱动设计”

### 4.1 Mission-to-Evidence：任务到证据闭环

用户输入的应是一个设计任务，而不只是“生成一架无人机”。任务至少包括载荷、航程或航时、悬停／巡航段、环境、储备、成本或噪声偏好、禁止条件和验收指标。需求代理把它转成 `MissionSpec` 与 `RequirementSet`，标出缺失条件和不可同时满足的约束；概念代理只生成允许拓扑范围内的候选；建模代理把候选编译成参数化设计树；后续各专业节点围绕同一版本计算。

**实用价值**是减少重复建模、手工转录和反复复制求解配置。**研究价值**是可以检验“结构化任务图＋外部验证器”是否比单模型一次生成更能减少设计错误、降低人工修复时间，并提高跨构型探索的覆盖率。已有 MDO Agent 研究也采用设计、建模、验证、优化的闭环，但其机械样例不能直接证明 FastLDA 的航空结论，只能作为研究路径参考。[MDO Agent 论文](kimi-cite://web?url=https%3A%2F%2Farxiv.org%2Fabs%2F2511.17511 "citation")

### 4.2 语义化设计报告：让模型读懂“为什么失败”

每次分析不应只返回一个总分，而应产生结构化报告：设计变量当前值、硬约束违反、关键区域、输入缺失、数值收敛、模型降级、数据过期、可能原因和允许调整的参数范围。优化代理据此提出下一步候选，但每个候选必须再次经过真实求解。

这比“模型自我反思”更可靠，因为反馈来自外部物理与结构验证器。它也能形成可复用的研究资产：某一类失效在何种构型和工况下出现、当时采用了什么修复、修复是否在其他候选上有效。这里真正可积累的是经过验证的设计经验，而不是无限增长的聊天摘要。

### 4.3 多保真度 Trade Studio：从一次答案到设计空间

概念阶段先用低成本几何检查、VLM/BEM 和简化能量模型筛选；只对较有希望的候选调用更高成本工具；把设计变量、目标和约束写入统一试验计划；以 DOE、敏感性分析和 Pareto 候选集呈现权衡，而不是输出唯一“最优”。

OpenMDAO 已提供优化、DOE、非线性／线性求解和记录机制，可作为将来连接受控优化后端的参考。[OpenMDAO Drivers](kimi-cite://web?url=https%3A%2F%2Fopenmdao.org%2Fnewdocs%2Fversions%2Flatest%2Ffeatures%2Fbuilding_blocks%2Fdrivers%2Findex.html "citation") [OpenMDAO Recording](kimi-cite://web?url=https%3A%2F%2Fopenmdao.org%2Fnewdocs%2Fversions%2Flatest%2Ffeatures%2Frecording%2Fproblem_recording.html "citation") 当前本机没有安装 `openmdao`、`suave` 或 `openvsp`，所以这些仍是集成候选，不是现有 FastLDA 功能。

### 4.4 可复用的证据与实验记忆

为每次运行保存输入、工具版本、结果、告警、父版本、人工决定和最终接受状态。下次遇到相似任务时，检索的是已验证的 `ExperimentCard`，并让模型先判断其适用条件，而不是直接把旧答案复制到新构型。任何来自历史或文献的内容都只能作为候选假设，直到当前设计重新验证。

这一能力尤其适合科研课题：同一个课题组可以复用任务模板、分析流程、失败案例和报告格式；新成员能够理解每个结论来自哪个实验，而不是只得到一份没有上下文的“最佳设计”。

## 5. 建议的目标架构与数据契约

![FastLDA 多智能体低空设计工作流建议架构](assets/multiagent-workflow.png)

### 5.1 运行时的最小深模块

不建议把更多状态继续塞入 `subagents.ts`。建议新增独立的 `DesignRunGraph`，由协调器只负责模型调用和工具权限，图运行时负责依赖、调度、持久化、失效和恢复。对 UI 暴露少量入口：启动、读取状态、批准、取消、恢复；不暴露内部 Map、Promise 或任意执行函数。

```ts
type EvidenceGrade = 'measured' | 'computed' | 'literature' | 'assumption' | 'missing'

interface ArtifactRef {
  id: string
  kind: 'mission' | 'design' | 'geometry-report' | 'aero-result' | 'mass-energy' | 'constraint-report' | 'trade-study'
  contentHash: string
  sourceRevision: number
  producer: { agentId: string; tool: string; toolVersion: string }
  parents: string[]
  evidence: EvidenceGrade
}

interface DesignTaskNode {
  id: string
  kind: 'model' | 'tool' | 'gate' | 'approval'
  role: 'mission' | 'concept' | 'modeling' | 'solver' | 'verifier' | 'optimizer'
  dependsOn: string[]
  inputRefs: string[]
  outputRefs: string[]
  baseRevision: number
  idempotencyKey: string
  budget: { maxModelCalls: number; maxToolCalls: number; maxDurationMs: number }
  status: 'pending' | 'ready' | 'running' | 'waiting-approval' | 'completed' | 'failed' | 'stale' | 'cancelled'
}
```

`ArtifactRef` 只是索引；正文和大型结果进入有大小限制的产物存储。每次任务执行使用 `graphVersion + nodeId + canonicalInputHash` 作为幂等键。一个节点发现输入哈希变化时，不修改旧产物，而是创建新产物并将依赖它的后代标为 `stale`。这样才可以实现局部重跑、结果追溯和可撤销的设计分支。

### 5.2 专业数据契约

| 契约 | 必要字段 | 下游用途 | 失败行为 |
|---|---|---|---|
| `MissionSpec` | 载荷、航段、速度、环境、储备、约束、验收目标 | 需求检查、能量与任务分析 | 缺关键输入即停止，不猜默认值 |
| `DesignCandidate` | 生成树或正式文档、父版本、假设、来源 | 参数化预览、后续求解 | 编译／几何失败不产生可提交候选 |
| `AnalysisRequest` | 设计引用、工况、求解器、配置、输入哈希、预算 | 可复现求解和缓存 | 配置不完整或过期则拒绝执行 |
| `AnalysisResult` | 数值结果、收敛、残差、单位、工具版本、告警、证据等级 | 独立审查与优化 | 不把不收敛结果包装为通过 |
| `ConstraintReport` | 约束来源、实际值、目标、余量、路径、严重度 | 修复、Pareto 筛选、用户解释 | 未知约束不得默认通过 |
| `TradeStudy` | 设计变量、范围、目标、约束、候选、方法、随机种子 | 设计空间探索与复现 | 保留所有失败候选和总预算分母 |

## 6. 航空求解能力应怎样分层

### 6.1 当前 FastLDA 可以承担的部分

现有气动适配已经能把设计文档中的翼面和旋翼参数映射到 VLM/BEM，并保留缺 RPM、缺翼型、缺极曲线和概念外形分布等告警。[design](kimi-cite://md-line?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cpackages%5Caero%5Csrc%5Cdesign.ts&line=236&text=const+result+%3D+solveBem%28%7B "citation") 这足以支持“当前设计在某工况下发生了什么”的概念级分析，但不是任务能量、结构、噪声、操稳或适航闭环。

建议先把现有输出规范化为 `AnalysisResult`，补齐单位、适用范围、收敛、证据等级和输入哈希，再增加新求解器。否则即使接入更多外部软件，也只会把更多不可比较的结果堆在面板里。

### 6.2 外部工具的合理位置

| 工具 | 可承担的真实职责 | 与多智能体的连接点 | 不应宣称 |
|---|---|---|---|
| OpenVSP / VSPAERO | 参数化几何、结果管理、无窗口分析、气动与网格接口 | 建模适配器、受控求解任务、参考模型导入 | 现有 FastLDA 已具备其全部能力；OpenVSP 官方 API 支持外部程序与无窗口自动化。[OpenVSP API](kimi-cite://web?url=https%3A%2F%2Fopenvsp.org%2Fapi_docs%2Flatest%2F "citation") |
| SUAVE | 整机、能量网络、任务段、多保真度概念设计与优化 | MissionSpec 映射、任务能量与候选比较 | 当前本地已安装或已完成集成；SUAVE 研究支持整机／能量／任务分析。[SUAVE eVTOL 设计研究](kimi-cite://web?url=https%3A%2F%2Fsuave.stanford.edu%2Fpublications%2FSciTech2019_MClarke_Stanford.pdf "citation") |
| OpenMDAO | DOE、优化、约束、导数和运行记录 | TradeStudy 后端、优化历史、实验复现 | 用模型代替其数值驱动器或约束检查 |
| NASA UAM 参考模型 | 一致假设下的构型、任务和工具链对照 | 黄金样例、回归验证、跨构型比较 | 直接拿参考模型当作用户设计结论；NASA 提供 OpenVSP 几何和 NDARC 任务脚本作为公开参考。[NASA UAM Reference Vehicles](kimi-cite://web?url=https%3A%2F%2Fwww.nasa.gov%2Freference%2Fuam-refs%2F "citation") |
| XFOIL | 低雷诺数、亚音速、孤立翼型的二维黏性与极曲线分析 | 翼型证据、二维极曲线、失效诊断 | 全机三维非定常、严重分离或适航结论；官方文档明确指出其适用范围和失稳／分离限制。[XFOIL 官方说明](kimi-cite://web?url=https%3A%2F%2Fweb.mit.edu%2Faeroutil_v1.0%2Fxfoil_doc.txt "citation") |

噪声和安全不应成为“以后加一条文案”的装饰。NASA 的低噪声 VTOL 研究使用概念设计、综合分析、气动与声学工具的链式协作，体现重量、性能、噪声和成本之间的实际权衡。[NASA 低噪声 VTOL 概念设计](kimi-cite://web?url=https%3A%2F%2Fntrs.nasa.gov%2Fapi%2Fcitations%2F20210014173%2Fdownloads%2F1474_Silva_042121.pdf%3Fattachment%3Dtrue "citation") 对 FastLDA 的启示不是立刻实现高保真噪声求解，而是先让约束、数据缺口和保真度在图中有明确位置。

## 7. 分阶段实施路线

| 阶段 | 交付物 | 完成判定 | 暂不做 |
|---|---|---|---|
| P0：接入可靠性 | Step 5 provider 能力配置；`strict:true` 可选且实测；补 `medium/xhigh`；请求／缓存／token 用量记录 | 离线协议测试＋用户账号的小规模真实冒烟通过；错误不吞掉 | 不借试用名义批量跑大任务 |
| P1：运行地基 | `DesignRunGraph`、不可变 ArtifactStore、任务预算、持久化检查点、审批恢复、幂等执行 | 重启恢复同一节点；无重复提交；输入变化只使受影响后代失效 | 不增加更多角色按钮 |
| P2：首个专业闭环 | MissionSpec → 构型 → 参数化设计 → 几何检查 → 现有气动 → 约束报告 → 人工接受 | 一个固定任务可从空文档完成，失败有路径，所有结果可回放 | 不把当前气动包装为整机性能证明 |
| P3：Trade Studio | DOE／敏感性、候选分支、Pareto 集合、语义化报告、优化历史 | 同预算下与单智能体基线比较，报告质量与成本 | 没有评测前不宣传“自动最优设计” |
| P4：外部生态 | OpenVSP／SUAVE／OpenMDAO 受控适配、公开参考模型回归、课题组实验卡片 | 至少一个外部工具真实执行，结果带版本与适用范围 | 不下载执行不可信脚本，不绕过审批 |

**推荐的第一个垂直样板**不是载人 eVTOL，而是小型多旋翼／复合构型的“载荷与任务约束下的可编辑设计＋几何／气动／能量证据报告”。它可以复用现有黄金样例和参数化设计能力，同时避免一开始就把适航、噪声和复杂结构全部混入范围。

## 8. 如何证明这不是“多智能体架子”

### 8.1 必须有单智能体基线与消融实验

同一批任务至少比较四组：单模型单次生成、单模型工具循环、多智能体无共享账本、多智能体完整任务图。再做消融：去掉独立验证器、去掉语义化报告、去掉结果失效传播、去掉模型分档。只有这样，才能知道收益来自角色数量、更多 token，还是实际架构。

| 指标组 | 指标 | 统计要求 |
|---|---|---|
| 设计正确性 | 首次 Schema 通过率、首次编译率、几何成功率、核心约束通过率 | 失败候选保留在分母中 |
| 求解可信度 | 输入完整率、真实收敛率、过期结果误用率、缺证据误报通过数 | 不收敛和缺失不能记为成功 |
| 协作效率 | 人工修复次数、任务完成时长、重复求解次数、无效角色往返数 | 记录模型时间与本地计算时间 |
| 探索质量 | 可行候选数、约束覆盖率、Pareto 多样性、跨构型成功率 | 不能只报告最佳候选 |
| 成本 | 输入／输出／缓存 token、模型费用、每可行候选成本 | 科研额度单独标注，不与公开价格混报 |
| 人工价值 | 用户接受率、修改幅度、报告可理解性、可追溯检查完成率 | 保留拒绝与中途放弃原因 |

### 8.2 工程验收必须覆盖故障

需要模拟模型超时、工具失败、非法 Schema、几何失败、求解不收敛、运行中取消、进程重启、审批等待恢复、输入改变、旧结果失效、重复事件和重复点击接受。任何恢复或重试都不能造成重复设计事务、重复文件写入或重复外部副作用。

研究演示还必须公开失败样例和模型适用范围。不要把“报告写得更像专家”当成“设计更正确”，也不要让同一个模型既生成候选又给自己的物理正确性最终签字。

## 9. 最终建议与立即可执行的切入点

**当前最值得抓住的不是一次科研额度的短期消耗，而是把真实设计任务变成可复用、可验证、可比较的科研工作流。** 阶跃 Step 5 提供长上下文、多模态、严格结构化和工具调用；FastLDA 的机会在于把这些能力连接到真实参数化设计、真实求解、真实约束和真实版本历史。

建议下一步按以下顺序执行：

1. 先修复 Step 5 的严格 Schema 和推理档位适配，并用少量真实任务验证，不直接运行大规模多智能体实验。
2. 实现 `ArtifactRef + DesignTaskNode + 持久化运行账本`，替换“启动时拼接留言”的协作方式。
3. 用一个固定的小型多旋翼任务打通 MissionSpec → 参数化候选 → 几何／气动 → 约束报告 → 用户接受。
4. 在相同预算下加入单智能体基线和消融实验，再决定是否扩大角色数量或接入更多外部求解器。
5. 只有数据证明有收益后，才发展 Trade Studio、Pareto 探索和课题组知识库等更高级功能。

如果只能选择一个架构优先项，应选择 **不可变产物账本＋任务图**。它是协作、恢复、求解复现、优化、审计和科研数据积累的共同基础；没有它，更多角色只会带来更多不可验证的文本。
