/**
 * 翼面平面形状预设（07 §6.4）
 * ---------------------------------------------------------------------------
 * 预设只描述**几何形状**，不描述气动优劣（07 §1.4 第 5 条）：
 * 本文件不出现"高效/最优/升阻比"等字样，也没有"自动优化"入口。
 *
 * 两种落点：
 * - 2 截面的预设（矩形/梯形/后掠/前掠/三角）→ **模板模式**参数（`wingMode:'template'`）；
 * - 需要逐段变化或变弦长分布的预设（椭圆/双段折翼/海鸥/翼梢小翼）→ **截面模式**参数
 *   （`wingMode:'sections'`，01 D16 的两模式互斥），因为模板只有均匀上反与线性扭转。
 */

import { WingError, WING_ROLE_DEFAULTS } from './errors';
import { materializeSections } from './materialize';
import type {
  WingParams,
  WingRole,
  WingSection,
  WingSectionsParams,
  WingStyleOptions,
  WingTemplateParams,
} from './types';

/** 平面形状预设 id（与 07 §6.4 一一对应）。 */
export type WingPlanformPresetId =
  | 'rectangular'
  | 'trapezoid'
  | 'elliptic'
  | 'cranked'
  | 'swept'
  | 'forward_swept'
  | 'delta'
  | 'gull'
  | 'winglet_carrier'
  | 'box_wing'
  | 'flying_wing';

/** 预设元信息 + 结果。 */
export interface WingPresetResult {
  id: WingPlanformPresetId
  label: string
  description: string
  params: WingParams
  style: WingStyleOptions
  /** 需要额外部件的说明（如翼梢小翼是第二个 wing 部件，07 §6.4）。 */
  notes: string[]
}

/** 预设覆盖项：用户改过的尺寸键。 */
export interface WingPresetOverrides {
  span?: number
  rootChord?: number
  tipChord?: number
  sweepDeg?: number
  dihedralDeg?: number
  twistDeg?: number
  incidenceDeg?: number
  airfoilId?: string
  role?: WingRole
  /** 截面模式预设的截面数（椭圆 5–7、海鸥 3–4）。 */
  sectionCount?: number
}

/** 用角色默认值构造模板参数（角色只影响默认值，不影响几何算法）。 */
export function createWingTemplate(
  role: WingRole = 'main_wing',
  overrides: Partial<WingTemplateParams> = {},
): WingTemplateParams {
  const defaults = WING_ROLE_DEFAULTS[role];
  const base: WingTemplateParams = {
    wingMode: 'template',
    span: defaults.span,
    rootChord: defaults.rootChord,
    tipChord: defaults.tipChord,
    sweepDeg: defaults.sweepDeg,
    dihedralDeg: defaults.dihedralDeg,
    twistDeg: defaults.twistDeg,
    incidenceDeg: defaults.incidenceDeg,
    airfoilId: '',
    sweepLocation: 0.25,
  };
  return { ...base, ...overrides } as WingTemplateParams;
}

/**
 * 由显式站位/弦长/上反增量/扭转生成截面数组（截面模式预设用）。
 *
 * **索引约定**（与 `resolveWingSections` 和 01 `WingSection.dihedralDeg` 一致）：
 * `dihedralDeg[i]` 是"**止于**第 i 个截面的那一段"的局部倾角，首截面无前一段、应给 0；
 * `twistDeg[i]` 是该截面的**绝对**扭转（正 = 前缘上抬）。
 * 逐段累计：`z_i = z_{i−1} + Δs_i · tan(dihedralDeg[i])`。
 */
export function buildSectionsFromSpec(spec: {
  stations: readonly number[]
  chords: readonly number[]
  dihedralDeg?: readonly number[]
  twistDeg?: readonly number[]
  airfoilId?: string
  thicknessScale?: number
}): WingSection[] {
  const { stations, chords } = spec;
  if (stations.length !== chords.length) {
    throw new WingError(
      'E_INVALID_PARAM',
      `预设站位与弦长数量不一致（${stations.length} vs ${chords.length}）`,
    );
  }
  if (stations.length < 2) {
    throw new WingError('E_INVALID_PARAM', `预设至少需要 2 个截面（收到 ${stations.length}）`);
  }
  const sections: WingSection[] = [];
  let z = 0;
  for (let index = 0; index < stations.length; index += 1) {
    const station = stations[index];
    const chord = chords[index];
    const dihedral = spec.dihedralDeg?.[index] ?? 0;
    if (index > 0) z += (station - stations[index - 1]) * Math.tan((dihedral * Math.PI) / 180);
    sections.push({
      sid: `wsec_p${index}`,
      stationSpan: station,
      chord,
      leOffset: [0, 0, z],
      twistDeg: spec.twistDeg?.[index] ?? 0,
      dihedralDeg: dihedral,
      airfoilId: spec.airfoilId,
      thicknessScale: spec.thicknessScale ?? 1,
    });
  }
  return sections;
}

/** 等间距站位（含 0 与 span）。 */
function linearStations(span: number, count: number): number[] {
  return Array.from({ length: count }, (_value, index) => (span * index) / (count - 1));
}

