# FastLDA Copilot Harness 升级设计

> 范围：`experiment/native-aero` 本地实验线。目标是让 Copilot 成为可观察、可审批、可扩展、可取消的 agent 运行时，而不是“输入一句话，赌一次模型返回”的聊天框。

## 1. 主流 harness 的共同点

调研以官方文档为主，检索日期为 2026-11-30。

### 1.1 OpenAI Codex

- 沙箱与审批是两个维度：沙箱决定技术上能访问什么，审批决定何时必须停下来询问。常见组合是 `read-only`、`workspace-write` 与 `on-request`、`never`。
- 配置支持模型、推理档位、审批、沙箱、MCP 与 profiles；计划/只读操作和实际写入必须分开。
- 工具调用应具有超时、取消、网络边界和可审计记录。

来源：
- https://developers.openai.com/codex/agent-approvals-security
- https://developers.openai.com/codex/sandboxing
- https://developers.openai.com/codex/config-file/config-basic
- https://developers.openai.com/codex/config-reference

### 1.2 Claude Code

- 权限模式包括手动、接受编辑、计划、自动等；计划模式是系统强制只读，不是提示词里的“请不要修改”。
- 工具、权限规则、hooks、MCP、插件和技能分别承担不同职责；拒绝规则的优先级高于模式带来的便利。
- Agent Skills 使用 `SKILL.md`，先加载名称和描述，只有选中技能时才加载正文，避免上下文无限膨胀。
- 运行过程可以输出结构化事件，便于界面展示和中断。

来源：
- https://code.claude.com/docs/en/permission-modes
- https://code.claude.com/docs/en/permissions
- https://code.claude.com/docs/en/tools-reference
- https://code.claude.com/docs/en/skills
- https://code.claude.com/docs/en/hooks

### 1.3 Gemini CLI

- 提供默认审批、自动编辑、只读计划和显式高自主权模式。
- 扩展、技能、MCP、hooks、checkpoint、会话恢复和 headless 运行是 harness 能力，不属于某个模型本身。
- 扩展安装不等于批准其所有动作，危险工具仍需独立策略。

来源：
- https://geminicli.com/docs/
- https://geminicli.com/docs/reference/configuration/
- https://geminicli.com/docs/reference/commands/

### 1.4 VS Code Copilot

- 明确区分工具可用性、工具审批和执行沙箱；模型品牌不决定权限，harness 才决定权限。
- Ask、Agent、Plan 是不同工作流；批准计划不等于批准之后的每个工具动作。
- 工具来源包括内置工具、扩展和 MCP；界面允许按会话选择能力。
- Agent Skills 是跨工具开放格式，按相关性渐进加载。

来源：
- https://code.visualstudio.com/docs/agents/run/tools
- https://code.visualstudio.com/docs/agents/run/approvals
- https://code.visualstudio.com/docs/agents/run/planning
- https://code.visualstudio.com/docs/agent-customization/agent-skills
- https://code.visualstudio.com/docs/agents/run/agent-harnesses

## 2. 对现有 FastLDA 的诊断

现有优点必须保留：

1. 所有设计修改仍经统一命令系统，不在 React 中直接改文档。
2. `baseRevision`、预览过期和冲突拒绝机制完整。
3. 模型服务配置、密钥加密、日志脱敏和进程边界已经存在。
4. OpenAI 兼容客户端已有超时、重试、结构化错误和能力降级。

关键差距：

