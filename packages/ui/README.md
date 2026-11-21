# `@fastlda/ui` — 五区界面与三维直接编辑

本包实现调研报告 `03-界面交互.md` 的首版范围（P0-1…P0-10），并把「界面不得直接改写设计文档」
变成结构约束：界面只产出**命令**，文档写入只经 `CommandBusPort`。

- 依赖：**只有 `react`（peer）**。没有 three / R3F / zustand / UI 框架。
- 禁止：`electron`、`node:fs`、`node:path`（渲染进程不写盘，06 R-E/R-F）。
- 出口：`EditorApp` + `EditorPorts`（见 `src/ports.ts`）。

## 1. 目录与职责

| 路径 | 职责 | 对应报告 |
|---|---|---|
| `src/ports.ts` | 界面端口与视图模型（**结构类型**，不 import 其它 `@fastlda` 包） | 03 §5.1/§5.2 |
| `src/session/store.ts` | 唯一 UI store：选择/隐藏/相机/面板/拖动候选文档/底栏消息 | 03 §5.1、§5.7 |
| `src/shortcuts.ts` | 快捷键「意图 → 动作」（纯函数，可单测） | 03 §5.4、P0-6 |
| `src/keys/keymap.ts` | 键位表**单一事实来源**；帮助页从此生成 | 03 A-20 |
| `src/commands/builders.ts` | 界面意图 → 命令载荷的**唯一拼装点**；命令白名单 | 03 §5.4 自查、§5.6.2 |
| `src/commands/messages.ts` | 错误码/警告码/检查结果 → 底栏一行 + 字段定位 + 帮助锚点 | 01 §5.6.5、03 §5.12 |
| `src/tree/deriveTree.ts` | 文档 → 部件树（只派生、不缓存） | 03 §5.5 |
| `src/params/deriveParams.ts` | 文档 → 参数面板视图模型（来源三态、单位、范围） | 03 §5.6 |
| `src/math/vec.ts` | 向量/矩阵/仿射/射线；**欧拉 R = Rz·Ry·Rx 只在这里定义一次** | 01 决策 D3 |
| `src/scene/camera.ts` | 轨道相机、投影/反投影、`F` 适应视图 | 03 P0-7 |
| `src/scene/sceneModel.ts` | 文档 → 可渲染几何（参数即几何，单一真相） | 01 决策 D15 |
| `src/scene/pick.ts` | 射线 × OBB 拾取（与绘制共用同一份投影） | 03 §5.10 |
| `src/interaction/transform.ts` | Gizmo 命中、拖动增量、**绝对位姿**命令构造、缩放落点规则 | 01 §5.6.5(a) |
| `src/render/canvas.ts` | Canvas 2D 画家算法绘制（视口/网格/描边/Gizmo/视向立方） | 03 §4.1 |
| `src/components/**` | 五区布局与各面板（工具栏/部件树/TAG/参数/AI/状态栏/检查/帮助/视口） | 03 §4.1 |
| `src/help/helpContent.ts` | 帮助内容与锚点（界面域） | 03 §5.12、S-8 |

## 2. 与其它领域的接口（谁提供什么）

```ts
EditorPorts = {
  bus: CommandBusPort            // 必需：核心契约的 CommandBus（commit / beginDrag / undo / redo / preview…）
  document: DocumentPort         // 必需：只读文档 + 变化订阅
  templates?: TemplatePort       // 工程交付/核心契约：模板清单与 doc.init_from_template
  paramCatalog?: ParamCatalogPort// 部件几何/固定翼：每种部件类型的参数表（label/unit/min/max/mode/group）
  checks?: CheckPort             // 交换校验：run(document) + registry()（帮助锚点的唯一事实来源）
  ai?: AiPort                    // AI 接入：isConfigured + requestDesign（只产出预览）
  desktop?: DesktopPort          // 工程交付：save/open/exportGlb（经 preload IPC）
}
```

**拖动预览的口径**（最关键的一条）：`DragHandlePort.update(commands)` 必须返回 `candidate`，
即内核在 shadow document 上执行同一批命令后的**候选文档**（01 决策 D13）。
界面渲染候选文档，视口与参数面板因此同源；释放 `commitOnce()` 才 +1 revision。

> 内核（`@fastlda/core`）的 `DragHandle` 是 `update()` + `shadowDocument()` 两个方法，
> 适配在 `apps/desktop/src/renderer/src/bridge/core.ts` 一处完成。

## 3. 关键不变量（改动前先读）

1. **一次拖动 = 一个历史项**：`store.startDrag → updateDrag… → commitDrag/cancelDrag`，绝不逐帧 `commit`。
2. **不自造位姿**：视口只渲染 `store.activeDoc()`；`Transform`/`Object3D` 不持有第二份位置真相。
3. **提交绝对位姿**：拖动命令写 `frame` 全量（位置+朝向），不写增量，避免累积漂移。
4. **缩放不写 `object.scale`**：参数化部件 → `component.set_param`（旋翼 `diameter`、机翼 `span`…）；
   只有无参数化模型的导入资产才允许 `frame.scale`，且三分量相等。
5. **选择/相机/隐藏不进文档、不进历史**：选择不落盘；隐藏/相机/面板可存 `ui.json`。
6. **底栏只一行**（≤40 汉字）且**带证据分级**：有 `degraded`/`skipped` 必须出现「降级/未检查」字样。
7. **焦点在输入框时快捷键全失效**（除 Esc）。
8. **帮助与实现同源**：快捷键表由 `KEYMAP` 生成；参数说明与错误文案只出现在帮助里。

## 4. 与报告的技术差异（必须显式记录）

