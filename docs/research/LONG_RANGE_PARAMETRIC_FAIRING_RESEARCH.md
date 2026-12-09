# FastLDA 长程任务与两两光顺融合升级调研

> 结论：应同时升级**任务执行模型**与**几何表示**，而不是继续增加单次回答长度。长程任务采用可恢复的 DAG 自动调度；两两融合采用手动选择与 AI 共用的原生参数化操作。第一条工程路径是 `geometry.fuse_fillet`（并集＋接合边圆角），随后扩展 `geometry.blend_surface`（接合曲线＋支撑面＋连续曲面）。
>
> 状态说明：2026-12-09 已完成 WP1 的首个生产垂直切片与 WP2 的首版长程执行器。`design.fuse_fillet` 已接入手动选择、AI 调用、隔离预览、严格验收和单事务撤销，支持椭球机身与等直径圆截面机臂。`design.task_start/resume/revise/status/cancel` 已接入真实 DAG、原生提交回执和预算；真实 Step 节点连续完成融合、提交与校验。`reasoning_content` 的流式／非流式解析和工作台折叠展示已实测。自动模式的 `shell.run`、持久终端与 W1 建模预览不需要逐项审批，审批模式仍确认。`blend_surface`、翼面／任意 STEP／网格融合、源变更自动重建，以及任意进程崩溃下所有副作用的恰好一次保证**尚未实现或未证明**。

![长程建模与两两光顺融合目标架构](assets/long-range-fairing-architecture.png)

## 执行摘要

当前“一个差不多的任务需要多轮继续”的根因，不只是模型单次输出受限，而是**任务边界错误地等同于一次模型回合**。长 JSON、逐条工具、首次预览即返回、宿主几何能力有限共同造成中断。现有 `DesignRunGraph` 已具备依赖节点、幂等键、预算、失败重试、失效传播和恢复状态，应在其上增加真正的自动执行器：每次只生成一个小组件或一个几何操作，校验并提交后自动推进下一节点，只有完成、失败、失效、达到预算、取消或确实需要高风险审批时才停止。[design-run-graph](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cdesign-run-graph.ts&text=async%20recover%28graphId%29 "citation")

“自动润色”则不应是网格美化按钮。可靠实现需要保存源部件、源模板和版本、操作类型、半径或连续性、接合边／支撑关系、容差、输出有效性及重建状态。OCCT 提供并集、圆角、曲面放样、填充、形状历史和有效性检查；现有 `occt-wasm` 与 `brepjs` 已覆盖其中相当一部分接口。普通边圆角与翼身融合是两种不同难度的工作：前者可先做原生垂直切片，后者必须增加截面、支撑面和连续性测量，不能用外观接近替代几何验证。[OCCT 圆角与连续性](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_fillet_a_p_i___make_fillet.html&text=Describes%20functions%20to%20build%20fillets%20on%20the%20broken%20edges%20of%20a%20shell%20or%20solid "citation") [OCCT 曲面填充约束](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_offset_a_p_i___make_filling.html&text=GeomAbs_G1%20%3A%20the%20surface%20has%20to%20pass%20by%203D%20representation%20of%20the%20edge%20and%20to%20respect%20tangency%20with%20the%20first%20face%20of%20the%20edge "citation")

## 1. 现状与真正阻塞点

| 维度 | 当前基础 | 阻塞点 | 升级含义 |
|---|---|---|---|
| 长程任务 | 已有 DAG、幂等键、attempt、ready/running/completed/failed、恢复和预算 | 图主要承担证据记录，尚缺自动选择 ready 节点并持续推进的执行器 | 把“计划”变成可恢复执行，不再让用户逐轮输入“继续” |
| 空文档生成 | 已有完整设计树、64K 请求、续写和连续返修 | 大装配一次性生成错误成本高，返修面过大 | 单步只生成或修改少数部件，验收后推进 |
| 几何表示 | 多数部件由参数生成三角网格；另有 three-bvh-csg 布尔 | 网格缺少稳定 B-Rep 拓扑、接合边与支撑面语义 | 建立可解析 B-Rep 转换与操作参数，不把网格平滑当作制造级融合 |
| 光顺能力 | 依赖内已有并集、截面、实体规范化、圆角、放样、曲面填充、历史与测量 | Compound 不一定是 Solid；边选择、拓扑命名、容差和自交仍可能失败 | 采用分阶段能力，明确可支持模板和失败边界 |
| 自动权限 | W1 建模可自动；工作区文件原本可自动 | `shell.run`、持久终端另有 W3 审批分支 | 自动模式按明确授权范围连续执行，审批模式仍逐项确认 |

