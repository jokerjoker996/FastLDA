# `@fastlda/io` — 交换与校验（交换校验领域，05 报告）

> 一句话：**设计文档进出这款软件的唯一通道**，加上"能不能安全交出去"的判定。

## 1. 边界（不可越线）

| 规则 | 本包的做法 | 依据 |
|---|---|---|
| 内核零 Electron / 零 React / 零 DOM | 只 import `@fastlda/contracts` 与自身模块 | 06 §4.1 R-A |
| 内核零 I/O、零时钟、零随机 | 不 import `node:fs`/`node:path`；时间与路径由调用方注入 | 06 §4.1 R-B |
| **只有主进程写盘** | 本包只产出字节；写盘在 `apps/desktop/src/main/io/**` | 06 §4.1 R-F |
| 单位/轴向换算**只有一处** | 转发 `@fastlda/contracts` 的 `mmZUpToGltfYUp` / `gltfYUpToMmZUp`，禁止再写公式 | 05 §5.5 第 3 条 |
| 零第三方运行时依赖 | sha256 / CRC32 / ZIP 全部自研（各几十行，可单测）；不引 `fflate`/`zlib-wasm` | 06 §2.5 白名单 |

## 2. 目录

```
src/
├─ design/      设计文档：types（唯一 contracts 引用点）/ codec（序列化+docHash+解析）
│               / validate-document（结构与不变量）/ migrate（版本迁移链骨架）
├─ project/     项目包 fastlda.project/v1：ZIP + meta.json 清单 + 许可门禁 + 恶意包拦截
├─ exchange/    unitAxes（唯一换算点）/ glb / stl / obj / sniff / manifest / verify
├─ validate/    registry（51 条登记表）/ report（fastlda.validate-report/v1）/ rules（37 条规则）/ validate-design
├─ math/        欧拉角→矩阵、父子变换合成、AABB
├─ ipc/         10 条主进程通道的载荷契约（渲染进程与主进程共用类型）
├─ util/        sha256（纯 TS）/ bytes / canonical-json / zip
└─ index.ts     公共出口
test/           L1/L5 用例 + 具（夹具 quad.ts）
```

## 3. 三个"必须知道"的契约

### 3.1 项目包布局

包内只有六项（06 §5.5③）：`design.json`、`meta.json`、`ui.json`、`assets/**`、`preview.png`、
`LICENSE-THIRD-PARTY.txt`。**不额外写 `manifest.json`**——05 要求的文件清单与逐文件 `sha256`
放在 `meta.json.fileList` 里，`meta.json` 自身不入清单（否则哈希自指），其完整性由 ZIP 条目 CRC32 保证。

### 3.2 导出协议（主进程是唯一写盘者）

```
渲染进程（Worker）序列化 → 字节 → 主进程格式级回读校验 → 同目录临时文件 → fsync
   → 回读再校验 → rename → 旁车清单（export-manifest/v1，最后写）
```

失败路径只删临时文件，**目标文件与上次成功产物不动**（05 §5.7 A 第 8 条）。

**渲染侧序列化入口（`prepareExportPayload`）**——这是"导出 GLB"闭环能跑通的关键一步，
也是唯一不需要把几何搬进主进程的做法：

```ts
// 渲染进程（可放 Worker）：document → 网格 → 导出请求
import { buildScene } from '@fastlda/ui'                 // 02/UI 侧已有：document → parts(mesh)
import { isIoSuccess, prepareExportPayload } from '@fastlda/io'
import type { ExportBinaryResponse, IoResult } from '@fastlda/io'

const scene = {
  nodes: buildScene(document).parts.map((part) => ({
    name: part.id,                                       // 节点名 = 部件编号（AC-01 断言）
    meshes: part.meshes                                  // 局部 mm / Z-up 顶点
  }))
}
const { request, summary } = prepareExportPayload({
  scene,
  format: 'glb',                                         // 'glb' | 'stl' | 'obj'
  includeHidden,                                         // H 只是视图状态，默认 true
  hiddenIds,                                             // includeHidden=false 时排除
  snapshot: { revision, docHash },                       // docHash 由 core 提供（透传）
  appVersion
})

// ⚠ 两层 ok，别抄成一层（preload 的分组是 `window.fastlda.io.*`，不是顶层）
const env = await window.fastlda.io.exportBinary<IoResult<ExportBinaryResponse>>(request)
if (!env.ok) {
  // ① IPC 层：通道不存在 / 载荷超限（E_HANDLER_FAILED、E_PAYLOAD_TOO_LARGE）
} else if (!isIoSuccess(env.value)) {
  // ② 领域层：按稳定错误码分支（E_DISK_FULL / E_FILE_BUSY / E_VALIDATE_FAILED / E_SNAPSHOT_STALE …）
  const { code, message } = env.value.error
} else {
  // ③ 成功：env.value.value.files / manifestPath / contentHash
  const { files, manifestPath } = env.value.value
}
```

