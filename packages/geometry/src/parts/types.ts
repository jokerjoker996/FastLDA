/**
 * FastLDA 部件几何 · 公共类型
 *
 * 设计坐标系（唯一真值系，见 02-部件几何 §4.3.2 R1 / 01-核心契约 D3）：
 *   - 长度 mm，角度 deg
 *   - +X 前 / +Y 右 / +Z 上，右手系，Z-up
 *   - 欧拉角合成顺序固定 R = Rz·Ry·Rx
 *
 * 本包是**纯函数层**：输入 params，输出网格数据（positions/indices）+ 锚点 + 度量。
 * 不 import three、不 import Electron/React/DOM，不做任何单位换算（换算只在 05 交换层）。
 *
 * 与 packages/contracts 的关系：本包不依赖 contracts，只保证结构兼容（duck typing）。
 * `Frame` / `MountIntent` / `ComponentLike` 的字段名与 01-核心契约 §5.3 完全一致。
 */

import type { AirfoilGeometry } from '../airfoil/types.js'

/** 三维向量（mm，局部坐标系）。 */
export type Vec3 = [number, number, number];

/** 二维截面点（截面局部坐标，单位随上下文：mm 或归一化弦长）。 */
export type Vec2 = [number, number];

/** 轴对齐包围盒：[minX, minY, minZ, maxX, maxY, maxZ]（mm）。 */
export type BBox6 = [number, number, number, number, number, number];

/**
 * 部件族（与 01-核心契约 §5.3 `IdPrefix` 同集，顺序一致）。
 * 注意：02 报告里的 canopy / hub / envelope / frame_ring 属"扩展类型待 01 登记"，
 * 本包把它们分别登记为 `misc`（canopy、hub、frame_ring）与 `load`（envelope），
 * 并用 templateId 区分，不擅自扩充 01 的类型闭集。
 */
export type PartType =
  | 'asm'
  | 'body'
  | 'arm'
  | 'wing'
  | 'rot'
  | 'prop'
  | 'duct'
  | 'motor'
  | 'power'
  | 'gear'
  | 'load'
  | 'tilt'
  | 'misc';

/**
 * 锚点：语义与吸附目标，不参与位置求解（01 决策 D6）。
 * `position` 在**部件局部系**（mm），`direction` 为单位向量。
 */
export interface Anchor {
  position: Vec3;
  direction: Vec3;
  role: string;
}

/** 锚点集合：键名即锚点名（如 'mount' / 'shaft' / 'tip'）。 */
export type AnchorSet = Record<string, Anchor>;

/** 网格分组：一个 body 对应一段索引区间（桨毂、叶片、涵道各自成 body）。 */
export interface MeshGroup {
  name: string;
  /** 索引数组内的起始下标（不是三角形下标）。 */
  start: number;
  count: number;
}

/**
 * 网格数据（部件局部系、mm）。
 * `positions` 每 3 个数字一个顶点，`indices` 每 3 个一个三角形。
 * 不包含法向：视口侧调用 computeSmoothNormals() 或 THREE.BufferGeometry.computeVertexNormals()。
 */
export interface MeshData {
  positions: number[];
  indices: number[];
  groups: MeshGroup[];
}

/** 体积质量等级（02 §5.4，05 的硬依赖）。 */
export type VolumeQuality = 'exact' | 'sum-of-bodies' | 'hull' | 'unavailable';

/** 几何度量（02 §5.4 `geometry.measure` 的核心字段）。 */
export interface GeometryMetrics {
  vertexCount: number;
  triCount: number;
  /** 每个 body 都无边界边、无非流形边时为 true。 */
  watertight: boolean;
  nonManifoldEdgeCount: number;
  degenerateTriangleCount: number;
  /** 闭合流形时按散度定理求得的有向体积绝对值（mm³）；否则 null。 */
  volumeMm3: number | null;
  volumeQuality: VolumeQuality;
  /** 首版不计算凸包，恒为 null；字段保留以固定 05 的读取位置。 */
  hullVolumeMm3: number | null;
  /** 是否由多个互不相连的 body 组成。 */
  composite: boolean;
  bodyCount: number;
}

export type IssueSeverity = 'info' | 'warning' | 'error';

/** 可定位、可程序化处理的几何问题。code 稳定，detail 给人看。 */
export interface GeometryIssue {
  code: string;
  severity: IssueSeverity;
  /** 定位串，如 'params.diameter' / 'sections[2]' / 'anchors.shaft'。 */
  locator?: string;
  detail: string;
}

/** 机身截面族（02 §5.6 / §6.2：圆、椭圆、圆角矩形、矩形、翼型类）。 */
export type BodySectionFamily = 'circle' | 'ellipse' | 'roundedRect' | 'rect' | 'airfoil' | 'custom';

/**
 * 机身截面。
 * `station` 为**沿机身长度的归一化站位 0..1**（0 = 机头基准，1 = 机尾），必须严格递增。
 * `width` 沿 Y（右）、`height` 沿 Z（上），mm。
 */
