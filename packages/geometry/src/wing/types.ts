/**
 * 翼面（wing）子域类型 —— 归属领域：07 固定翼布局。
 * ---------------------------------------------------------------------------
 * 契约来源（**唯一依据**）：
 * - `01-核心契约.md` §5.3 `WingTemplateParams` / `WingSection` / `WingSectionsParams`；
 * - 决策 D16（`wingMode` 两模式互斥）、D17（`airfoils` 独立表 + `airfoilId` 引用）；
 * - §5.6.4 角度符号权威表（上反绕 +X 正；扭转/安装角"前缘上抬为正" = 绕 +Y 转 −角度）。
 *
 * 与 01 的关系：本文件是 01 类型的**结构化超集**（字段同名同义），
 * 因此可直接赋给 `@fastlda/contracts` 的同名类型；额外字段全部 optional，
 * 不改变 01 已定稿的键集。
 *
 * 翼面**局部坐标系**（07 §5.7.3）：原点 = 翼根前缘，`+X` 弦向前、`+Y` 展向（右翼）、`+Z` 上。
 * 因此：前缘 `x = 0`、后缘 `x = −chord`；弦向前缘偏移越负越靠后。
 */

/** 三维向量（mm / 度，按字段语义）。 */
export type Vec3 = [number, number, number];

/**
 * 翼面角色（01 §5.6.4 第 1 条：取消 `tail` 类型，统一 `type:'wing'` + `role`）。
 * - `main_wing` 主翼 / `h_tail` 平尾 / `v_tail` 垂尾 / `canard` 鸭翼 /
 * - `winglet` 翼梢小翼 / `strut` 撑杆（借用翼面几何）。
 */
export type WingRole = 'main_wing' | 'h_tail' | 'v_tail' | 'canard' | 'winglet' | 'strut';

/** 翼面参数表示模式（D16：**互斥**，不能同时出现模板标量与 `sections`）。 */
export type WingMode = 'template' | 'sections';

/** 端盖样式（07 §5.1.1：首版 `flat` / `none`，`round` 后置）。 */
export type WingCapStyle = 'flat' | 'none';

/** 模板级参数（01 §5.3）。`sections` 由几何层派生、**不写入文档**。 */
export interface WingTemplateParams {
  wingMode: 'template';
  /** 单侧展长 mm（镜像前）；有 `mirror` 时总展长 = 2×`span`。 */
  span: number;
  /** 根弦 mm。 */
  rootChord: number;
  /** 梢弦 mm。 */
  tipChord: number;
  /** 梯形比；与 `tipChord` 二选一，`tipChord` 优先（01 注释）。 */
  taper?: number;
  /** 后掠角（度，**以 `sweepLocation` 指定的弦向位置线定义，默认 1/4 弦线**，向后为正）。 */
  sweepDeg: number;
  /** 上反角（度，梢部向上为正；逐段增量语义，模板下均匀）。 */
  dihedralDeg: number;
  /** 线性扭转（度）：根 0 → 梢 `twistDeg`，**正 = 前缘上抬**。 */
  twistDeg: number;
  /** 安装角（度，全翼常量，**正 = 前缘上抬**）；属 `params`，由几何生成器施加。 */
  incidenceDeg: number;
  /** 全翼默认翼型 id（`document.airfoils` 的键，D17）。 */
  airfoilId: string;
  /** 语义提示：该翼面是否由 `mirror` 关系生成（01 用 `mirror` 关系，不展开副本）。 */
  symmetric?: boolean;
  /**
   * 后掠参考弦向位置（0 = 前缘、0.25 = 1/4 弦、1 = 后缘）。
   * 07 §5.1.1 的字段，01 把后掠定为"1/4 弦线"后未列入模板键；此处保留为 optional 扩展，
   * 缺省 0.25，**不改变** 01 默认语义。
   */
  sweepLocation?: number;
}

/**
 * 截面（01 §5.3 `WingSection`）。`sid` 稳定标识，命令与 AI 用它寻址（**不用下标**）。
 * `stationSpan` 必须严格递增（不变量 I10），截面数 ≥ 2（I11）。
 */