为什么是两层：**IPC 信封**只管"通道存不存在、载荷是否超限"，**领域结果**（`IoResult`）才带
`E_DISK_FULL` 这类业务码——两者都是 `{ ok, value | error }` 形状，所以极容易抄错。
`isIoSuccess` / `isIoFailure` 就是为此提供的类型守卫。

`request` 里已经带好 `bytes`/`parts`、`snapshot`、`expected`（bbox/节点名/三角面数），
主进程据此做**语义级回读校验**；`summary` 只作界面显示（辅助证据，不作判据）。

### 3.3 通道失败语义

业务失败（磁盘满、目标被占用、包损坏…）**不抛异常**，返回
`{ ok: false, error: { code, message, details? } }` 作为返回值；
抛出异常会被 `ipc-router` 收敛成 `E_HANDLER_FAILED`，界面就再也按不到稳定错误码。

## 4. 判定能力（首版实现，对应 05 §6.2）

- 单位：`CHK-UNIT-00/01/02/03`（疑似单位不符**只给建议系数、绝不自动换算**）
- 轴向：`CHK-AXIS-00/01/02/03`（转轴只认声明值，**禁止从网格法向反推**）
- 包围盒/原点：`CHK-BBOX-00/01/02`、`CHK-ORIGIN-00`（`CHK-ORIGIN-01` 无 BVH 时显式 `skipped`）
- 安装关系：`CHK-MNT-00/01`（0.1 mm 容差；父级缺失即装配不成立）
- 桨盘/涵道/地面：`CHK-DISC-01/02/03`、`CHK-DUCT-01`、`CHK-GND-01`
- 穿插/网格：`CHK-OVL-00`（宽相位 AABB，结论标注 `geometric-approximate`/`degraded`）、`CHK-MESH-00/01`
- 文件/版本/许可：`CHK-FILE-00..04`、`CHK-VER-00..03`、`CHK-LIC-01`

`evidenceLevel ∈ {geometric-verified, geometric-approximate, degraded, skipped}`：
**降级结论必须显式标注**，不得把"未计算"说成"通过"。

## 4.1 与 `@fastlda/geometry` 的消费约定（02 提供什么，我消费什么）

| 02 的输出 | 本领域怎么用 | 缺失/为 null 时 |
|---|---|---|
| `bboxAabbMm`（局部） | 世界 AABB 由文档 `frame` 推出（**不用同一份几何算法自证**） | 几何类规则 `skipped` |
| `bboxWorldAabbMm`（仅传 frame 时有） | 与"按 frame 推出的世界 AABB"做**包含**自检（抓欧拉角顺序/符号两处各自解释） | 不做该自检 |
| `tipPathRadiusMm`（仅 rot/prop） | `CHK-DISC-01/02/03` 的半径来源（**不用 diameter/2 另算**） | 退回 `params.diameter/2` 并降级为 `geometric-approximate` |
| `innerRadiusMm`（仅 duct，其余 null） | `CHK-DUCT-01` 的间隙比 | `null` → 直接 `skipped`，**不猜** |
| `watertight` / `nonManifoldEdgeCount` | `CHK-MESH-01`（降级为宽相位穿插判定） | 视为"未验证闭合"，降级而非默认通过 |
| `degenerateTriangleCount` / `triCount` | 全退化 → `CHK-BBOX-01` ✖ | 跳过该判定 |
| `volumeQuality` / `volumeMm3` | `exact`=可给正式结论、`sum-of-bodies`=上界、`unavailable`=只做相交、`hull`=仅可排除 | `null` 体积按"无体积"处理，不当 0 |
| `anchors{name:{position,direction,role}}` | `CHK-ORIGIN-00/01`、`CHK-AXIS-03`、`CHK-MNT-00` | 缺 `shaft` 且已绑定 → `CHK-AXIS-03` ✖ |

哈希口径（**两种哈希，语义不同，字段名不得混用**，与 `@fastlda/core` 的分工）：

| 字段 | 谁生成 | 算法 | 用途 |
|---|---|---|---|
| `contentHash` | **本领域（io）** | `sha256:<64 位小写 hex>`，覆盖 `design.json` 的**逐字节内容** | 文件内容级校验：项目包清单、导出回读、AC-18 不变量断言 |
| `docHash` | **`@fastlda/core`** | `fnv1a64Hex(normalizeForDiff(doc))`，16 位十六进制、非加密、对 `meta.appVersion`/`createdAtMs` 不敏感 | 一致性/失效判定、报告与设计版本绑定 |