权限问题不是错觉。`shell.run` 原描述为“所有模式默认审批”，`terminal.open/write/close` 也独立请求审批。现已在自动和自开发模式中放行这两类工作区操作，审批模式仍请求批准；工作区路径、超时、输出限制和实际运行记录继续保留。`project.save/open/export`、求解器、密钥、插件及其他高风险能力没有被无条件放开。[host-tools](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Chost-tools.ts&text=definition.name%20%3D%3D%3D%20%27shell.run%27%29%20return "citation") [terminal](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cterminal.ts&text=context.mode%20!%3D%3D%20%27auto%27%20%26%26%20context.mode%20!%3D%3D%20%27develop%27 "citation")

## 2. 可行性验证与边界

本次使用依赖内的 `occt-wasm` 创建两个相交椭球，X 方向错开 120 mm，先求并集，再取单实体并对 9 条边施加 5 mm 圆角。最终结果为**有效 Solid**，体积约 1,801,600.99 mm³，面积 90,114.44 mm²，三角网格 26,668 个三角形。第一次直接把 Compound 交给圆角接口被拒绝，提取并规范化单实体后成功，说明“形状规范化”必须是原生操作的必要步骤，而不是附带细节。[fairing-probe](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Ctmp%5Cfairing-probe.json&text=%22shapeType%22%3A%20%22solid%22%2C%20%22isValid%22%3A%20true "citation")

该结果只证明**解析几何的并集圆角路径**可运行，不证明翼身融合、任意三角网格或所有参数组合都稳定。OCCT 官方指出布尔操作会受到自交、容差、接触关系和交线质量影响；圆角也依赖输入形状和参数兼容性。`brepjs` 虽能把三角网格缝成 B-Rep，但每个三角面都可能成为一个平面，接合边选择与圆角复杂度会显著增加。优先使用原模板语义解析重建，网格缝合只能作为受控回退。[OCCT 布尔算法与容差](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Foverview%2Fhtml%2Fspecification__boolean_operations.html&text=The%20Fuzzy%20option%20is%20useful%20on%20the%20shapes%20with%20gaps%20or%20embeddings%20between%20the%20entities%20of%20the%20models "citation") [brepjs STL 导入](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cnode_modules%5C.pnpm%5Cbrepjs%4020.28.3_occt-wasm%405.18.2%5Cnode_modules%5Cbrepjs%5Cdist%5Cio%5CimportFns.d.ts&text=Every%20triangle%20becomes%20its%20own%20B-Rep%20face "citation")

## 3. 两两融合：统一手动与 AI 操作

手动模式下，用户在部件树或视口中选择**恰好两个**部件，打开“光顺融合”面板，选择方式、接合边策略、半径和是否消耗源部件，随后看到隔离候选预览与验收报告。AI 使用完全相同的操作定义和几何构建器，只是参数来源由自然语言转换为 `sourceA/sourceB`。不存在“手动走 OCCT、AI 走另一套网格”的双轨实现，权限、失败和撤销语义也保持一致。

建议把“融合”拆成两个明确操作，而不是一个含糊的“自动美化”。第一操作 `geometry.fuse_fillet` 负责实体并集与圆角；第二操作 `geometry.blend_surface` 负责连续曲面过渡。前者失败时可以调整半径或接合边，后者需要更多几何约束。两者都先形成候选，只有通过结构、几何、需求和保持项检查后才能应用。

| 参数 | 首版建议 | 参数化与失败处理 |
|---|---|---|
| `operation` | `fuse_fillet` / `blend_surface` | 决定构建器与可用参数，禁止不支持的组合 |
| `sourceA/sourceB` | 两个真实 componentId | 记录源 ID、模板、版本、参数快照和世界变换 |
| `edgePolicy` | `junction` / `selected` / `all_supported` | 默认接合边；索引不稳定时用几何指纹和人工确认，不盲选 |
| `radius` | 正数或 `{start,end}` | 常量／变半径；非正、非有限或几何不可达时拒绝，不静默缩小 |
| `continuity` | `g0` / `g1` / `g2` | 仅用于连续曲面；没有法向／曲率测量时不得声称满足 |
| `tolerance` | 显式建模与缝合容差 | 记录输入和结果，不用过大容差掩盖错位 |
| `sourcePolicy` | `consume` / `preserve` | 默认消耗活动源并保留语义配方；保留源时必须避免重复质量与重复气动计算 |
| `rebuildPolicy` | `mark_stale` | 源变更只标记过期，不悄悄展示旧结果为最新；用户或自动任务再重建 |
| `acceptance` | 有效性、非空、包围盒、体积／面积、保持项 | 本地确定性验收，不能由模型自报“已光顺”替代 |

