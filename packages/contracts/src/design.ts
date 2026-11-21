/**
 * 设计文档 schema（`fastlda.design/v1`）—— 唯一可变真相。
 *
 * 关键决策（01 §5.2）：
 * - D1 纯 JSON：无 `Date` / `Map` / 类实例 / 函数；时间一律 epoch 毫秒整数。
 * - D2 单位固定 mm + deg；`units` 是契约声明，不是可切换选项。
 * - D3 轴系 `+X` 前 / `+Y` 右 / `+Z` 上；`R = Rz·Ry·Rx`。
 * - D5 扁平 `components` 表（id-keyed）+ `parentId` + `order` 派生树。
 * - D6 `frame` 是**唯一位置真相**；`mount` 只记录意图，不参与求解。
 * - D15 `geometry` 只放生成器身份 `{templateId, generatorVersion}`，参数只有一份真相 = `params`。
 * - D16 翼面两种参数表示互斥（`wingMode`）。
 * - D17 翼型独立成表，与 3D 部件资产分开。
 */
import type {
  AirfoilId,
  AssetId,
  CommandId,
  ComponentId,
  ComponentType,
  DocumentId,
  IdPrefix,
  LinkId,
  RelationId,
  SectionId,
  TransactionId,
  WingRole,
} from './ids.js';
import type { Vec3 } from './units.js';

export const DESIGN_SCHEMA = 'fastlda.design/v1' as const;
export const DESIGN_SCHEMA_VERSION = 1 as const;
export const SESSION_SCHEMA = 'fastlda.session/v1' as const;
export const COMMAND_SCHEMA = 'fastlda.command/v1' as const;
export const RECIPE_SCHEMA = 'fastlda.recipe/v1' as const;
export const PROJECT_META_FORMAT_VERSION = 1 as const;

/** 参数记录：键按 `<域>.<项>` 命名（01 §5.4），值必须是 JSON 可序列化数据。 */
export type ComponentParams = Record<string, unknown>;

export type ParamScalar = number | string | boolean;

/** 参数值类型（供几何层做收窄用；文档里 `params` 的值是 unknown，读时需显式收窄）。 */
export type ParamValue = ParamScalar | ParamScalar[] | Record<string, unknown> | unknown[];

export function isParamScalar(value: unknown): value is ParamScalar {
  return (
    typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean'
  );
}