| 项 | 报告建议 | 首版实现 | 原因与迁移路径 |
|---|---|---|---|
| 三维渲染 | `three@0.187` + R3F 9 | **Canvas 2D + 手写投影/画家算法** | 概念几何只需长方体/桨盘/翼面多边形；纯函数投影可在 node 里单测（WebGL 不能），且避免 `TransformControls` 的生命周期适配风险。迁移只需替换 `render/canvas.ts` 与 `components/Viewport.tsx` 的绘制层——`scene/camera.ts`、`scene/pick.ts`、`interaction/transform.ts` 与渲染器无关。 |
| 部件树 | `react-arborist` | **自研虚拟化列表**（`visibleRows` + 展开态在会话里） | 少一个运行时依赖（`react-dnd@16` 与 React 19 兼容性未验证，报告已标 `待验证`）；契约（`TreeItem`/`TreeRow`）不变，将来换库无痛。 |
| 面板分隔 | `react-resizable-panels` | 自研 `Splitter`（仅左/右两处） | 只允许三处可拖分隔，自研 30 行即够；不引入布局库。 |
| 状态容器 | `zustand` | 自研不可变快照 store + `useSyncExternalStore` | 避免「UI 历史」与「命令历史」两套容器；UI 状态量小。 |
| 参数面板 | 自研 | 自研 | 与报告一致（需要参数来源三态与预览态）。 |
| GLB 导出 | 渲染进程序列化 → 主进程写盘 | **已按此实现**：`apps/desktop/src/renderer/src/bridge/exchange.ts` 用 `buildScene` 取同一份几何（扇形三角化成 `ExchangeMesh`）→ `@fastlda/io` 的 **`prepareExportPayload`** 产出可直接投递的 `ExportBinaryRequest`（含 `bytes` + `snapshot` + `expected`）→ preload `io.exportBinary`（主进程语义级回读校验 + tmp→rename + 旁车清单） | 与 06 §5.4 R-F 一致：主进程**不**出现几何管线，渲染进程**不**碰磁盘。序列化异常→`E_SERIALIZE_FAILED`、无部件→`E_NOTHING_TO_EXPORT`、主进程回读不通过→`E_VERIFY_FAILED`，三种情况都**不报成功**。 |
| GLB 层级 | 保留部件父子节点树 | 首版**拍平**：每个部件一个节点（节点名 = 部件编号），顶点写**世界坐标**，节点不带 `positionMm`/`rotationDeg` | 交换校验两种来源都支持（世界坐标，或局部顶点+节点变换）。这里选世界坐标是刻意的：`expected.bboxMm` 由"局部顶点 × 节点变换"推出，多/少一次变换就会命中 `E_IO_READBACK_FAILED`（AC-25 抓双重变换），而宿主外跑不了一次端到端导出时，零变换风险的那条更稳。改层级只需本文件换成局部顶点 + 填 frame，主进程校验无需改动。 |
| 几何检查 | `05` 的检查器（37 规则 + 51 条登记表） | **已接入（全走纯函数，不混用 IPC 通道）**：`apps/desktop/src/renderer/src/bridge/checks.ts` 调 `validateDesign` 并注入 `context.metrics`（**部件局部系** 6 元组 AABB、`triCount`/`vertexCount`、旋转类 `tipPathRadiusMm`），`helpAnchor` 取自 `checker.registry` | 界面不重排字段语义、不硬编码 anchor；`measured` 无数值时给 `null` → 显示「未计算」。**刻意不传** `watertight`/`volumeMm3`/`spinAxis`/`anchors`（界面不计算），对应规则显式降级；`CHK-VER-01` 因未注入 `docHashOf` 而 `skipped`（设计如此）。未注入该端口时界面显示「检查器未接入」，不出现"通过"字样。 |

## 5. 验收对照（03 §8）

| 用例 | 实现位置 | 单测 |
|---|---|---|
| A-04/A-26 多选拖动一次撤销 | `store.startDrag/commitDrag`、`interaction/transform` | `test/store.test.ts`、`test/gizmo.test.ts` |
| A-05 `Esc` 复位且历史不变 | `shortcuts.ts` `escape` | `test/store.test.ts` |
| A-07 非法值拒绝 | `params/deriveParams.checkNumberInput` + 命令失败回写 | `test/model.test.ts`、`test/store.test.ts` |
| A-10 `H` 不改几何/导出含隐藏 | `store.toggleHidden`、`exportGlb(includeHidden:true)` | `test/store.test.ts` |
| A-13 输入框内快捷键失效 | `keys/keymap.resolveShortcut` | `test/model.test.ts` |
| A-14/A-15/A-16 AI 预览 | `store.applyAiPreview/rejectAiPreview` | `test/store.test.ts` |
| A-18 检查项定位 | `store.focusIssue` + `ChecksPanel` | `test/model.test.ts`（文案/锚点） |
| A-20 帮助与键位同源 | `keys/keymap.keymapTable` + `HelpDrawer` | `test/model.test.ts` |
| A-24/A-31 证据分级与「未计算」 | `commands/messages` | `test/model.test.ts` |
| A-25 锚点不失效 | `help/helpContent.findHelpSection` | `test/model.test.ts` |
| A-30 选择不落盘 | `store.exportUiSession` | `test/store.test.ts` |

## 6. 已知未做（明确不在首版）

框选/套索、模态数字输入、安装点吸附、隔离半透明、截面草图模式、AI 圈选标记与
`CaptureService`（报告 §5.10 的层已在 `scene/pick.ts` 备好 `pickInRect`）、
多语言、高对比主题。这些都不需要改动本文的端口契约。