建议将结果保存为派生操作节点，而不是把三角网格当作唯一真相。源被消耗时，配方仍保留源模板和参数快照，可修改半径后重新生成；源被保留时，应明确其仅作构造参考，并从活动质量与气动计算中排除。若当前文档尚无 `derived/construction` 标记，需要先补充该语义，不能仅靠 `hidden` 隐藏源部件来避免重复质量。

### 3.1 已实现的生产切片与证据边界（2026-12-09）

- `apps/desktop/src/renderer/src/bridge/fairing.ts` 负责真实 OCCT 构建；`fairing-port.ts` 把构建器注入 UI 的结构类型端口。共享 UI 不再直接引用桌面实现，内核纯度门禁已通过。手动“操作 → 光顺融合（两部件）”与 AI 的 `design.fuse_fillet` 都进入同一个候选工作流。
- 当前接受椭球机身、圆截面圆柱／圆锥机臂和 `fastlda.wing`／`std.wing` 模板或解析截面翼面，要求单位缩放、非镜像和真实体积交叠。机臂 `taper∈[0.1,1]`：1 使用圆柱，其余使用圆锥；自定义机身截面、任意 STEP／网格仍明确拒绝。
- 翼面融合使用原生上下表面连续插值曲线及显式前缘、后缘闭合线，再进行真实放样、并集与接合边圆角；STEP 导出默认折线放样未改变。`tests/unit/fairing-wing.test.ts` 的 NACA 0012 截面翼身场景和锥臂场景均通过有效实体、非零体积、闭合流形和重复哈希验收。该结果不代表任意翼型、位置、半径均已覆盖。
- 世界变换使用 OCCT 要求的 3×4 行主序矩阵。并集必须恰好产生一个有效且非零体积的 Solid；分离实体、零体积和无效结果均失败，不丢弃第二个实体来伪造成功。
- 接合边通过两张邻面、非零长度、端点、长度和曲线上采样点映射回并集实体，不把源曲面的接缝或原两部件的独立交线误当作新实体边。闭合双弧的变半径在两个连接点使用连续的起止值；无法构造时返回可定位错误，不静默缩小半径。
- 结果同时经过 OCCT 有效性和持久网格闭合流形检查。面边界的重复顶点以 `0.0001 mm` 容差焊接，法线保留并归一化；不通过填孔或放宽验收来掩盖失败。证据包含真实体积、面积、精确 AABB、三角形数和拓扑计数。
- 源模板、版本、参数快照、世界变换、半径、源策略、边策略和 `sourceHash` 保存在派生配方中。当前持久几何是派生三角网格，未持久化原始 B-Rep。源变化自动标记 `stale` 并按权限重建；保留源时读取最新参数，已消耗源时仅用快照构造临时文档，不复活源部件。`preserve` 的活动质量／气动重复排除尚未实现。
- 新增 `component.update_derived` 原子替换派生结果，保留 ID、父级与引用；AI 目录将它限制为 W2 内部事务，模型使用 `design.rebuild_fairing`，不能直接伪造网格。自动／开发模式不逐项询问，审批模式标记过期后由显式重建提交，计划模式保持只读。失败保留旧网格并停止同指纹重试，后续修改和显式手动重试仍可继续。
- 修复了 `CommandBus.applyPreview` 重新生成新部件 ID 的问题：接受预览沿用预览阶段签发的 ID 和 `clientId` 映射。`tests/unit/fairing-rebuild.test.ts` 的 8 项测试、核心 ID 重放测试及融合／权限测试均通过。
- 隔离 Electron 渲染窗口在 `file://` 下完成真实 WASM 加载、融合、应用、源改参自动重建及三次撤销。结果为 27,326 个三角形，`geometryStatus=pass`、`watertight=true`；初始应用 revision=2，自动重建 revision=4，派生 ID 保持不变、网格已更新、0 次审批请求，最终恢复两个源部件；证据为 `tmp/fairing-renderer/dist/report.json`。该测试未打开用户设计、未调用模型服务，也不等同于完整应用窗口的人工视觉验收。