| 领域 | 旧实现 | 升级目标 |
| --- | --- | --- |
| 回合 | 单次模型请求，少量只读设计工具 | 有界 agent loop，工具结果回灌，模型可继续行动 |
| 历史 | 把最近消息拼成一大段用户文本 | 结构化消息，独立 current request，限制长度 |
| 模式 | “自动执行修改”复选框 | 计划 / 审批 / 自动三种明确模式 |
| 思考 | 藏在 provider 高级参数 | 每回合可选关闭 / 低 / 中 / 高 / 最高 |
| 工具 | 仅设计读取和命令预览 | 文件、搜索、命令行、Web、技能、插件与设计工具并存 |
| 审批 | 只有设计预览接受/拒绝 | 文件写入、命令和越界操作有统一审批卡 |
| 技能 | 无 | 标准 `SKILL.md` 扫描、导入、启停和按需加载 |
| 插件 | 无 | 本地签名前的实验性 JSON 清单、导入、启停和工具命名空间 |
| 可观察性 | “正在思考…”、“请求失败” | 模型、工具、审批、错误和耗时的事件时间线 |
| 控制 | 请求期间无法停止 | 取消模型请求和等待中的工具/审批 |
| 工作区 | 无统一根目录 | 显式工作区，文件工具默认限制在根目录内 |
| 持久化 | 模型配置持久化，运行状态不留痕 | 运行事件可回放；扩展与工作区配置持久化 |

## 3. 目标架构

```text
React Copilot 面板
  ├─ 会话 / 模式 / 思考档位 / 活动轨迹 / 审批卡
  └─ 模型、工具、技能、插件、工作区设置
                  │ 白名单 IPC + 主进程事件
                  ▼
Electron 主进程 Harness Host
  ├─ Run Registry：运行 ID、AbortController、取消
  ├─ Approval Broker：一次性审批 Promise、超时与拒绝
  ├─ Workspace Guard：路径规范化、工作区边界、大小限制
  ├─ Skill Registry：用户目录 + 工作区目录，渐进加载
  ├─ Plugin Registry：JSON 清单、工具命名空间、启停
  └─ Host Tools：文件 / 搜索 / shell / Web / 扩展
                  │
                  ▼
@fastlda/ai（纯 TypeScript，无 Electron / Node 全局）
  ├─ Provider / Secret / ModelClient
  ├─ Context Builder / Plan Parser / Plan Validator
  ├─ Agent Loop / Tool Registry / Event Types
  └─ Design Preview（只生成命令，不直接提交）
                  │
                  ▼
Renderer 内唯一 CommandBus
  └─ preview → 用户接受，或自动模式按当前策略 apply
```

### 3.1 四种工作模式

- **计划**：只读工具可用；文件写、shell 和设计预览不提供给模型。设计命令只转成方案说明，不产生可提交预览。
- **审批**：只读工具可直接执行；文件写入、命令、设计修改均需用户动作。设计修改仍使用原有预览卡。
- **自动**：允许工作区内的常规读写与设计预览自动应用；shell、工作区外访问和插件声明的危险动作仍需审批。此版本不把“自动”伪称为操作系统级沙箱。
- **自开发**：面向工作区代码修改与测试，沿用文件检查点和命令审批；shell、依赖安装、Git 写操作仍需审批。

权限判定顺序：硬禁止 → 计划只读 → 工具/插件是否启用 → 路径与参数校验 → 模式审批 → 执行。UI 上的允许不能覆盖硬禁止。

### 3.2 工具契约

每个工具必须声明：

- 稳定名称与 JSON Schema；
- 权限级别：`R0`、`R0_PRIVACY`、`W1`、`W2`、`W3`、`W4`；
- 当前模式是否可见；
- 超时、取消、参数与结果截断；
- 结构化错误码；
- 是否需要审批以及审批摘要。

模型永远看不到 `design.apply_preview` 之类只能由用户触发的工具。宿主工具也不能绕开设计命令系统修改 `FastLDADocument`。

### 3.3 技能

支持以下目录：

- `<userData>/copilot/skills/<name>/SKILL.md`
- `<workspace>/.agents/skills/<name>/SKILL.md`
- `<workspace>/.fastlda/skills/<name>/SKILL.md`

只解析受限 frontmatter：`name`、`description`。正文通过 `skills.load` 按需读取；清单中只注入名称和摘要。导入采用本地目录复制，不执行技能里的脚本，不自动安装依赖。技能文本是操作指导，不是提升权限的依据。