/** 椭圆翼：`c(y) = rootChord·√(1−(y/span)²)`，用 5–7 截面近似（07 §6.4）。 */
export function ellipticSections(
  span: number,
  rootChord: number,
  count = 6,
  airfoilId = '',
): WingSection[] {
  const n = Math.min(12, Math.max(3, count));
  const stations = linearStations(span, n);
  const chords = stations.map((station) => {
    const ratio = Math.min(1, station / Math.max(1e-9, span));
    const chord = rootChord * Math.sqrt(Math.max(0, 1 - ratio * ratio));
    // 梢部不允许 0 弦（chord > 0，01 不变量）；保留 5% 根弦的梢弦，几何上仍是椭圆近似的收口
    return Math.max(rootChord * 0.05, chord);
  });
  // 直后缘：前缘随弦长后退，避免椭圆翼变成"整片斜板"
  return buildSectionsFromSpec({
    stations,
    chords,
    airfoilId,
  }).map((section, index) => ({
    ...section,
    // 前缘相对根前缘的弦向偏移：后缘共线时 = c(y) − c(0)
    leOffset: [chords[index] - rootChord, 0, section.leOffset[2]],
  }));
}

/**
 * 海鸥翼：3 段上反 +15 / −15 / +15（07 §6.4）。
 *
 * **索引约定（与 `resolveWingSections`、01 `WingSection.dihedralDeg` 一致）**：
 * `dihedralDeg[i]` 是"**止于**第 i 个截面的那一段"的局部倾角，因此首截面没有前一段、取 0；
 * 4 个站位对应 `[0, +15, −15, +15]` → 三段分别为 +15 / −15 / +15。
 */
export function gullSections(
  span: number,
  rootChord: number,
  tipChord: number,
  airfoilId = '',
): WingSection[] {
  const stations = [0, span * 0.35, span * 0.7, span];
  const chords = [rootChord, rootChord * 0.85, rootChord * 0.7, tipChord];
  return buildSectionsFromSpec({
    stations,
    chords,
    dihedralDeg: [0, 15, -15, 15],
    airfoilId,
  });
}

/** 双段折翼：3 截面，中段改变后掠与梢弦（07 §6.4）。 */
export function crankedSections(
  span: number,
  rootChord: number,
  tipChord: number,
  sweepDeg: number,
  airfoilId = '',
): WingSection[] {
  const stations = [0, span * 0.4, span];
  const chords = [rootChord, (rootChord + tipChord) / 2, tipChord];
  const sweepRad = (sweepDeg * Math.PI) / 180;
  const sections = buildSectionsFromSpec({ stations, chords, airfoilId });
  return sections.map((section, index) => {
    const inner = index <= 1;
    // 折点之前用一半后掠率，折点之后回到设计后掠率（纯几何，不做气动判断）
    const rate = inner ? 0.5 : 1;
    const x = -section.stationSpan * Math.tan(sweepRad) * rate;
    return { ...section, leOffset: [x, 0, section.leOffset[2]] };
  });
}

/** 预设文本表：label/description 全部是形状描述。 */
const PRESET_TEXT: Record<WingPlanformPresetId, { label: string; description: string; notes: string[] }> = {
  rectangular: { label: '矩形翼', description: '等弦长、无后掠、无上反', notes: [] },
  trapezoid: { label: '梯形翼', description: '线性收梢（taper 0.4–0.8）', notes: [] },
  elliptic: { label: '椭圆翼', description: '弦长按椭圆分布，用 5–7 截面近似', notes: ['截面模式；梢弦保留 5% 根弦以避免零弦'] },
  cranked: { label: '双段折翼', description: '折点前 1/2 后掠率、折点后设计后掠率', notes: ['截面模式；折点站位可继续编辑'] },
  swept: { label: '后掠翼', description: '1/4 弦线正后掠', notes: [] },
  forward_swept: { label: '前掠翼', description: '1/4 弦线负后掠', notes: ['前掠需检查翼尖—机身间隙（05 检查器执行）'] },
  delta: { label: '三角翼', description: '大后掠（35–60°）+ 小梯形比（0.05–0.2）', notes: [] },
  gull: { label: '海鸥翼', description: '逐段上反 +15 / −15 / +15', notes: ['截面模式；依赖上反"逐段增量"语义'] },
  winglet_carrier: { label: '带翼梢小翼的机翼', description: '主翼本体；翼梢小翼是第二个 wing 部件', notes: ['第二个部件 role=winglet，父级=主翼，位置=翼尖前缘'] },
  box_wing: { label: '盒式翼（单片）', description: '上下两片翼 + 连接件（连接件借 arm 类型）', notes: ['需第二片 wing 与连接件，见 fixedwing 预设'] },
  flying_wing: { label: '飞翼', description: '大根弦、小梢弦、无尾翼', notes: ['无 h_tail / v_tail；俯仰配平不在首版范围'] },
};

/**
 * 取一个平面形状预设。
 * @param id 预设 id
 * @param overrides 用户覆盖（尺寸/翼型/角色）
 */