本领域**不生成也不改写** `docHash`：`buildProjectPackage({ docHash })` 只透传；报告中核对指纹必须注入
`ValidationContext.docHashOf`（主进程注入 `core.docHash`），否则 `CHK-VER-01` 显式 `skipped`——
**绝不拿 sha256 去比 core 的指纹**（那会产出必然失败的假错误）。

> **与 core 的命名对照（避免后人再踩）**：core 侧同一实现有两个名字 `docHash` / `kernelDocFingerprint`
> （新代码用后者）。**依赖方向**：`packages/io` 只依赖 `@fastlda/contracts`，**不依赖 `@fastlda/core`**
> （core 若 import io 会成环）；用到 `core.docHash` 的唯一位置是宿主层 `apps/desktop/src/main/io/validate-handler.ts`。
>
> **A21/P23 的正确用法（两套指标各管一段，禁止互比）**：
> | 要证明的事 | 用哪个 |
> |---|---|
> | 导出/保存**没有改动文档** | 本领域的 `computeDocHash(doc)`（前后比对）+ `revision` + 撤销栈长度 |
> | 内核**没有偷偷改内存文档** | `kernelDocFingerprint(doc)`（或 `docHash(doc)`） |
> | `design.json` 写盘字节稳定（DT4） | 本领域 `serializeDesign(doc).text`（**不是** core 的紧凑串） |
>
> 两者输入串不同（io 2 空格缩进 + 数字量化；core 紧凑无空白），**绝不能拿 io 的值去比 core 的值**。

## 5. 验证

```bash
pnpm --filter @fastlda/io typecheck   # tsc --noEmit
pnpm --filter @fastlda/io test        # vitest run（L1/L5）
```

测试对应的验收用例：AC-01/02（GLB/STL 往返）、AC-03（保存重开）、AC-05/06（损坏文件）、
AC-08/09（恶意包/压缩炸弹）、AC-10/11（单位判定）、AC-19/20（桨盘/涵道）、AC-22/23（版本/资产）、
AC-25（单一转换点幂等）、AC-26（转轴来源）、AC-28（纯函数可复现）。

## 6. 待清理：目录里的并行实现（**判据先于动作**）

本包 `src/` 下曾出现一套**非本领域产出**的预写骨架（分号风格）：
`hash.ts`、`json.ts`、`math.ts`、`types.ts`、`document.ts`、`units.ts`。
它们**未被 `src/index.ts` 导出**，与 `design/`、`util/`、`math/transform.ts` 等本领域模块功能重叠。

> ⚠ **删除判据（不许靠"预写"二字）**：核心契约 2026 提出的判据已采纳——
> **"死代码" = 不被 `src/index.ts` 导出 _且_ 全仓无 import**；
> **"预写但在用" = 保留**。反例就在同仓：`packages/contracts/src/{ids,units,design,command,patch,session,validation}.ts`
> 同样是预写骨架，但它们在公共面与 import 图里，**一个都不能删**。
>
> **为什么这 6 个大概率是死代码（结构性证据，不是猜测）**：公共面自身的能力全部指向本领域模块——
> `sha256*` ← `./util/sha256`、确定性 JSON ← `./util/canonical-json`、数学 ← `./math/transform`、
> 设计文档类型 ← `./design/types`、单位换算 ← `./exchange/unitAxes`。那 6 个文件既**不在**公共面上，
> 也**不在**公共面的实现链上；所有已知消费方（主进程 `exchange-handlers.ts`、渲染进程 bridge）都走根入口。
> 仍需 `verify` 的深路径门禁给出机器判据，因为未读面（`packages/ai`、`packages/ui` 内部）无法用人工穷举。

删除前必须三条命令**同时为空**（工程交付 2026 补充：只查静态 import 会漏两类引用）：

```bash
# ① 静态 import（根入口与子路径都覆盖）
rg -n "from ['\"]@fastlda/io" apps packages --glob '!packages/io/**'
# ② 动态 import
rg -n "import\(['\"]@fastlda/io" apps packages --glob '!packages/io/**'
# ③ 相对路径跨包引用
rg -n "from ['\"]\.\./io|from ['\"]\.\./\.\./io" apps packages
```

删除后按序执行：`typecheck` → `vitest run packages/io` → 把 `test/public-surface.test.ts`
第 1 条从"不得被 `index.ts` 引用"**升级为存在性断言**（"这些路径不得存在"），
这样"并行实现复活"会在 CI 立刻变红，而不是变成下一轮的谜题。