### 3.4 插件

实验版采用声明式 JSON 清单，避免直接加载未知 JavaScript：

```json
{
  "schema": "fastlda.copilot-plugin/v1",
  "id": "example",
  "name": "Example",
  "version": "0.1.0",
  "tools": [
    {
      "name": "lookup",
      "description": "Query an HTTP endpoint",
      "kind": "http",
      "method": "GET",
      "url": "https://example.com/search?q={{query}}",
      "permission": "R0",
      "parameters": {
        "type": "object",
        "properties": { "query": { "type": "string" } },
        "required": ["query"]
      }
    }
  ]
}
```

工具以 `plugin.<id>.<name>` 暴露。HTTP 与命令插件均受审批、超时、结果大小和错误脱敏约束。该清单格式不是完整 MCP 替代品；后续可在同一 registry 下增加 MCP transport，而不改变 UI 和审批模型。

## 4. 可靠性与安全边界

1. **无空结果假成功**：每个失败都有 `code + message + hint`，工具异常进入活动轨迹。
2. **流式与降级都真实**：支持 SSE 的增量正文与 tool_calls 聚合；服务不支持流式时明确回退为完整响应。运行状态事件与模型正文是两类通道。
3. **不得假称 OS 沙箱**：文件工具有工作区边界；shell 在自动模式仍默认审批，因为仅限制 `cwd` 不能限制子进程写绝对路径。
4. **密钥隔离**：API 密钥只走现有 SecretManager；插件配置与事件日志不保存密钥字段。
5. **外部内容不可信**：Web、文件、技能和插件返回文本都是数据，不得提高权限。
6. **取消可到达**：模型请求、shell、文件操作和审批等待都检查运行取消状态。
7. **预览防冲突**：设计修改继续使用 `baseRevision`，版本变化时不自动改写版本重试。
8. **限制资源消耗**：工具循环、文件大小、搜索结果、shell 输出、HTTP 响应、历史长度和审批超时均有上限。

## 5. 界面信息架构

- 顶栏：连接状态、模型名、运行状态、设置与收起。
- 模式条：计划 / 审批 / 自动；第二行选择思考档位。
- 对话区：用户与助手消息、阶段性状态、工具活动折叠卡、审批卡、设计预览卡。
- 输入区：上下文开关、Web 开关、技能提示、发送/停止。
- 设置区采用 tabs：模型、工具、技能、插件、工作区；危险能力显示实际边界，不用含混的“全自动安全运行”。

## 6. 验收矩阵

| 验收点 | 必测行为 |
| --- | --- |
| 计划只读 | 文件写、shell、设计提交不可用；模型只能给方案 |
| 审批 | 未批准前工具不执行；拒绝返回明确错误；批准仅生效一次 |
| 自动 | 工作区内文件写可执行；shell 仍需审批 |
| 文件边界 | `..`、绝对路径、符号链接逃逸被拒绝 |
| 文件编辑 | 精确替换；旧文本不存在时失败，不写文件 |
| shell | 有退出码、stdout/stderr 尾段、超时与取消 |
| 技能 | 能扫描、导入、启停、按需读取；坏 frontmatter 有错误 |
| 插件 | 能导入、启停、生成命名空间工具；未知类型拒绝 |
| 思考档位 | 当前选择覆盖 provider 默认参数 |
| 历史 | 以 role/content 结构进入请求，不再伪造单个用户提示 |
| 取消 | 模型与审批等待可终止，界面不永久 busy |
| 设计 | 预览仍可接受/拒绝；revision 冲突不被自动吞掉 |
| 降级 | 不支持 tools 的服务仍能问答或返回 JSON 计划 |

## 7. 后续路线