export function wingPreset(id: WingPlanformPresetId, overrides: WingPresetOverrides = {}): WingPresetResult {
  const text = PRESET_TEXT[id];
  if (!text) {
    throw new WingError('E_INVALID_PARAM', `未知的翼面预设：${String(id)}`);
  }
  const role = overrides.role ?? 'main_wing';
  const defaults = WING_ROLE_DEFAULTS[role];
  const span = overrides.span ?? defaults.span;
  const rootChord = overrides.rootChord ?? defaults.rootChord;
  const tipChord = overrides.tipChord ?? defaults.tipChord;
  const airfoilId = overrides.airfoilId ?? '';

  let params: WingParams;
  const style: WingStyleOptions = {
    role,
    capRoot: 'flat',
    capTip: 'flat',
    airfoilInvert: defaults.airfoilInvert,
    mirrored: true,
  };

  switch (id) {
    case 'rectangular':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord: overrides.tipChord ?? rootChord,
        sweepDeg: overrides.sweepDeg ?? 0,
        dihedralDeg: overrides.dihedralDeg ?? 0,
        airfoilId,
      });
      break;
    case 'trapezoid':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord: overrides.tipChord ?? rootChord * 0.6,
        sweepDeg: overrides.sweepDeg ?? 0,
        dihedralDeg: overrides.dihedralDeg ?? 0,
        airfoilId,
      });
      break;
    case 'swept':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord,
        sweepDeg: overrides.sweepDeg ?? 25,
        dihedralDeg: overrides.dihedralDeg ?? 0,
        airfoilId,
      });
      break;
    case 'forward_swept':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord,
        sweepDeg: overrides.sweepDeg ?? -20,
        dihedralDeg: overrides.dihedralDeg ?? 0,
        airfoilId,
      });
      break;
    case 'delta':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord: overrides.tipChord ?? rootChord * 0.12,
        sweepDeg: overrides.sweepDeg ?? 50,
        dihedralDeg: overrides.dihedralDeg ?? 0,
        airfoilId,
      });
      break;
    case 'flying_wing':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord: overrides.tipChord ?? rootChord * 0.3,
        sweepDeg: overrides.sweepDeg ?? 20,
        dihedralDeg: overrides.dihedralDeg ?? 2,
        airfoilId,
      });
      break;
    case 'elliptic':
      params = {
        wingMode: 'sections',
        airfoilId,
        incidenceDeg: overrides.incidenceDeg ?? 0,
        symmetric: true,
        sections: ellipticSections(span, rootChord, overrides.sectionCount ?? 6, airfoilId),
      } satisfies WingSectionsParams;
      break;
    case 'gull':
      params = {
        wingMode: 'sections',
        airfoilId,
        incidenceDeg: overrides.incidenceDeg ?? 0,
        symmetric: true,
        sections: gullSections(span, rootChord, tipChord, airfoilId),
      } satisfies WingSectionsParams;
      break;
    case 'cranked':
      params = {
        wingMode: 'sections',
        airfoilId,
        incidenceDeg: overrides.incidenceDeg ?? 0,
        symmetric: true,
        sections: crankedSections(span, rootChord, tipChord, overrides.sweepDeg ?? 8, airfoilId),
      } satisfies WingSectionsParams;
      break;
    case 'winglet_carrier':
      // 主翼本体 + 说明：翼梢小翼是第二个部件（07 §6.4 明确不用特殊类型）
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord,
        sweepDeg: overrides.sweepDeg ?? 3,
        dihedralDeg: overrides.dihedralDeg ?? 4,
        twistDeg: overrides.twistDeg ?? -1,
        airfoilId,
      });
      break;
    case 'box_wing':
      params = createWingTemplate(role, {
        span,
        rootChord,
        tipChord,
        sweepDeg: overrides.sweepDeg ?? 0,
        dihedralDeg: overrides.dihedralDeg ?? 0,
        airfoilId,
      });
      break;
    default: {
      const exhaustive: never = id;
      throw new WingError('E_INVALID_PARAM', `未知的翼面预设：${String(exhaustive)}`);
    }
  }

  // 模板模式预设允许用户覆盖扭转/安装角
  if (params.wingMode === 'template') {
    if (overrides.twistDeg !== undefined) params.twistDeg = overrides.twistDeg;
    if (overrides.incidenceDeg !== undefined) params.incidenceDeg = overrides.incidenceDeg;
  }

  return {
    id,
    label: text.label,
    description: text.description,
    params,
    style,
    notes: text.notes,
  };
}

/** 全部预设 id（顺序即界面展示顺序）。 */
export const WING_PLANFORM_PRESETS: readonly WingPlanformPresetId[] = [
  'rectangular',
  'trapezoid',
  'swept',
  'forward_swept',
  'delta',
  'elliptic',
  'cranked',
  'gull',
  'winglet_carrier',
  'box_wing',
  'flying_wing',
];

/** 便捷：把模板预设物化成截面（切换 `wing.set_mode` 时预览用）。 */
export function presetSections(result: WingPresetResult, sectionCount = 2): WingSection[] {
  return result.params.wingMode === 'template'
    ? materializeSections(result.params, { sectionCount })
    : [...result.params.sections];
}