export interface PartSection {
  station: number;
  width: number;
  height: number;
  family: BodySectionFamily;
  cornerRadius?: number;
  /** family='custom' 时：截面局部 Y/Z 点列（mm），按面积统一为 CCW。 */
  customLoop?: Vec2[];
}

/** 参数值闭集（纯 JSON，可往返序列化）。 */
export type ParamValue = number | string | boolean | Vec3 | PartSection[] | string[];

/** 参数表。 */
export type ParamRecord = Record<string, ParamValue>;

export type ParamKind = 'length' | 'ratio' | 'angle' | 'int' | 'enum' | 'string' | 'vec3' | 'sections' | 'bool';

/** 变形方式（02 §5.1 `mode` 闭集，只有三种）。 */
export type DeformMode = 'regenerate' | 'uniform_scale' | 'enum';

/** 参数声明：决定可调范围、默认值、变形方式。 */
export interface ParamSpec {
  key: string;
  kind: ParamKind;
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  /** kind='enum' 时的取值闭集。 */
  values?: string[];
  mode: DeformMode;
  unit?: 'mm' | 'deg' | 'ratio' | 'count' | '-';
  /** 面向用户的说明（不得宣称气动/结构性能）。 */
  note?: string;
}

/** 生成选项：拖动中用 preview=true 的低分段，提交用默认高分段。 */
export interface GenerateOptions {
  preview?: boolean;
  /** 只读翼型库投影；部件 params 中仍只保存 airfoilId。 */
  airfoils?: Readonly<Record<string, AirfoilGeometry>>;
}

/**
 * 部件模板：几何 = f(templateId, generatorVersion, params)，确定性纯函数。
 * `generate()` 收到的 params 已由 registry 做过默认值合并、类型归一与区间夹紧。
 */
export interface PartTemplate {
  templateId: string;
  displayName: string;
  /** 该模板服务的部件族（rot/prop 共用同一模板）。 */
  types: PartType[];
  /** 局部原点语义（02 表 6-2），如 'hub_center' / 'root_end' / 'mount_face' / 'nose_ref'。 */
  originPolicy: string;
  generatorVersion: string;
  parameters: ParamSpec[];
  /** 必填锚点名；缺失即视为"未绑定"，不得静默通过。 */
  requiredAnchors: string[];
  /** 旋转类部件的转轴（不变量：spinAxis ≡ anchors.shaft.direction）。 */
  spinAxis?: Vec3 | null;
  /** 声明本模板的 body 是否闭合；registry 会用实测核对，不一致即为 error。 */
  declaredWatertight: boolean;
  generate(params: ParamRecord, options: GenerateOptions): GeneratedPart;
}

/** 一次生成的结果：网格 + 锚点 + 包围盒 + 派生量 + 度量 + 问题清单。 */
export interface GeneratedPart {
  templateId: string;
  generatorVersion: string;
  params: ParamRecord;
  mesh: MeshData;
  anchors: AnchorSet;
  /** 部件局部系 AABB（不含子部件）。 */
  bboxAabbMm: BBox6;
  /** 桨盘半径 = 0.5 × diameter（仅 rot/prop；其余为 null）。 */
  tipPathRadius: number | null;
  /** 涵道内壁在桨盘轴向跨度内的最小内壁半径（仅 duct；其余为 null）。 */
  innerRadiusMm: number | null;
  metrics: GeometryMetrics;
  /** 派生量（非参数真值），如 { tipClearance, tipClearanceRatio }。 */
  derived: Record<string, number | string | boolean | null>;
  /** 生成期的近似/降级说明（"仅外形""体积为上界"这类诚实声明），界面直接展示。 */
  notes?: string[];
  issues: GeometryIssue[];
  originPolicy: string;
  spinAxis: Vec3 | null;
}

/** 部件局部变换（与 01 `ComponentFrame` 同结构；scale 只允许等比且只用于导入资产）。 */
export interface Frame {
  position: Vec3;
  rotationDeg: Vec3;
  scale?: Vec3;
}

/** 安装意图（与 01 `ComponentMount` 同结构；不参与位置求解）。 */
export interface MountIntent {
  parentAnchor?: string;
  ownAnchor?: string;
  mode?: 'free' | 'anchored';
  toleranceMm?: number;
  unbound?: boolean;
}

/**
 * 本包消费的"部件视图"：只取几何/安装相关字段，与 01 `Component` 结构兼容。
 * 几何层**不写**这些字段，只读并返回新值（由 core 的命令系统落盘）。
 */
export interface ComponentLike {
  id: string;
  type: PartType;
  parentId: string | null;
  order?: number;
  frame: Frame;
  params: ParamRecord;
  mount?: MountIntent;
  assetId?: string;
  geometry?: { templateId: string; generatorVersion: string };
}