## 4. 几何实施路线

### 4.1 第一条：`geometry.fuse_fillet`

第一阶段只支持可以稳定解析重建的模板，例如椭球机身、圆柱／圆锥机臂及其世界变换。构建顺序为“参数与变换 → B-Rep → 布尔并集 → 单实体规范化 → 接合边选择 → 圆角 → 有效性、体积、面积与 AABB 验收 → 网格化”。圆角选择默认限定在接合边或明确支持的边集，不能像本次可行性脚本一样对所有结果边盲目圆角；脚本只用于证明接口可用。

接合边可以从 `section`、边面邻接和几何指纹中取得。指纹至少包括长度、包围盒、曲线类型、中心位置和相邻面哈希，不能仅保存 `edge[7]` 这种索引。OCCT 的形状历史能区分 generated、modified、deleted，可用于追踪操作后的来源；真正跨参数修改的稳定引用仍需结合模板语义和几何指纹，而不是期待索引永远不变。[OCCT 形状历史](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Foverview%2Fhtml%2Focct_user_guides__modeling_algos.html&text=The%20history%20information%20consists%20of%20information%20about%20Deleted%20shapes%2C%20Modified%20shapes%20and%20Generated%20shapes "citation")

### 4.2 第二条：`geometry.blend_surface`

翼身过渡需要接合曲线、支撑面、截面和连续性。可先根据翼根截面和机身交线建立边界，再使用 `ThruSections` 放样或 `MakeFilling` 生成过渡面，最后与两侧曲面缝合成实体。若使用 `brepjs` 的 `blendSurface`，它能直接在两条边链及相邻面之间建立 G1/G2 过渡面，但其声明依赖 **brepkit**；当前加载器注册的是 `occt-wasm`，因此必须先完成内核能力注册和验收，不能直接调用后就声称支持。[brepjs blendSurface](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cnode_modules%5C.pnpm%5Cbrepjs%4020.28.3_occt-wasm%405.18.2%5Cnode_modules%5Cbrepjs%5Cdist%5Ctopology%5CsurfaceBlendFns.d.ts&text=Bridge%20two%20edge%20chains%20with%20a%20face%20that%20is%20G1%20or%20G2%20continuous "citation")

G1／G2 必须实测。沿接合边采样，比较两侧位置、法向夹角和曲率差，阈值作为参数与结果元数据保存。`MakeFilling` 的 G1 约束要求边在支撑面上有表示，G2 还涉及曲率；如果边界、支撑关系或截面方向不满足，应返回可定位错误，不能退回普通三角网格后仍标记“G2 光顺”。[OCCT ThruSections](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_offset_a_p_i___thru_sections.html&text=Describes%20functions%20to%20build%20a%20loft%20passing%20through%20a%20set%20of%20sections%20in%20a%20given%20sequence "citation") [OCCT MakeFilling](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_offset_a_p_i___make_filling.html&text=GeomAbs_G2%20%3A%20the%20surface%20has%20to%20pass%20by%203D%20representation%20of%20the%20edge%20and%20to%20respect%20tangency%20and%20curvature%20with%20the%20first%20face%20of%20the%20edge "citation")

## 5. 长程任务执行器

建议新增 `DesignRunOrchestrator`，而不是继续扩大 `runTurn`。它读取 DAG 中 ready 节点，调用一个短输入的模型或原生操作，完成验收并写回 outputRefs，再解锁依赖节点。每个节点只处理一个机身、一个机臂组、一个旋翼组、一个融合操作或一个验收门。节点参数应是当前子任务和必要引用，不重复发送整架飞机的历史 JSON。

现有图已支持节点依赖、幂等键、attempt 和恢复；恢复时 running／waiting-approval 回退为 pending，revise 会创建新的 attempt 并使旧分支失效。自动调度只负责执行这些已有状态，不另造一套“虚拟成功”的进度。任务结束条件必须显式为：全部完成、用户取消、源 revision 失效、不可恢复失败、预算耗尽或真正需要额外权限。[DAG 恢复](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cdesign-run-graph.ts&text=node.status%20%3D%20%27pending%27 "citation") [DAG 新 attempt](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Capps%5Cdesktop%5Csrc%5Cmain%5Cai%5Charness%5Cdesign-run-graph.ts&text=const%20attempt%3A%20DesignTaskNode%20%3D%20%7B "citation")

