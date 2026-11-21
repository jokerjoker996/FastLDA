# `@fastlda/core` — 内核契约实现说明

本包实现 01-核心契约 的**全部内核层**：设计文档、部件树、稳定编号、参数链接、布局关系、
命令注册表、事务、预览、撤销重做、版本守卫、配方重放、加载/迁移。

## 1. 边界（06 §4.1 R-A / R-B）

- **零运行时依赖**：不用 `immer` / `zod` / `nanoid`（仓库内没有 node_modules；补丁引擎、ULID、校验器均为自带实现）。
- **零 Electron / React / DOM / I/O**：不读 `fs`、不读 `Date.now()`、不读 `Math.random()`。
  时钟与编号通过 `CreateDocumentOptions` / `CommandBusOptions` / `ApplyOptions` 注入。
- 唯一的文档写入口是 `createCommandBus(...)` 与纯函数 `applyCommands(...)`。

## 2. 三条最常用的入口

```ts
import { createSequentialIdFactory, createRandomIdFactory } from '@fastlda/contracts';
import { createEmptyDocument, createCommandBus, loadDesignDocument } from '@fastlda/core';

// ① 新建文档（时间/编号显式注入）
const idFactory = createRandomIdFactory({ now: Date.now, random: () => Math.random() });
const document = createEmptyDocument({
  documentId: idFactory('doc'),
  name: '新设计',
  createdAtMs: Date.now()
});

// ② 总线（唯一写入口）
const bus = createCommandBus(document, { now: Date.now, idFactory, historyLimit: 100 });
bus.commit(
  [{ type: 'doc.init_from_template', payload: { templateId: 'quad_x_v1' }, source: 'user', baseRevision: 0 }],
  { source: 'user', label: '新建四旋翼' }
);

// ③ 拖动 = 一次事务（不要逐帧 commit）
const drag = bus.beginDrag('移动旋翼');
drag.update([{ type: 'component.set_frame', payload: { componentId: id, frame: { position: [100, 0, 0] } }, source: 'user', baseRevision: bus.revision() }]);
drag.commitOnce(); // 只 +1 revision、只 +1 历史项
```

AI 接入只需两件事：`bus.preview(commands, { source:'ai', baseRevision })` 生成 `PreviewSession`
（含 `shadowDocument` 与字段级 `diff`），再用 `bus.applyPreview(previewId, expectedRevision)` 提交或
`bus.rejectPreview(previewId)` 丢弃。收到 `E_REVISION_CONFLICT` 后**不得**自行改 `baseRevision` 重试，
必须重读上下文（详见 01 §5.6.1）。

## 3. 命令集合（闭合）

`COMMAND_TYPES` 共 23 个 `type`，对应报告 20 行（第 13/14/20 行各含 upsert/remove、register/replace）：

| 域 | 命令 |
|---|---|
| `doc` | `init_from_template` |
| `component` | `create` `delete` `reparent` `set_frame` `set_param` `set_params` `rename` `clone` `set_mount` |
| `relation` | `upsert` `update_rule` `remove` |
| `link` | `upsert` `remove` |
| `asset` | `register` `replace_component_asset` |
| `wing` | `set_mode` `add_section` `update_section` `remove_section` |
| `airfoil` | `register` `replace` |

`design.*` 属于 **AI 工具名**，出现在命令里一律 `E_UNKNOWN_COMMAND`（AC-32）。

## 4. 实现口径（与报告的差异，均为零依赖前提下的等价实现）

| 项 | 报告 | 本实现 | 影响 |
|---|---|---|---|
| 补丁生成 | immer `produceWithPatches` | 深拷贝 + 结构化 diff（键序固定） | 语义等价；补丁是"结构差异"而非"操作轨迹"，不可跨事务合并（R2 本来也禁止） |
| 校验 | zod + JSON Schema | 手写结构校验（`checkDesignDocumentShape` / 各命令 `parsePayload`） | 无第三方依赖；JSON Schema 出口留给 05/06 |
| `revision` 与补丁 | 未明确 | 正/逆补丁**包含** `replace /revision`（DT3 字面成立）；撤销/重做时 `CommandBus` **过滤掉该项**再把 `revision` 单调 +1 | 两条契约同时满足：`applyPatches(doc, patches) === document`，且版本守卫无法被"撤销"绕过（D9） |
| 关系派生 | 每次提交派生 | **帧派生只在 `relation.*` 命令时执行**；`instance` 参数共享每次提交都执行 | 否则用户永远拖不动有关系约束的部件；同时满足 AC-12 |
| 阵列 `count` | 改 count 增删部件 | 只按现有成员重新分布，差额给 `W_RELATION_KEPT_PARTIAL` | 增删部件请用 `component.clone`（保持单一职责） |
| 空事务 | 未明确 | 不递增 `revision`、不进历史（返回 `patches: []`） | 避免"点一下也占一个历史项" |

