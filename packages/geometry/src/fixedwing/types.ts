/**
 * 复合布局（固定翼 + 旋翼/螺旋桨 + 倾转）类型 —— 归属领域：07 固定翼布局
 * ---------------------------------------------------------------------------
 * 契约来源：
 * - `01-核心契约.md` §5.3 `Component` / `Frame` / `TiltRule` / `Relation`；
 * - 01 §5.6.4 第 1/3 条：翼面统一 `type:'wing' + role`；倾转用 **`type:'tilt'` 纯变换父级**
 *   + `relation(kind:'tilt')` 承载设计姿态（`rule.tiltAngleDeg` 进历史，
 *   显示态在 `UiSessionState.tiltState`，**不是命令**）。
 *
 * 本模块只产出**布局草稿**（本地 key 引用、不含正式 id），由核心契约/命令层
 * 映射成 `component.create` / `relation.upsert` 的 payload；`sid`/ULID 一律由内核签发。
 */

import type { Vec3, WingParams, WingRole, WingStyleOptions } from '../wing/types';

/** 布局草稿里允许出现的部件类型（取 01 `IdPrefix` 中与本领域相关的子集）。 */
export type CompositeComponentType = 'wing' | 'rot' | 'prop' | 'duct' | 'body' | 'arm' | 'tilt';

/** 部件局部变换（与 01 `frame` 同构，`R = Rz·Ry·Rx`）。 */
export interface FrameLocal {
  position: Vec3
  rotationDeg: Vec3
  /** 等比缩放；参数化部件默认 1（非等比缩放被 01 §5.6.5 拒绝）。 */
  scale?: Vec3
}

/** 布局草稿部件：`key` 只在本草稿内唯一，用于父子与关系成员引用。 */
export interface CompositeComponentDraft {
  key: string
  type: CompositeComponentType
  name: string
  /** 父部件 key；`null` = 顶层。 */
  parentKey: string | null
  frame: FrameLocal
  /** 非翼面部件的参数（直径/叶片数/显示模式等，键名归 02-部件几何）。 */
  params: Record<string, number | string | boolean | number[]>
  /** 翼面部件的参数（模板/截面两模式，归本领域）。 */
  wingParams?: WingParams
  /** 翼面样式（端盖/翻转/镜像），不落 `params`。 */
  wingStyle?: WingStyleOptions
  /** 翼面角色（仅 `type:'wing'`，01 I14）。 */
  role?: WingRole
  /** 安装意图：挂到哪个翼面的哪个展向站位（07 §5.4）。 */
  mount?: WingStationMount
}

/** "旋翼挂到机翼展向站位"的安装意图（对应 OpenVSP 的 `ATTACH_TRANS_EtaMN` 思路）。 */
export interface WingStationMount {
  /** 目标翼面 key。 */
  wingKey: string
  /** 展向站位 mm（沿 `+Y`）。 */
  stationMm: number
  /** 弦向位置：0 = 前缘、1 = 后缘。 */
  chordFraction: number
  /** 相对该截面弦平面的法向偏移 mm（正 = 上表面方向）。 */
  normalOffsetMm?: number
}

/** 倾转规则草稿（与 01 `TiltRule` 同构）。 */
export interface TiltRuleDraft {
  /** 转轴方向（内部系单位向量）。默认 `[0,1,0]`：绕 +Y 正转把推力轴由 +Z 转向 +X。 */
  tiltAxis: Vec3
  /** 转轴位置（父级局部系，mm）。倾转机翼绕翼根、倾转旋翼绕桨毂。 */
  pivotLocal: Vec3
  /** 当前设计姿态角（进历史）。hover = 0°、cruise = +90°（07 §5.1.4 符号约定）。 */
  tiltAngleDeg: number
  neutralDeg: number
  minDeg: number
  maxDeg: number
  /** 命名姿态（hover / transition / cruise）。 */
  states?: { name: string; deg: number }[]
}

/** 关系草稿（镜像/阵列/倾转；共轴归 02 与 AI 规则）。 */
export interface LayoutRelationDraft {
  key: string
  kind: 'mirror' | 'array' | 'tilt'
  memberKeys: string[]
  rule: Record<string, unknown>
  linkPolicy?: 'instance' | 'independent'
}

/** 复合布局草稿。 */
export interface CompositeLayoutDraft {
  name: string
  units: { length: 'mm'; angle: 'deg' }
  axes: { forward: '+X'; right: '+Y'; up: '+Z'; eulerOrder: 'Rz*Ry*Rx' }
  components: CompositeComponentDraft[]
  relations: LayoutRelationDraft[]
  /** 生成说明（例如"倾转状态只在导出时烘焙"）。 */
  notes: string[]
  disclaimer: string
}

/** 几何量免责声明。 */
export const COMPOSITE_LAYOUT_DISCLAIMER =
  '几何量：仅用于概念布局与几何沟通，不用于气动、强度、适航或制造校核。';

/** 默认倾转规则（与 07 §5.1.4 一致：hover 0°、cruise 90°，绕 +Y）。 */
export const DEFAULT_TILT_RULE: TiltRuleDraft = {
  tiltAxis: [0, 1, 0],
  pivotLocal: [0, 0, 0],
  tiltAngleDeg: 0,
  neutralDeg: 0,
  minDeg: 0,
  maxDeg: 90,
  states: [
    { name: 'hover', deg: 0 },
    { name: 'transition', deg: 45 },
    { name: 'cruise', deg: 90 },
  ],
};