1. 为已有 MCP stdio / Streamable HTTP 增加 OAuth 生命周期。
2. 引入真正 OS 级命令沙箱后，再提供更少打扰的自动命令模式。
3. 增加会话分支、子智能体任务的正式持久化与恢复。
4. 将插件权限声明、发布者、签名和来源校验加入分发链。
5. 通过 MCP 或显式原生适配器扩展 Blender、SolidWorks 等外部工具，而不是让模型依赖屏幕点击。


## 8. 架构 RFC：接口方案对比与选择

### 候选 A：继续扩张 `AiService`

- 接口：`runTurn(input)` 接受所有模式、附件、插件和宿主细节。
- 优点：改动文件最少。
- 缺点：纯逻辑包会知道文件、Electron、进程和对话框；现有单元测试会逐渐变成环境集成测试。
- 结论：拒绝。这会把当前的浅交互问题变成更大的耦合。

### 候选 B：全部重写为独立 Agent Runtime

- 接口：`start(session, task)` 接管模型、文档、界面和文件，设计命令也移入新运行时。
- 优点：概念上最整齐，便于未来支持其他宿主。
- 缺点：需要迁移 provider、secret、preview 和 UI 状态，实验线风险过大；会产生第二套设计写路径。
- 结论：当前不采用，待 MCP 和多宿主需求明确后再评估。

### 候选 C：深模块 + 端口适配（采用）

对界面暴露的少量稳定入口：

```ts
interface CopilotHarness {
  run(input: RunInput): Promise<RunResult>
  approve(approvalId: string, approved: boolean): Promise<boolean>
  cancel(runId: string): Promise<boolean>
  capabilities(): Promise<Capabilities>
  importAttachments(files?: FileInput[]): Promise<AttachmentReport[]>
}
```

内部拆成三层，但调用方不需要了解其复杂度：

1. `@fastlda/ai`：纯模型协议、结构化历史、有界工具循环、计划/权限上下文与事件类型。
2. 主进程 `HarnessRuntime`：`tools + capabilities + instructions + approve + extensions`，隐藏路径、子进程、审批和插件实现。
3. 渲染进程 `AiPort` + `EditorStore`：把运行事件与唯一 CommandBus 汇总为一个可观察状态。

依赖策略：React 不进入 AI 包，Node/Electron 不进入纯 AI 包，主进程不创建第二条几何管线，附件命令仍走 CommandBus。

测试影响：模型协议在包边界测试；文件/审批在宿主工具边界测试；UI 只测试状态迁移；真实窗口只覆盖渲染、拖放、预览和 IPC 接线，不重复证明解析算法。

该方案是 A 的兼容性与 B 的可扩展性之间的折中，也是当前最优解：新增 MCP transport 或 OS 沙箱时可替换宿主适配器，不需要再次重做面板。

> 这是本地实验线的私有 RFC；没有擅自向 GitHub 发布项目内容。


## 9. 实验版使用入口

1. 在仓库根目录运行 `启动FastLDA.cmd`，打开顶部 **Copilot**。
2. 第一次使用进入“设置 → 模型”，填写 OpenAI 兼容地址、模型和可选密钥；保存后运行“测试连接”。
3. 主面板选择模式：
   - **计划**：只读分析，不能提交设计或写文件。
   - **审批**：文件写入、shell 和插件动作逐项确认，设计使用预览卡。
   - **自动**：可撤销设计预览自动应用，工作区文件可写；shell 仍审批。
   - **自开发**：面向代码项目，工作区读写 + 命令测试 + 验证纪律；shell、依赖和 Git 写操作仍审批。
4. “默认思考 / 关闭 / 低 / 高 / 最高”按当前回合覆盖 provider 的思考参数；服务不支持时显示真实错误。
5. 拖入文件或点击“＋ 附件”：
   - 翼型：DAT/TXT/CSV/VSP，Selig、Lednicer、OpenVSP 规范化与诊断。
   - 平面轮廓：DXF/SVG，生成翼面截面草案。
   - 网格：STL/OBJ/GLB，单位、坐标、拓扑与节点变换诊断。
   - CAD：STEP/STP，经 OCCT 读取后生成网格级逆向草案。
   - 资料：JSON、Markdown、代码等作为受限上下文；项目文件不会绕过正常打开校验。