export interface WingSection {
  /** 部件内稳定编号（`wsec_*`），复制/撤销后不变。 */
  sid: string;
  /** 展向站位 mm（沿 `+Y` 的站坐标），严格单调递增。 */
  stationSpan: number;
  /** 该站弦长 mm。 */
  chord: number;
  /**
   * 前缘相对翼根基准点的偏移 mm，**翼面局部系**：
   * `[0]` = 弦向（`+X` 前；后掠/前掠的直接表达，向后为负），
   * `[1]` = 展向残差（正常为 0，展向位置由 `stationSpan` 表达），
   * `[2]` = 垂向（`+Z` 上；上反的直接表达）。
   */
  leOffset: Vec3;
  /** 该站垂直偏移（`leOffset[2]` 的显式别名；给出时优先于上反累计）。 */
  zOffset?: number;
  /** 该站**绝对**扭转（度，正 = 前缘上抬）。 */
  twistDeg: number;
  /** 该站局部倾角（度，正 = 展向外端上抬）；逐段增量语义。 */
  dihedralDeg?: number;
  /** 覆盖全翼翼型（D17）；省略则继承 `params.airfoilId`。 */
  airfoilId?: string;
  /** 翼型厚度缩放，默认 1（0.6–1.6）。 */
  thicknessScale?: number;
}

/** 截面模式参数（01 §5.3）。模板标量**必须不存在**（不变量 I13）。 */
export interface WingSectionsParams {
  wingMode: 'sections';
  /** 默认翼型（section 可覆盖）。 */
  airfoilId: string;
  /** 截面数组：顺序即展向顺序，`stationSpan` 严格递增。 */
  sections: WingSection[];
  /** 安装角（度，正 = 前缘上抬）。 */
  incidenceDeg: number;
  symmetric?: boolean;
}

/** 翼面参数（两模式互斥）。 */
export type WingParams = WingTemplateParams | WingSectionsParams;

/**
 * 几何生成选项：**不属于** `params`（不落文档），只影响网格与导出。
 * 与 01 的 `params` 键集分离，避免把样式混进参数真相。
 */
export interface WingStyleOptions {
  /** 翼面角色，只影响默认值与 UI 分组，不影响几何算法（07 §5.1.1）。 */
  role?: WingRole;
  /** 根部端盖，默认 `flat`。 */
  capRoot?: WingCapStyle;
  /** 梢部端盖，默认 `flat`。 */
  capTip?: WingCapStyle;
  /** 上下翻转翼型（01 `airfoilInvert` / OpenVSP `Invert`），垂尾常用。 */
  airfoilInvert?: boolean;
  /** 是否由 `mirror` 关系生成（影响展长/面积统计，不复制几何）。 */
  mirrored?: boolean;
  /** 每面的弦向采样点数（含前缘与后缘），默认 41。 */
  chordwisePoints?: number;
  /** 相邻定义截面之间的插值段数，默认 1。 */
  spanwiseSubdivisions?: number;
  /** 使用 Catmull–Rom 光滑混合截面坐标；默认线性。 */
  smoothInterpolation?: boolean;
}

/** 部件局部变换（与 01 `frame` 同构）。 */
export interface WingFrame {
  position: Vec3;
  /** 欧拉角（度），`R = Rz·Ry·Rx`（01 D3）。 */
  rotationDeg: Vec3;
}

/** 解析后的截面：所有派生量已算出，供放样、几何量与校验共用。 */
export interface ResolvedWingSection {
  sid: string;
  index: number;
  stationSpan: number;
  chord: number;
  /** 前缘点（翼面局部系，mm）。 */
  leadingEdge: Vec3;
  /** 后缘点（翼面局部系，mm）。 */
  trailingEdge: Vec3;
  /** 绝对扭转角（度，正 = 前缘上抬）。 */
  twistDeg: number;
  /** 该截面所在段的局部倾角（度，正 = 外端上抬）。 */
  dihedralDeg: number;
  /** 该截面的翼型 id（已回填全翼默认）。 */
  airfoilId: string;
  thicknessScale: number;
  /** 弦向参考点（默认 1/4 弦线）用于后掠/上反统计。 */
  quarterChord: Vec3;
}

/** 轴对齐包围盒（翼面局部系，mm）。 */
export interface BBox {
  min: Vec3;
  max: Vec3;
}

/** 放样结果：三角网格 + 站位信息 + 包围盒（供 05 导出与 03 渲染共用）。 */
export interface WingSurface {
  /** 顶点位置：`[x0,y0,z0, x1,y1,z1, ...]`（mm，翼面局部系）。 */
  positions: number[];
  /** 顶点法线：与 `positions` 一一对应。 */
  normals: number[];
  /** 三角索引（每 3 个一组）。 */
  indices: number[];
  /** 每个截面的顶点数（ring 大小）。 */
  ringSize: number;
  /** 截面数（= 站位线数量）。 */
  sectionCount: number;
  /** 三角面数。 */
  triangleCount: number;
  /** 弦向采样点数（含前缘/后缘）。 */
  chordwisePointCount: number;
  /** 解析后的截面（含前缘线、1/4 弦线、扭转与上反）。 */
  sections: ResolvedWingSection[];
  /** 包围盒。 */
  bbox: BBox;
  /** 生成过程中的几何告警（不阻断渲染）。 */
  warnings: string[];
}
