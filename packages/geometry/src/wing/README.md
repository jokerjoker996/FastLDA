# fixedwing / wing / airfoil —— 翼面与复合布局几何（07 领域）

本目录实现《07-固定翼与复合布局》的可执行部分：**翼型 → 多截面翼面 → 布局关系（装配/镜像/倾转）**。
纯 TypeScript、零运行时依赖、不 import `three` / Electron / React / DOM / Node 内置模块
（06 §4.1 内核纯 TS 门禁），可直接在 `node` 与渲染进程运行。

## 模块入口（供 `packages/geometry/src/index.ts` 转出）

```ts
export * from './airfoil'   // 翼型：NACA4 / Selig / Lednicer / VSP 解析、校验、序列化、几何量
export * from './wing'      // 翼面：模板↔截面、放样网格、几何量、校验、平面形状预设、OpenVSP 脚本
export * from './fixedwing' // 复合布局：站位安装、倾转求解、尾翼配置（常规/T 尾/双垂尾/V 尾/无尾）、M01–M15 式预设、布局校验
```

> 注意：三个 barrel 之间**没有重名导出**（`normalizeZero` 只从 `airfoil` 导出）。

## 与 01-核心契约的对应关系

| 本模块 | 01 契约 | 说明 |
|---|---|---|
| `WingTemplateParams` / `WingSectionsParams` | §5.3 `WingTemplateParams` / `WingSectionsParams` | `wingMode` 两模式互斥（D16）；`sweepLocation` 为 optional 扩展，缺省 0.25 |
| `WingSection` | §5.3 `WingSection` | `sid` 稳定编号、`stationSpan` 严格递增（I10）、截面数 2–12（I11） |
| `resolveWingSections` / `materializeSections` | D16 `wing.set_mode` 的物化 | **确定性纯函数**：同输入逐字节同输出（redo 可复现） |
| `AirfoilAssetData` | §5.3 `Airfoil`（D17） | `license` / `source` / `contentHash` 强制；无许可拒绝入库（I12） |
| `TiltRuleDraft` | §5.3 `TiltRule` + 01 §5.6.4 第 3 条 | 倾转只用 `type:'tilt'` 纯变换父级 + `relation(kind:'tilt')` |
| `wing/validate.ts` | 不变量 I10–I13 + 07 §5.3 | 返回 `WingIssue[]`（`code` 用 01 错误码），供 `design.validate` 复用 |
| `fixedwing/validate.ts` | 01 §5.3 关系结构 + 07 §6.5 | 父子/成员/限位/站位安装检查 |

## 角度符号（唯一实现点：`wing/angles.ts`）

| 量 | 约定 | 实现 |
|---|---|---|
| 上反 `dihedralDeg` | 梢部向上为正 | 右翼绕 **+X** 转 `+φ`：`(0,b,0)→(0,b cosφ,b sinφ)` |
| 扭转 `twistDeg` / 安装角 `incidenceDeg` | 前缘上抬为正 | 绕 **+Y** 转 **−角度** |
| 欧拉角 | `R = Rz·Ry·Rx` | `eulerDegToMat3` |
| 倾转 | hover 0°、cruise +90°，绕 +Y | 推力轴 `+Z → +X` |

**02-部件几何 请复用 `wing/angles.ts` 的 `dihedralDegToRotXRad` / `pitchUpDegToRotYRad`**，
不要各写一份（01 §5.6.4 明确警告这是"各自算对、拼起来反向"的高发点）。

## 唯一的翼面放样实现

`wing/geometry.ts::buildWingSurface` 是**本仓库唯一的翼面 loft**，输出
`{ positions, normals, indices, ringSize, sectionCount, triangleCount, sections, bbox, warnings }`
（普通数组，渲染层自行包 `BufferGeometry`）。02 的 `wing.basic` 生成器请调用它，
不要另写第二份放样（否则导出几何与视口几何会分叉）。

## 验证状态（**未执行**）

本会话的 `pwsh` 工具因环境问题持续失败（`EPERM: mkdir ...\Temp\FastLDA\dsh-acl-locks`），
**因此 `vitest` / `tsc` 均未能实际运行**。用例已按报告判据写全（`test/airfoil`、`test/wing`、
`test/fixedwing`），但"测试通过"必须在能执行命令的环境里重新取证，不得引用本文件宣称通过。

已知需要执行的两条命令：

```bash
pnpm vitest run packages/geometry          # 或 npx vitest run packages/geometry
pnpm --filter @fastlda/geometry typecheck  # tsc -p packages/geometry/tsconfig.json --noEmit
```

另需 02 在 `packages/geometry/tsconfig.json` 的 `include` 里补 `"test/**/*.ts"`（当前只有 `tests/**`，
而本领域用例按任务分工放在 `test/`）。