6. 附件卡上的“预览”只生成命令预览；接受后才进入设计历史。网格导入不会声称恢复参数化特征。
7. “设置 → 技能”安装包含 `SKILL.md` 的本地目录；“插件”安装本文所述 JSON 清单；“工作区”选择自开发项目根。
8. “测试连接”先验证连通性，再用无副作用 `harness_ping` 探测工具通道；只有真实返回 tool_call 才将工具能力保存为已验证。
9. 点击“协作”可派发建模、求解、分析角色。输入框内容就是子任务；建模命令回到父会话预览，求解运行仍需计算审批。角色间通过有界留言板共享证据，不共享权限。
10. 选中机身点击“自定义机身草图”：默认是 3 个矩形截面，可增删截面、加点/删点、拖动局部 Y/Z 点、编辑站位与长度、导入 DXF/SVG。应用时一次事务提交；“快速椭球”保留原快速布局入口。
11. 旋翼“气动翼型”选择器与几何共用 `airfoilId`；文件坐标只在文档 `airfoils` 保存。引用不存在时明确报 `AIRFOIL_MISSING`，不会静默换成默认翼型。
12. “设置”中可管理会话、文件检查点与多文件 diff、工具、技能、插件、MCP、持久终端和工作区。持久终端写入逐项审批；关闭进程会等待退出，避免残留。

Python 参数化入口使用 `Design.add_body()`、`Design.add_custom_body()`、`Design.add_airfoil()` 与 `Design.add_rotor()`。它们直接写同一设计文档并进入事务历史；旋翼只保存 `airfoil_id` 引用，不复制坐标。

### 生成式模型的设计树入口

“项目 → 打开项目”同时支持 `.fastlda` 项目包、完整 `fastlda.design/v1` JSON 和 `fastlda.design-tree/v1` 设计树 JSON。设计树的嵌套 `roots/children` 会还原为部件表，保留参数、几何模板、父子变换、关系、链接、资产与翼型，再由同一核心校验和视口管线生成完整几何。

生成结果必须包含稳定的 `documentId` 与合法部件 ID；重复 ID、循环、层级矛盾和超过 4096 个部件或 64 层嵌套会被明确拒绝。缺失的显示元数据使用确定性默认值，几何和引用不会被猜测修复。Python 可用 `design.export_data("tree.json", "tree-json")` 生成该格式。

随附示例：

- 项目级技能：`.agents/skills/fastlda-development/SKILL.md`
- 声明式插件：`assets/copilot/plugins/fastlda-development.json`
- QA 证据：`tests/docs/COPILOT-QA.md`

## 10. 本轮实测结论

- 全量测试：105 个文件、982 项全部通过；Python API 7 项通过。
- 根工程与桌面端 TypeScript 通过；内核纯度、进程边界、许可证和 Electron 构建通过。
- 真实窗口完成翼型与 DXF 的拖放、识别、命令预览与接受；GLB 和 STEP 有真实文件级验证。
- 使用既有真实模型配置完成 HTTP 200 连接、真实工具能力探测、分析子任务读取与留言、自定义机身建模预览与确认，以及求解配置审批和复核。
- 自定义机身支持真实草图加点、长度修改、鼠标拖拽和一次事务提交；旋翼支持真实 NACA 2412 文件导入与共享翼型引用。
- 已具备 SSE token 增量、上下文压缩、检查点、会话恢复、MCP stdio/HTTP 与持久终端；仍没有 OS 级 shell 沙箱、MCP OAuth 或正式安装包验收。
- 完整指标、失败修复和边界见 `tests/docs/COPILOT-QA.md`。