export function getParamNumber(
  params: ComponentParams | undefined,
  key: string,
  fallback = 0,
): number {
  const value = params?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function getParamString(
  params: ComponentParams | undefined,
  key: string,
  fallback = '',
): string {
  const value = params?.[key];
  return typeof value === 'string' ? value : fallback;
}

export function getParamBoolean(
  params: ComponentParams | undefined,
  key: string,
  fallback = false,
): boolean {
  const value = params?.[key];
  return typeof value === 'boolean' ? value : fallback;
}

export function getParamVec3(params: ComponentParams | undefined, key: string): Vec3 | undefined {
  const value = params?.[key];
  if (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    return [value[0] as number, value[1] as number, value[2] as number];
  }
  return undefined;
}

/** 部件坐标系：相对父级。父级移动时子级自动跟随（不需要重算）。 */
export interface ComponentFrame {
  /** 相对父级原点的位置（mm）。 */
  position: Vec3;
  /** 相对父级的欧拉角（deg），`R = Rz·Ry·Rx`。 */
  rotationDeg: Vec3;
  /**
   * **只允许等比**（I15），且**只允许用于无参数化模型的导入资产**（I16）。
   * 参数化部件（旋翼/涵道/机臂/机身/机翼）的尺寸变化必须走 `params`。
   */
  scale?: Vec3;
}

export function createFrame(position: Vec3 = [0, 0, 0], rotationDeg: Vec3 = [0, 0, 0]): ComponentFrame {
  return { position: [...position] as Vec3, rotationDeg: [...rotationDeg] as Vec3 };
}

/**
 * 安装意图（D6）：`mode:'anchored'` 只表示"提交后校验 frame 与父级锚点是否重合，超差给 warning"，
 * **绝不**表示几何跟着锚点自动变形。
 */
export interface ComponentMount {
  parentAnchor?: string;
  ownAnchor?: string;
  mode?: 'free' | 'anchored';
  toleranceMm?: number;
  /** 尚未绑定的自由部件标记；界面需显式提示。 */
  unbound?: boolean;
}

/** 布尔运算或导入产生的持久三角网格，坐标位于部件局部系，单位 mm。 */
export interface ComponentMesh {
  positions: number[];
  indices: number[];
  normals?: number[];
}

/** 几何生成器身份（不含参数值，D15）：几何 = f(type, templateId, generatorVersion, params)。 */
export interface ComponentGeometry {
  templateId: string;
  generatorVersion: string;
}

/** 参数来源：manual（用户）/ link（链接）/ rule（布局规则派生）/ default。 */
export type ParamSource =
  | { kind: 'default' }
  | { kind: 'manual' }
  | { kind: 'link'; linkId: LinkId }
  | { kind: 'rule'; relationId: RelationId };

export interface Component {
  id: ComponentId;
  /** 部件族，同时决定编号前缀（`rot_...` 的 type 必须是 `'rot'`）。 */
  type: ComponentType;
  /** 功能角色：目前仅 `type:'wing'` 使用（I14）。 */
  role?: WingRole;
  /** 用户可见名，可重名、可改。 */
  name: string;
  /** `null` = 顶层（整机根不在 components 里，见 `rootOrder`）。 */
  parentId: ComponentId | null;
  /** 同父内展示顺序（升序）。 */
  order: number;
  frame: ComponentFrame;
  params: ComponentParams;
  paramSources: Record<string, ParamSource>;
  /** 当前使用的资产；标准 / 用户 / AI 三类统一走这一个字段。 */
  assetId?: AssetId;
  geometry?: ComponentGeometry;
  /** 布尔或导入生成的持久局部网格（mm）。 */
  mesh?: ComponentMesh;
  /** 选中单部件镜像时的局部几何反射平面。 */
  mirrorPlane?: 'xy' | 'xz' | 'yz';
  mount?: ComponentMount;
  /** 功能语义标签，供 AI 语义解析，不参与几何求解。 */
  tags?: string[];
  notes?: string;
}

// ───────────── 链接与布局关系 ─────────────

export interface LinkEndpointFromGlobal {
  scope: 'global';
  key: string;
}

export interface LinkEndpointFromComponent {
  scope: 'component';
  componentId: ComponentId;
  param: string;
}

export interface LinkEndpointTo {
  componentId: ComponentId;
  param: string;
}

export interface Link {
  id: LinkId;
  /** 源：全局变量或另一部件的参数。 */
  from: LinkEndpointFromGlobal | LinkEndpointFromComponent;
  /** 目标：只能是部件参数。 */
  to: LinkEndpointTo;
  /** 可选表达式（自研安全解析，禁用 eval）；为空表示直接赋值。 */
  expr?: string;
  enabled: boolean;
  /** 由哪条命令创建，便于审计（可选）。 */
  createdBy?: string;
}

export type RelationKind = 'mirror' | 'array' | 'coaxial' | 'tilt';

export const RELATION_KINDS: readonly RelationKind[] = ['mirror', 'array', 'coaxial', 'tilt'];

export interface MirrorRule {
  plane: 'yz' | 'xz' | 'xy';
  /** 世界坐标或父级局部坐标；旧文件省略时按父级局部坐标。 */
  space?: 'world' | 'parent';
  /** 世界镜像原点，缺省为全局 [0,0,0]。 */
  origin?: Vec3;
  toleranceMm?: number;
}

/**
 * 阵列：两种展开方式共用一条 rule（都以"规则"保存，不把展开结果当真相）。
 * - `circular`：绕 `axis` 在 `center` 处均布 `count` 个（多旋翼机臂 / 周向布置）
 * - `linear`：沿 `direction` 以 `spacingMm` 递增（展向分段 / 多段翼面）
 */
export type ArrayRule =
  | {
      layoutMode: 'circular';
      count: number;
      radiusMm: number;
      startAngleDeg: number;
      center: Vec3;
      axis: 'x' | 'y' | 'z';
      rotateMembers: boolean;
    }
  | {
      layoutMode: 'linear';
      count: number;
      direction: Vec3;
      spacingMm: number;
      rotateMembers: false;
    };

export interface CoaxialRule {
  spacingMm: number;
  diametersMm?: [number, number];
  spinDirs?: ['cw', 'ccw'];
  stackAxis: 'z';
}

/**
 * 倾转：`tiltAngleDeg` 是**当前设计姿态**（属设计数据，进历史）；
 * "界面当前显示到哪个 state" 是会话状态（`UiSessionState.tiltState`，不入历史）。
 */
export interface TiltRule {
  /** 内部系下的转轴方向（单位向量）。 */
  tiltAxis: Vec3;
  /** 转轴在父级局部坐标系中的位置（mm）。 */
  pivotLocal: Vec3;
  tiltAngleDeg: number;
  neutralDeg: number;
  minDeg: number;
  maxDeg: number;
  /** 命名姿态列表（hover / transition / cruise），供 UI 下拉与 AI 引用。 */
  states?: { name: string; deg: number }[];
}

export type RelationRule = MirrorRule | ArrayRule | CoaxialRule | TiltRule;

export interface Relation {
  id: RelationId;
  kind: RelationKind;
  /** 成员顺序对 mirror / coaxial 有语义。 */
  memberIds: ComponentId[];
  rule: RelationRule;
  /** 成员之间的参数共享策略：`instance` 共享可共享参数；`independent` 不共享。 */
  linkPolicy: 'instance' | 'independent';
  /** 允许用户额外保留的独立参数白名单。 */
  detachedParams?: Record<ComponentId, string[]>;
  /** mirror 用；首版仅左右对称。 */
  plane?: 'yz' | 'xz' | 'xy';
}

// ───────────── 翼面参数（`type:'wing'` 的 params 结构） ─────────────

export type WingMode = 'template' | 'sections';

/**
 * 模板级：只有模板标量，`sections` 由几何层派生、**不写入文档**（D16）。
 */
export type WingTemplateParams = {
  wingMode: 'template';
  /** 展长 mm */
  span: number;
  /** 根弦 mm */
  rootChord: number;
  /** 梢弦 mm */
  tipChord: number;
  /** 梯形比；与 tipChord 二选一，tipChord 优先 */
  taper?: number;
  /** 后掠（1/4 弦线，向后为正） */
  sweepDeg: number;
  /** 上反（梢部向上为正） */
  dihedralDeg: number;
  /** 线性扭转：根 0 → 梢 twistDeg（正 = 前缘上抬） */
  twistDeg: number;
  /** 安装角（正 = 前缘上抬）；属 params，不写入 frame */
  incidenceDeg: number;
  airfoilId: AirfoilId;
  symmetric?: boolean;
};

export type WingSection = {
  /** 部件内稳定编号；复制/撤销后不变。 */
  sid: SectionId;
  /** 展向站位 mm，**必须严格单调递增**（I10）。 */
  stationSpan: number;
  /** 该站弦长 mm。 */
  chord: number;
  /** 前缘相对翼根基准点的偏移 mm（Y 分量即 sweep 的直接表达）。 */
  leOffset: Vec3;
  /** 该站垂直偏移（上反的直接表达）。 */
  zOffset?: number;
  /** 该站**绝对**扭转（正 = 前缘上抬）。 */
  twistDeg: number;
  dihedralDeg?: number;
  /** 覆盖全翼翼型；省略则继承 `params.airfoilId`。 */
  airfoilId?: AirfoilId;
  thicknessScale?: number;
};

export type WingSectionsParams = {
  wingMode: 'sections';
  /** 默认翼型（section 可覆盖） */
  airfoilId: AirfoilId;
  /** 顺序即展向顺序，且 `stationSpan` 严格递增 */
  sections: WingSection[];
  incidenceDeg: number;
  symmetric?: boolean;
};

/** 不变量 I13：两种模式下**必须不存在**的键。 */
export const WING_TEMPLATE_ONLY_KEYS = [
  'span',
  'rootChord',
  'tipChord',
  'taper',
  'sweepDeg',
  'dihedralDeg',
  'twistDeg',
] as const;

// ───────────── 翼型资产（与 3D 部件资产分离，可被多部件共享，D17） ─────────────

export type AirfoilSource = 'selig' | 'lednicer' | 'vsp' | 'naca4' | 'cst';

export interface LicenseInfo {
  /** SPDX 标识或等价声明；**空字符串视为缺许可**。 */
  name: string;
  url?: string;
  attribution?: string;
}

/** 2D 归一化坐标点（弦长 1、前缘 x=0、后缘 x=1、y 向上为正）。 */
export type AirfoilPoint = [number, number];

export interface Airfoil {
  id: AirfoilId;
  name: string;
  source: AirfoilSource;
  /** 无来源 / 无许可的翼型不允许进入项目（I12）。 */
  license: LicenseInfo;
  /** `sha256:...`，规范化后计算。 */
  contentHash: string;
  upperPts: AirfoilPoint[];
  lowerPts: AirfoilPoint[];
  sourceUri?: string;
  generator?: { kind: 'naca4'; m: number; p: number; t: number };
}

// ───────────── 部件资产（许可必须随资产走） ─────────────

/** 资产入库校准块（供 02 / 05 共用，定义见 01 §5.6.3）。 */
export interface AssetCalibration {
  units: 'mm' | 'm' | 'cm' | 'in';
  upAxis: 'Z' | 'Y';
  uniformScale?: number;
  originPolicy: 'hub_center' | 'root_end' | 'bbox_center' | 'custom';
  originOffsetMm?: Vec3;
  rotationDeg?: Vec3;
  anchors?: Record<string, Vec3>;
  sizeMapping?: {
    param: string;
    from: 'bboxX' | 'bboxY' | 'bboxZ' | 'maxDim' | 'userValue';
    value?: number;
  }[];
  confirmedBy: 'user' | 'ai-suggested-user-confirmed';
}

export interface PartAsset {
  id: AssetId;
  category: IdPrefix;
  source: 'standard' | 'user' | 'ai';
  /** `asset://standard/rotor_paddle.glb` | `asset://user/xxx.glb` */
  modelUri: string;
  units: 'mm';
  /** 如 `hub_center` | `root_end` */
  originPolicy: string;
  spinAxis?: Vec3;
  anchors: Record<string, Vec3>;
  paramsSchema?: Record<string, { default: number; min?: number; max?: number; mode: string }>;
  license: LicenseInfo;
  /** `sha256:...`，用于"项目锁版本"与重复导入检测（规范化之后计算）。 */
  contentHash: string;
}

// ───────────── 设计文档 ─────────────

export interface DesignMeta {
  name: string;
  createdAtMs: number;
  appVersion: string;
  description?: string;
}

export interface FastLDADocument {
  schema: typeof DESIGN_SCHEMA;
  schemaVersion: number;
  documentId: DocumentId;
  /** 单调递增；每个已提交事务 +1（D9）。 */
  revision: number;
  units: { length: 'mm'; angle: 'deg' };
  axes: { forward: '+X'; right: '+Y'; up: '+Z'; eulerOrder: 'Rz*Ry*Rx' };
  meta: DesignMeta;
  globals: Record<string, ParamScalar>;
  assets: Record<AssetId, PartAsset>;
  components: Record<ComponentId, Component>;
  links: Record<LinkId, Link>;
  relations: Record<RelationId, Relation>;
  /** 顶层部件顺序（整机根不在 components 里）。 */
  rootOrder: ComponentId[];
  /** 翼型库：与 3D 部件资产分离，按 id 被多个翼面共享（D17）。 */
  airfoils: Record<AirfoilId, Airfoil>;
}

/** 只读快照：导出/校验/渲染一律拿它，不得持有可变文档（05 / 03 对齐）。 */
export interface DesignSnapshot {
  document: FastLDADocument;
  revision: number;
}

/** 部件树节点（派生结构，不是文档的一部分）。 */
export interface ComponentTreeNode {
  component: Component;
  children: ComponentTreeNode[];
}

/** 命令信封里出现的目标引用，用于错误定位（`error.refs`）。 */
export interface CommandRefs {
  componentId?: ComponentId;
  param?: string;
  linkId?: LinkId;
  relationId?: RelationId;
  assetId?: AssetId;
  airfoilId?: AirfoilId;
  sectionId?: SectionId;
  commandId?: CommandId;
  transactionId?: TransactionId;
}

/**
 * 以下编号/枚举类型是 `ids.ts` 的**再导出**（同一符号的别名），**不构成第二份定义**。
 *
 * 历史背景：为了让"设计文档"模块能自洽地引用这些类型，这里对其做了转发；
 * 真正定义 `IdPrefix` / `WingRole` / `ComponentType` / 各种 `*Id` 的地方只有 `ids.ts` 一处。
 * **不要在此文件重新定义这些联合类型**——否则会出现"校验按一套、调用方按另一套"的分裂
 * （`index.ts` 的公共出口也只从 `ids.ts` 取它们）。
 */
export type { Vec3 };
export type {
  AirfoilId,
  AssetId,
  CommandId,
  ComponentId,
  ComponentType,
  DocumentId,
  IdPrefix,
  LinkId,
  RelationId,
  SectionId,
  TransactionId,
  WingRole,
};