| 操作 | 用途 | 自动模式行为 |
|---|---|---|
| `design.task_start` | 创建带依赖、验收和预算的任务 DAG | 启动后立即调度 ready 节点，无需再输入“继续” |
| `design.task_resume` | 恢复暂停、失败修复或进程重启后的任务 | 从 pending/ready 继续，不重复已保存的完成回执；未决副作用保留恢复边界 |
| `design.task_status` | 返回节点状态、输出、错误和预算 | 工作台展示真实进度与当前阻塞原因 |
| `design.task_cancel` | 停止后续调度 | 已完成事务保留可撤销，不强行回滚有效成果 |
| `design.task_revise` | 根据失败诊断创建新 attempt | 旧分支 stale；失败节点及依赖其新输出的下游创建新 attempt，不整器重跑 |

预算必须分两层：节点层限制单次模型／工具／时长，任务层限制总节点数、总模型调用和总时长。当前图最多 128 个节点，默认允许最多 256 次模型调用、2048 次工具调用和 4 小时，自动／自开发模式的单回合工具步数下限为 64。它们都是资源上限而不是消耗目标；通过验收、取消、重复诊断或无 revision 进展必须提前停止。长程任务应在开始时显示预计步骤和允许的最大消耗，并在权限模式、工作区和预算范围内持续推进；不能用无限“继续”掩盖失控重试。需要外部资料时可通过 `web.search` 选择公开网页、帖子或图片，查询只包含公开主题，图片像素不写入证据图；检索不是所有任务的硬门槛。

### 5.1 首版执行器的真实实现与边界（2026-12-09）

- 已实现 `model`、`tool`、`gate`、`approval` 节点及依赖调度。模型节点生成或修改，工具节点调用真实几何，门节点执行确定性验收；首版自动启动与恢复限于自动／自开发模式，不向节点开放任意 shell 或文件写入，也不允许递归任务。显式 approval 节点仍会请求批准。
- 模型调用在每次真实 HTTP 请求前计量，续写和工具循环不能绕过预算；工具调用包含模型内部调用与内部提交。节点和总时长均在执行前后检查，超时后返回也不能误标为完成。
- 融合与定稿工具产生已验收预览后，自动模式通过内部提交接口获得真实 revision。模型即使只返回文字，也会取得该提交回执；同一 previewId 去重，不能把“生成预览”误记为“已提交”。
- 新 attempt 的依赖会接到对应的新分支，避免旧下游永久 stale。累计用量随 DAG 落盘，恢复不会把预算重置为零。
- 完成结果先写不可变证据，再标记节点完成。恢复时可使用已保存的完成回执而不重新执行；但副作用已发生、回执尚未落盘的极小窗口无法自动证明，**不宣称任意进程崩溃下所有外部副作用都恰好一次**。
- 真实 Step 验收 `tmp/long-run-step-eval/result.json` 已连续完成“模型调用融合 → 自动提交 → 核心校验”：2 次模型调用、3 次工具调用，revision=2，最终 1 个融合实体，核心校验通过，0 次审批请求。该验收不证明所有模型提示、所有部件类型或所有产品都能稳定完成。
- `reasoning_content` 与回答正文分开解析。流式增量和非流式完整响应都进入 `model.reasoning`，工作台默认展开真实思考并支持手动折叠、结束后保留；阶段摘要单独展示。选择 `none` 会关闭思考，服务未返回该字段时不伪造文本。实测该长程任务收到 197 个思考事件，最后完整文本 1,896 字符；报告只记录数量，不记录思考正文。
- 已删除的历史保存工作区会回退到有效目录，目录选择框不再使用失效的系统记忆位置；首次由用户显式指定的新工作区仍允许创建，两种行为已有独立测试。

## 6. 参数化保存、重建与验证