## 4.1 哈希与序列化的所有权（与交换校验 05 的约定，勿混用）

| 能力 | 归属 | 名称 | 用途 | 是否进项目文件 |
|---|---|---|---|---|
| 文件内容哈希 | `@fastlda/io` | `computeDocHash` | 项目包 `manifest` 的内容摘要、A21/P23 判定 | ✅（写在 `meta.json`/manifest，**不写在 `design.json`**，避免哈希自指） |
| 文件序列化 | `@fastlda/io` | `serializeDesign` | 产出 `design.json`：键排序 + 数字量化 + 两空格缩进 + 结尾换行 | ✅ |
| 内核指纹 | `@fastlda/core` | `docHash` / `kernelDocFingerprint` | 内核内存里的"同一文档两次是否相同"、golden 比对；**忽略** `meta.appVersion`/`createdAtMs` | ❌ |
| 内核紧凑稳定串 | `@fastlda/core` | `serializeDesignDocument` | DT4 "逐字节相同"断言 | ❌ |

规则：**两个哈希各自只与自己比较**，绝不互相比对（它们的输入串不同：紧凑 vs 缩进/量化）。
`packages/core` **不能** import `@fastlda/io`（依赖方向 R-D：横向依赖会成环），因此内核保留自己的指纹；
只要调用点按上表选对函数，05 的 A21/P23 与 06 的 golden 判定都不会歧义。

## 5 运行验证

```bash
pnpm typecheck                      # 全仓 tsc --noEmit
pnpm vitest run packages/core packages/contracts
node tests/kernel-node/run.mjs     # 纯 node 直跑（由工程交付提供）
```

用例分布：

- `tests/transaction.test.ts` — 模板/编号/DT1–DT5/原子性/事务不变量/命令命名空间
- `tests/bus.test.ts` — 拖动三段式、预览生命周期、版本守卫、历史裁剪与合并、选择恢复
- `tests/domain.test.ts` — 布局关系（mirror/coaxial）、参数链接、翼面两模式、翼型许可、缩放策略、安装意图、资产替换同事务
- `tests/persistence.test.ts` — 序列化稳定性（DT4）、加载管线、MAJOR 拒绝（AC-36）、未知字段保留与迁移幂等（AC-37）、悬空链接（AC-18）
- `tests/replay.test.ts` — 配方分组、空文档重放等价（AC-26）、版本不匹配显式失败、`stopOnError` 跳过可见
- `tests/purity.test.ts` — **源码级门禁**（覆盖 `contracts` + `core` 两个 kernel 级包）：`contracts` 不 import 任何 `@fastlda/*`（含自引用）、`core` 只 import `@fastlda/contracts`（**永不 import `@fastlda/io` 等兄弟包**，防包级环）、禁 electron/react/three、禁 `node:fs|path|os|crypto`、禁环境全局与 DOM 专有成员。**它只是第二道防线**，权威门禁是工程交付的 `scripts/check-kernel-purity.mjs`（同源名单，改名单两边一起改）
- `packages/contracts/tests/contracts.test.ts` — 编号格式、glTF 换算行列式、会话落盘边界、后台任务判定、错误载体、**公共出口守卫**（内部 helper 不得泄漏 + 8 个公开校验函数仍在）

> **执行状态（诚实声明）**：以上用例由核心契约领域编写完成。宿主已跑过一轮 `vitest`，
> 报出的 2 个失败（DT3 补丁往返、replay 严格模式 `skipped`）均已按**实现**修复，并顺带
> 加强了 2 处断言；`typecheck.log` 里本包与 `contracts` 的诊断也已逐条修复。
> 后续 `typecheck` / `vitest` / `verify` 由总控在宿主统一执行，结果以宿主为准。

## 6. 已知未实现（诚实声明）

- 世界坐标求解只用于 `component.reparent{keepWorldTransform}` 与关系派生，**不存在第二套几何管线**；
- `frame.scale` 的 `supportsUniformScale` 端口需 02 的生成器清单注入，缺省按"参数化部件一律禁止"处理；
- 翼面派生是**内核基线线性插值**，07 可通过 `ApplyOptions.deriveWingSections` 注入自己的派生；
- 自动保存 / 崩溃恢复 / 项目包落盘属交换校验（05）与工程交付（06）的范围，本包只提供 `serializeDesignDocument` 与 `loadDesignDocument` 两个纯函数。
