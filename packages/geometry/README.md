# @fastlda/geometry

FastLDA 的**纯函数参数化几何层**（02-部件几何）。零运行时依赖：不依赖 `three` / `electron` /
`react` / DOM / `node:*`，可在纯 node 下直跑，也可被渲染进程直接引用。

## 三条硬约束（不要违反）

1. **几何是参数的纯函数**：`f(component.type, geometry.templateId, geometry.generatorVersion, params)`
   （01 决策 D15）。参数只有一份真相 = `Component.params`，`geometry` 里不放参数值。
2. **本包不存位置**：位置真相是 `Component.frame`（01 决策 D6）。本包只产出**部件局部系**数据，
   锚点只做显示/吸附/语义，不参与位置求解。
3. **本包不做任何单位换算、不做 Z-up↔Y-up 轴交换**（AC-17 护栏）。内部恒为 `mm` + 右手 Z-up
   （`+X 前 / +Y 右 / +Z 上`），欧拉角 `R = Rz·Ry·Rx`。`(x/1000, z/1000, −y/1000)` 的唯一实现点在
   05 的 `packages/io/src/exchange/unitAxes.ts`。

## 三个门面（其他领域只需要这些）

```ts
import { generatePart, measurePart, validatePart } from '@fastlda/geometry'

// 03 视口：拿到局部系网格 + 锚点
const part = generatePart({ templateId: 'fastlda.rot.prop', params: { diameter: 800, display: 'blades' } })
part.mesh              // { positions: number[]; indices: number[]; groups: MeshGroup[] }
part.anchors           // { mount, shaft, disk } —— { position, direction, role }
part.tipPathRadius     // 400（仅 rot/prop；其余 null）
part.metrics           // { triCount, watertight, volumeMm3, volumeQuality, composite, bodyCount, ... }
part.issues            // 可定位的问题清单（code / severity / locator / detail）
part.notes             // "仅外形""体积为上界"这类诚实声明

// 05 检查：只取度量；给 frame 才给世界 AABB（不给就是 null，不猜）
const m = measurePart({ templateId: 'fastlda.duct', params: { innerDiameter: 320 } }, frame)
m.bboxAabbMm           // 局部系
m.bboxWorldAabbMm      // 含 frame 的世界系；未给 frame 时为 null
m.innerRadiusMm        // 仅 duct；其余 null → CHK-DUCT-01 必须降级而不是报错

// 01 / 04：只取问题
const issues = validatePart({ templateId: 'fastlda.body', params: { sections: [...] } })
```

## 模板（首版 10 个）

| templateId | 部件 type | 生成方式 | 闭合性 | 原点语义 |
|---|---|---|---|---|
| `fastlda.rot.prop` | `rot` / `prop` | 桨毂 + N 叶放样，或桨盘回转体 | composite | `hub_center` |
| `fastlda.rot.disk` | `rot` / `prop` | 带轮毂的薄圆盘回转体 | solid | `hub_center` |
| `fastlda.duct` | `duct` | 闭合轮廓回转（唇口 + 可选出口收缩） | solid | `duct_center` |
| `fastlda.arm` | `arm` | 两点定义 + 截面扫掠 | solid | `root_end` |
| `fastlda.body` | `body` | 3–8 截面放样 + 首尾封盖 | solid | `nose_ref` |
| `fastlda.motor` | `motor` | 回转体 | solid | `mount_face` |
| `fastlda.hub` | `gear` | 回转体 + 桨夹 | composite | `hub_base_center` |
| `fastlda.envelope` | `load` | 圆角块扫掠 | solid | `bbox_bottom_center` |
| `fastlda.frame_ring` | `misc` | 环体 + 立柱 | composite | `ring_plane_center` |
| `fastlda.canopy` | `misc` | 上半弧条带 | **sheet** | `base_center` |

翼面（`fastlda.wing.*` 等）由 07-固定翼与复合布局 通过 `registerTemplate(createPartTemplate(def))`
自行注册；本包 `src/index.ts` 已 `export *` 其三个子域。

## 其它可复用能力

- **对称 / 阵列 / 共轴 / 倾转**：`mirrorPose`（`R' = M·R·M`，行列式 +1，仍是纯旋转）、
  `circularArrayPoses` / `linearArrayPoses` / `coaxialPoses` / `tiltPose` / `expandRelation`。
- **缩放校验**（02 §5.7）：`validateScale('rot', [2,1,1])` → `NON_UNIFORM_SCALE_FORBIDDEN`；
  `arm`/`body`/`wing` 等 → `NON_UNIFORM_SCALE_USE_PARAMETERS` 并指出该改哪个参数。
- **用户模型替换**：`planCalibration`（7 步规划）、`buildAsset`（缺 `license` → `GeometryError`
  `LICENSE_FIELD_MISSING`；缺锚点 → `bound=false`）、`replaceComponentAsset`（保留
  `id`/`parentId`/`frame`/`params`，只改 `assetId` 与 `mount`）、`revertComponentToTemplate`。
- **摘要**：`stableStringify` + 纯 TS `sha256Hex`；`paramsHash` 是运行时派生缓存键，**不落盘**。

## 测试

```bash
pnpm --filter @fastlda/geometry typecheck
pnpm vitest run packages/geometry/test
```

用例在 `test/parts/`，断言全部是程序可判定的数值/布尔条件（体积对解析解、闭合流形、
锚点数值、错误码），不以渲染截图作为几何正确性证明。

## 首版明确不做

布尔运算、曲面修补、抽壳、真实桨叶翼型设计、涵道支撑筋/中心体、分叉机臂与网架自动布线、
自由曲面草图翼、从照片反推模型；也不给任何气动/结构/适航结论。