每个派生结果至少保存 `sourceIds`、源模板和版本、源参数快照、世界变换、操作类型、操作参数、生成器版本、结果哈希和状态。缓存网格只是派生显示与导出数据，不是唯一来源。修改半径或源参数时，根据配方重新构建；若接合边引用失效，应明确标记 `stale`，让用户重新选择边或让 AI 根据新证据提出修复，而不是用旧边索引生成不可预期结果。

推荐验收分为四层：输入模板与源引用是否受支持；输出是否非空、有效、封闭且满足单实体要求；位置、AABB、体积、面积和保持项是否满足；若声明连续性，法向与曲率是否满足阈值。任何一层失败都不能自动应用。网格可用于视口和交换，STEP 应由 B-Rep 导出，避免仅通过三角化结果宣称制造级连续曲面。[OCCT BRepCheck](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_check___analyzer.html&text=A%20framework%20to%20check%20the%20overall%20validity%20of%20a%20shape "citation") [OCCT 体积与面积测量](kimi-cite://web?url=https%3A%2F%2Fdev.opencascade.org%2Fdoc%2Frefman%2Fhtml%2Fclass_b_rep_g_prop.html&text=Updates%20%3Ccode%3ESProps%3C%2Fcode%3E%20with%20the%20shape%20that%20contains%20the%20principal%20properties%20of%20the%20surfaces "citation")

## 7. 分阶段实施计划

| 阶段 | 交付内容 | 关键验收 | 当前状态 |
|---|---|---|---|
| WP0：权限与证据 | 自动 shell／终端不再逐项审批；审批模式保留确认；桌面实际产物更新 | 自动无审批请求、审批仍请求、路径边界与运行记录保留 | **已修改代码；相关 23 项定向测试通过；桌面已构建** |
| WP1：两两并集圆角 | `design.fuse_fillet` 参数、解析 B-Rep、单实体解包与校验、接合边圆角、候选预览、撤销 | 椭球／圆机臂成功；Compound 不误当 Solid；非法半径、分离边、失败均不应用 | **首个生产切片已完成**：5 项真实几何／事务测试通过，真实 Electron 文件模式闭环通过；模板范围仍受限 |
| WP2：长程自动调度 | 任务创建、ready 调度、节点验收、自动下一步、暂停／恢复／取消、预算与真实进度 | 跨多次调用自动完成；完成回执恢复不重复执行；失败及受影响下游创建新尝试 | **首版已实现并实测**：8 项调度测试、真实原生融合集成与真实 Step 长程任务通过；任意崩溃的副作用恰好一次仍不承诺 |
| WP3：参数化重建与更多模板 | 配方持久化、源变更 stale、圆柱／圆锥／截面翼面支持、稳定 ID 自动重建 | 改参可重建；源引用失效可定位；非目标保持；失败保留旧网格 | **本轮已实现并验收**：8 项重建测试、2 项锥臂／翼身测试及真实 Electron 自动重建通过；翼型资产替换失效与保留源质量／气动排除仍需补充 |
| WP4：连续曲面融合 | 接合曲线、支撑面、G1/G2 放样／填充、缝合和连续性测量 | 位置、法向、曲率、有效性与导出均通过；失败可回退 | 依赖 brepkit 能力注册或 OCCT 直接实现，尚未验证 |

本次第一条实施切片只覆盖 WP1 的“两个解析部件”：`apps/desktop/src/renderer/src/bridge/fairing.ts` 是几何构建器，`fairing-port.ts` 将其接入 UI 端口；候选预览、原生工具、EditorStore 和撤销复用既有事务。手动选择两个部件与 AI 调用进入同一构建器。core 主进程不直接加载 OCCT，渲染层几何代码也没有复制到 AI 包。

WP2 应与 WP1 共用节点操作：融合是 DAG 中的一个 `tool` 节点，验收是 `gate` 节点。这样复杂整机可以由“生成机身→生成机翼→融合翼身→生成机臂组→融合机臂→整机检查”组成。单步失败只产生局部诊断和新 attempt，而不是要求整个大 JSON 重新生成。

## 8. 风险与明确不做的事项

拓扑命名是长期风险。OCCT 的 history 能追踪形状变化，但源参数改变后，结果边索引仍可能重排，因此需要模板语义、几何指纹和人工选择兜底。布尔、缝合和圆角都可能因为接触、重叠、非流形、过大半径或自交失败；这些失败应停止当前节点并回传诊断，而不是静默降级为视觉平滑。

性能也必须单独验证。早期可行性脚本对全部结果边圆角，输出 26,668 个三角形；生产切片只处理真实接合边，文件模式验收输出 27,326 个三角形，两者的边集与网格处理不同，不能直接比较耗时。复杂翼身和网格缝合会进一步增加拓扑和面数。应使用异步构建、节点级超时和取消，必要时使用现有 worker 能力，避免光顺时冻结建模界面。气动计算不能默认继续把融合前源部件与新实体同时计入，否则可能重复质量与重复面元；`sourcePolicy` 必须同步影响活动设计、质量和气动范围。[brepjs 网格导入成本](kimi-cite://text?path=D%3A%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5C%E5%A4%9A%E6%97%8B%E7%BF%BC%E8%B0%83%E7%A0%94%5CFastLDA%5Cnode_modules%5C.pnpm%5Cbrepjs%4020.28.3_occt-wasm%405.18.2%5Cnode_modules%5Cbrepjs%5Cdist%5Cio%5CimportFns.d.ts&text=Every%20triangle%20becomes%20its%20own%20B-Rep%20face "citation")

本方案不承诺任意 STEP／网格一键光顺，不承诺 G2 在未测量时成立，不承诺连续曲面总是存在，也不建议让 AI 通过 `shell.run` 编写不可追踪的临时脚本来替代原生融合命令。shell 的自动放行仅针对用户已明确授权的自动执行范围；其 cwd 限制不是操作系统沙箱，命令仍具有进程自身权限。高风险文件、外部资源、密钥、插件与求解器权限继续按各自策略处理。

## 9. 推荐的立即实施顺序

先完成 WP1 的“手动选择两个解析部件 → 并集 → 接合边圆角 → 预览／撤销”闭环，同时让 AI 以 `sourceA/sourceB/radius` 调用同一构建器。随后将这一操作登记为 DAG 的原生 `tool` 节点，使长程任务能够自动执行下一步，而不是把整机生成与融合全塞在一条回答中。最后才扩展到翼型截面、支撑面和 G1/G2 曲面。

这一顺序能在不推翻现有文档、事务、预览和权限架构的前提下，直接解决三类实际问题：反复输入“继续”、几何功能不足、自动模式仍被打断。它也是风险最低的路线：先证明原生操作真实可用，再扩大模板与连续性，而不是先做一个覆盖所有部件但结果不可验证的“自动润色”按钮。


## 10. 长程通用化与整机实测补充（2026-12-10）

本轮已把第 5 节路线扩展为通用目标驱动闭环，而不是针对某一机型写死流程。长程节点先按当前 `task.prompt` 判断生成／只读意图；后续整机生成不继承上游研究的只读措辞。失败返修携带真实诊断、revision 和保持项，自动创建新 attempt 并重跑原验收；直接设计树及合法单节点导入包裹均可恢复，但校验标准未放宽。

任务总上限为 256 次模型调用、2048 次工具调用和 4 小时，自动／自开发模式单回合工具步数下限为 64；通过、取消或重复无进展会提前停止。`web.search` 已进入长程工具白名单，研究证据不保存图片 base64；检索不是所有建模任务的硬门槛，避免把复刻型任务流程过拟合到所有设计请求。

真实 Step 类 Joby 整机任务 `tmp/long-run-joby-eval/result.json` 已通过：15 个根级部件，6 个五叶旋翼、4 个电池包、固定翼与尾翼；4 次模型调用、3 次工具调用、约 241 秒，revision=1，1 次真实预览提交、0 次审批请求。最终候选还完成真实几何投影与逐部件测量，15 个场景部件均有效、闭合且体积非零，报告为 `tmp/joby-model-smoke/dist/report.json`。

本次成功任务没有发起多模态请求，也没有研究记录。尺寸为用户假设，结果只证明所声明参数化布局、几何和事务可以跑通，不证明真机外观复刻、材料、气动、强度或适航性；更没有证明任意复杂产品都能一次得到高保真结果。生产源码不存在 Joby 专用逻辑。

发布候选在标准 Node 24.21.0 下通过 159 个测试文件、1287 项测试及完整工程门禁。打包诊断发现当前命令宿主以 Electron 模拟 Node 时会将 `.asar` 错判为目录；使用隔离标准 Node 与 pnpm 后 unpacked 应用已生成。安装程序和便携包另行验收，不用 unpacked 中间产物冒充可分发安装包。
