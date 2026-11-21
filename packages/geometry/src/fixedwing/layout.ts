/**
 * 复合布局装配与预设（固定翼 + 升力旋翼 + 巡航推力 + 倾转）
 * ---------------------------------------------------------------------------
 * 覆盖 07 §6.5 与本地标模 M01–M15 的几何关系（**只做几何与安装关系**）：
 * 常规固定翼 / 分布式动力增翼 / 升巡分离 / 全倾转与部分倾转旋翼 / 倾转机翼 /
 * 鸭式三翼面 / 盒式翼 / 飞翼 / 双垂尾 / T 尾。
 *
 * 三条硬约束：
 * 1. 输出是**草稿**（本地 `key`），正式 `id` 由内核签发（01 §5.3 `ComponentId`）；
 * 2. 倾转不烘焙进成员参数：成员 `frame`/`params` 恒定，姿态由 `relation(kind:'tilt')` 求解
 *    （07 §4.4 / §7.3 E3）；
 * 3. 纯几何与安装关系，不生成任何气动结论（07 §1.4）。
 */

import { computeWingMetrics } from '../wing/metrics';
import { createWingTemplate } from '../wing/presets';
import type { WingParams, WingRole, WingTemplateParams } from '../wing/types';
import { resolveWingSections } from '../wing/sections';
import { COMPOSITE_LAYOUT_DISCLAIMER, DEFAULT_TILT_RULE } from './types';
import type {
  CompositeComponentDraft,
  CompositeLayoutDraft,
  LayoutRelationDraft,
  TiltRuleDraft,
  WingStationMount,
} from './types';
import { wingStationFrame } from './tilt';

/** 复合布局预设 id（与 07 §6.5 的标模对照一一对应）。 */
export type CompositeLayoutPresetId =
  | 'conventional'
  | 'distributed_propulsion'
  | 'lift_cruise'
  | 'tilt_wing'
  | 'tilt_rotor'
  | 'canard_triplane'
  | 'box_wing'
  | 'flying_wing'
  | 'twin_fin'
  | 't_tail';

export interface LayoutPresetOptions {
  name?: string
  airfoilId?: string
  span?: number
  rootChord?: number
  tipChord?: number
  /** 机身占位长度（mm，几何归 02-部件几何，这里只给尺寸）。 */
  fuselageLength?: number
  /** 分布式/倾转布局的动力单元数量（每侧）。 */
  propulsorCount?: number
}

interface BuildContext {
  components: CompositeComponentDraft[]
  relations: LayoutRelationDraft[]
  notes: string[]
}

/** 默认机身占位长度。 */
const DEFAULT_FUSELAGE_LENGTH = 4200;

/** 取翼面参数（模板模式，按角色默认值 + 覆盖）。 */
function wingParamsFor(
  role: WingRole,
  options: LayoutPresetOptions,
  overrides: Partial<WingTemplateParams> = {},
): WingParams {
  return createWingTemplate(role, {
    airfoilId: options.airfoilId ?? '',
    ...overrides,
  });
}

/** 加一个部件。 */
function addComponent(context: BuildContext, component: CompositeComponentDraft): CompositeComponentDraft {
  context.components.push(component);
  return component;
}

/** 加镜像关系（YZ 面，01 §5.1.4）。 */
function addMirror(context: BuildContext, key: string, memberKeys: string[]): void {
  context.relations.push({
    key,
    kind: 'mirror',
    memberKeys,
    rule: { plane: 'yz' },
    linkPolicy: 'instance',
  });
}

/** 在机翼上按站位挂 N 个动力单元（`mount` 表达展向站位，07 §5.4）。 */
function addStationMountedPropulsors(
  context: BuildContext,
  options: {
    parentWingKey: string
    wingParams: WingParams
    count: number
    type: 'rot' | 'prop'
    prefix: string
    diameter: number
    /** 弦向位置（0 = 前缘）。 */
    chordFraction: number
    /** 是否在机翼上方（升力旋翼）。 */
    above?: boolean
  },
): CompositeComponentDraft[] {
  const sections = resolveWingSections(options.wingParams);
  const halfSpan = sections[sections.length - 1]?.stationSpan ?? 0;
  const mounted: CompositeComponentDraft[] = [];
  for (let index = 0; index < options.count; index += 1) {
    const fraction = (index + 1) / (options.count + 1);
    const stationMm = halfSpan * fraction;
    const mount: WingStationMount = {
      wingKey: options.parentWingKey,
      stationMm,
      chordFraction: options.chordFraction,
      normalOffsetMm: options.above ? 120 : 0,
    };
    const frame = wingStationFrame(options.wingParams, mount);
    const component = addComponent(context, {
      key: `${options.prefix}_${index + 1}`,
      type: options.type,
      name: `${options.type === 'rot' ? '升力旋翼' : '螺旋桨'} ${index + 1}`,
      parentKey: options.parentWingKey,
      frame,
      params:
        options.type === 'rot'
          ? { diameter: options.diameter, bladeCount: 2, spinDir: index % 2 === 0 ? 'ccw' : 'cw' }
          : { diameter: options.diameter, display: 'disk' },
      mount,
    });
    mounted.push(component);
  }
  return mounted;
}

/** 生成常规固定翼（M01 式）：机身 + 主翼 + 平尾 + 垂尾 + 前拉桨。 */
function buildConventional(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });

  const mainWingParams = wingParamsFor('main_wing', options, {
    span: options.span ?? 4900,
    rootChord: options.rootChord ?? 1250,
    tipChord: options.tipChord ?? 800,
    sweepDeg: 3,
    dihedralDeg: 4,
    twistDeg: -2,
    incidenceDeg: 1.5,
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '主翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [300, 0, 80], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: mainWingParams,
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });

  const hTailParams = wingParamsFor('h_tail', options, { airfoilId: options.airfoilId ?? '' });
  addComponent(context, {
    key: 'tail_h',
    type: 'wing',
    name: '平尾',
    role: 'h_tail',
    parentKey: 'body_main',
    frame: { position: [-fuselage * 0.44, 0, 60], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: hTailParams,
    wingStyle: { role: 'h_tail', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });

  const vTailParams = wingParamsFor('v_tail', options, { airfoilId: options.airfoilId ?? '' });
  addComponent(context, {
    key: 'tail_v',
    type: 'wing',
    name: '垂尾',
    role: 'v_tail',
    parentKey: 'body_main',
    // 垂尾：frame.rotationDeg = [90,0,0] 把展向轴 +Y 转到 +Z（01 §5.6.4）
    frame: { position: [-fuselage * 0.44, 0, 60], rotationDeg: [90, 0, 0] },
    params: {},
    wingParams: vTailParams,
    wingStyle: { role: 'v_tail', capRoot: 'flat', capTip: 'flat', airfoilInvert: true },
  });

  addComponent(context, {
    key: 'prop_nose',
    type: 'prop',
    name: '前拉桨',
    parentKey: 'body_main',
    frame: { position: [fuselage * 0.5 + 20, 0, 0], rotationDeg: [0, 0, 0] },
    params: { diameter: 520, display: 'disk' },
  });

  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  addMirror(context, 'rel_mirror_tail_h', ['tail_h']);
  context.notes.push('主翼与平尾由 YZ 镜像关系生成，不展开左右副本（01 D8）。');
}

/** 生成分布式动力增翼（M02/M07 式）：主翼 + 沿展向 N 个螺旋桨。 */
function buildDistributedPropulsion(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });
  const wingParams = wingParamsFor('main_wing', options, {
    span: options.span ?? 5600,
    rootChord: options.rootChord ?? 1400,
    tipChord: options.tipChord ?? 700,
    sweepDeg: 2,
    dihedralDeg: 3,
    twistDeg: -2,
    incidenceDeg: 1,
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '主翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [300, 0, 80], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams,
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addStationMountedPropulsors(context, {
    parentWingKey: 'wing_main',
    wingParams,
    count: options.propulsorCount ?? 4,
    type: 'prop',
    prefix: 'prop_wing',
    diameter: 420,
    chordFraction: 0.2,
    above: true,
  });
  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  context.notes.push('动力单元以 mount{stationMm,chordFraction} 挂在主翼展向站位上，不是裸坐标（07 AC-05）。');
}

/** 生成升巡分离布局（M03/M04 式）：主翼 + 4 个升力旋翼 + 尾推。 */
function buildLiftCruise(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });
  const wingParams = wingParamsFor('main_wing', options, {
    span: options.span ?? 4200,
    rootChord: options.rootChord ?? 1100,
    tipChord: options.tipChord ?? 700,
    sweepDeg: 4,
    dihedralDeg: 3,
    twistDeg: -1.5,
    incidenceDeg: 1,
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '主翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [200, 0, 120], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams,
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addStationMountedPropulsors(context, {
    parentWingKey: 'wing_main',
    wingParams,
    count: options.propulsorCount ?? 2,
    type: 'rot',
    prefix: 'rot_lift',
    diameter: 660,
    chordFraction: 0.3,
    above: true,
  });
  addComponent(context, {
    key: 'prop_pusher',
    type: 'prop',
    name: '尾推螺旋桨',
    parentKey: 'body_main',
    frame: { position: [-fuselage * 0.5 - 40, 0, 60], rotationDeg: [0, 0, 0] },
    params: { diameter: 520, display: 'disk' },
  });
  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  context.notes.push('升力旋翼无倾转；巡航推力单元独立，两者在同一部件树内（07 AC-05）。');
}

/** 生成倾转机翼（M10 式）：倾转父级 + 机翼 + 各 4 副螺旋桨 + 1 条 tilt 关系。 */
function buildTiltWing(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });
  const wingParams = wingParamsFor('main_wing', options, {
    span: options.span ?? 3600,
    rootChord: options.rootChord ?? 1000,
    tipChord: options.tipChord ?? 700,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
  });
  // type:'tilt' 是纯变换父级（无几何）：成员经 parentId 挂在其下（01 §5.6.4 第 3 条）
  addComponent(context, {
    key: 'tilt_wing_main',
    type: 'tilt',
    name: '倾转组：主翼',
    parentKey: 'body_main',
    frame: { position: [250, 0, 150], rotationDeg: [0, 0, 0] },
    params: {},
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '倾转主翼',
    role: 'main_wing',
    parentKey: 'tilt_wing_main',
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams,
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  const propulsors = addStationMountedPropulsors(context, {
    parentWingKey: 'wing_main',
    wingParams,
    count: options.propulsorCount ?? 4,
    type: 'prop',
    prefix: 'prop_tilt',
    diameter: 380,
    chordFraction: 0.25,
    above: true,
  });
  const rule: TiltRuleDraft = {
    ...DEFAULT_TILT_RULE,
    pivotLocal: [0, 0, 0],
    tiltAngleDeg: 0,
    states: [
      { name: 'hover', deg: 0 },
      { name: 'transition', deg: 45 },
      { name: 'cruise', deg: 90 },
    ],
  };
  context.relations.push({
    key: 'rel_tilt_wing',
    kind: 'tilt',
    // 成员：纯变换父级 + 其下全部被驱动成员（机翼与旋翼整体刚性旋转）
    memberKeys: ['tilt_wing_main', 'wing_main', ...propulsors.map((item) => item.key)],
    rule: rule as unknown as Record<string, unknown>,
    linkPolicy: 'instance',
  });
  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  context.notes.push(
    '倾转机翼：整组（机翼 + 其下螺旋桨）绕 rule.pivotLocal 刚性旋转；成员 params/frame 不变（07 §7.3 E3）。',
    'hover = 0°、cruise = +90°（绕 +Y，把推力轴由 +Z 转向 +X）。',
  );
}

/** 生成全倾转旋翼（M08/M09 式）：每个动力单元一个 tilt 父级 + 一条 tilt 关系。 */
function buildTiltRotor(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });
  const wingParams = wingParamsFor('main_wing', options, {
    span: options.span ?? 4000,
    rootChord: options.rootChord ?? 900,
    tipChord: options.tipChord ?? 620,
    sweepDeg: 2,
    dihedralDeg: 2,
    twistDeg: -1,
    incidenceDeg: 1,
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '主翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [200, 0, 0], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams,
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });

  const sections = resolveWingSections(wingParams);
  const halfSpan = sections[sections.length - 1]?.stationSpan ?? 0;
  const count = Math.max(1, Math.min(4, options.propulsorCount ?? 2));
  for (let index = 0; index < count; index += 1) {
    const stationMm = halfSpan * ((index + 1) / (count + 1));
    const mount: WingStationMount = {
      wingKey: 'wing_main',
      stationMm,
      chordFraction: 0.25,
      normalOffsetMm: 80,
    };
    const frame = wingStationFrame(wingParams, mount);
    const tiltKey = `tilt_rot_${index + 1}`;
    addComponent(context, {
      key: tiltKey,
      type: 'tilt',
      name: `倾转组：旋翼 ${index + 1}`,
      parentKey: 'wing_main',
      frame,
      params: {},
    });
    addComponent(context, {
      key: `rot_tilt_${index + 1}`,
      type: 'rot',
      name: `倾转旋翼 ${index + 1}`,
      parentKey: tiltKey,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: { diameter: 620, bladeCount: 2, spinDir: index % 2 === 0 ? 'ccw' : 'cw' },
      mount,
    });
    context.relations.push({
      key: `rel_tilt_rot_${index + 1}`,
      kind: 'tilt',
      memberKeys: [tiltKey, `rot_tilt_${index + 1}`],
      rule: {
        ...DEFAULT_TILT_RULE,
        tiltAngleDeg: 0,
        minDeg: 0,
        maxDeg: 90,
        states: [
          { name: 'hover', deg: 0 },
          { name: 'cruise', deg: 90 },
        ],
      } as unknown as Record<string, unknown>,
      linkPolicy: 'instance',
    });
  }
  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  context.notes.push('每个倾转动力单元一条 relation(kind:"tilt")，一次状态切换 = 一个事务（07 AC-04）。');
}

/** 生成鸭式三翼面（M15 式）。 */
function buildCanardTriplane(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });
  addComponent(context, {
    key: 'wing_canard',
    type: 'wing',
    name: '鸭翼',
    role: 'canard',
    parentKey: 'body_main',
    frame: { position: [fuselage * 0.28, 0, 120], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: wingParamsFor('canard', options, { airfoilId: options.airfoilId ?? '' }),
    wingStyle: { role: 'canard', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '主翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [-fuselage * 0.05, 0, 0], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: wingParamsFor('main_wing', options, {
      span: options.span ?? 4200,
      rootChord: options.rootChord ?? 1100,
      tipChord: options.tipChord ?? 700,
    }),
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addComponent(context, {
    key: 'tail_h',
    type: 'wing',
    name: '平尾',
    role: 'h_tail',
    parentKey: 'body_main',
    frame: { position: [-fuselage * 0.44, 0, 60], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: wingParamsFor('h_tail', options, { airfoilId: options.airfoilId ?? '' }),
    wingStyle: { role: 'h_tail', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addComponent(context, {
    key: 'tail_v',
    type: 'wing',
    name: '垂尾',
    role: 'v_tail',
    parentKey: 'body_main',
    frame: { position: [-fuselage * 0.44, 0, 60], rotationDeg: [90, 0, 0] },
    params: {},
    wingParams: wingParamsFor('v_tail', options, { airfoilId: options.airfoilId ?? '' }),
    wingStyle: { role: 'v_tail', capRoot: 'flat', capTip: 'flat', airfoilInvert: true },
  });
  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  addMirror(context, 'rel_mirror_canard', ['wing_canard']);
  context.notes.push('鸭翼用 role="canard"，与主翼共用同一套翼面几何（07 AC-07）。');
}

/** 生成盒式翼（M14 式）：上下两片翼 + 连接臂 + 镜像。 */
function buildBoxWing(context: BuildContext, options: LayoutPresetOptions): void {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselage },
  });
  const common = {
    span: options.span ?? 3000,
    rootChord: options.rootChord ?? 900,
    tipChord: options.tipChord ?? 700,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
  };
  addComponent(context, {
    key: 'wing_upper',
    type: 'wing',
    name: '上翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [0, 0, 420], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: wingParamsFor('main_wing', options, { ...common, airfoilId: options.airfoilId ?? '' }),
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addComponent(context, {
    key: 'wing_lower',
    type: 'wing',
    name: '下翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [0, 0, -120], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: wingParamsFor('main_wing', options, { ...common, airfoilId: options.airfoilId ?? '' }),
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  // 连接件借 arm 类型（07 §6.4 盒式翼）
  for (let index = 0; index < 2; index += 1) {
    const y = (options.span ?? 3000) * (0.35 + 0.3 * index);
    addComponent(context, {
      key: `arm_joint_${index + 1}`,
      type: 'arm',
      name: `翼端连接件 ${index + 1}`,
      parentKey: 'body_main',
      frame: { position: [0, y, 150], rotationDeg: [0, 0, 0] },
      params: { root: [0, 0, -270], tip: [0, 0, 270], diameter: 60 },
    });
  }
  addMirror(context, 'rel_mirror_wing_upper', ['wing_upper']);
  addMirror(context, 'rel_mirror_wing_lower', ['wing_lower']);
  context.notes.push('盒式翼的上下两片都是独立 wing 部件；连接件借 arm 类型，不新增几何类型。');
}

/** 生成飞翼（M05/M06 式）：只有一片大弦比机翼，无尾翼。 */
function buildFlyingWing(context: BuildContext, options: LayoutPresetOptions): void {
  addComponent(context, {
    key: 'body_main',
    type: 'body',
    name: '中央体（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: options.fuselageLength ?? 2200 },
  });
  addComponent(context, {
    key: 'wing_main',
    type: 'wing',
    name: '飞翼',
    role: 'main_wing',
    parentKey: 'body_main',
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: {},
    wingParams: wingParamsFor('main_wing', options, {
      span: options.span ?? 5000,
      rootChord: options.rootChord ?? 2400,
      tipChord: options.tipChord ?? 600,
      sweepDeg: 22,
      dihedralDeg: 2,
      twistDeg: -2,
      incidenceDeg: 0,
    }),
    wingStyle: { role: 'main_wing', capRoot: 'flat', capTip: 'flat', mirrored: true },
  });
  addMirror(context, 'rel_mirror_wing', ['wing_main']);
  context.notes.push('飞翼不含 h_tail/v_tail；俯仰配平不在首版几何范围（07 §1.3）。');
}

/** 生成双垂尾布局：主翼 + 平尾 + 左右两片垂尾。 */
function buildTwinFin(context: BuildContext, options: LayoutPresetOptions): void {
  buildConventional(context, options);
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  const vTailParams = wingParamsFor('v_tail', options, { airfoilId: options.airfoilId ?? '' });
  // 把一个垂尾变成"双垂尾"：左右各一片，避开中线
  const existing = context.components.find((item) => item.key === 'tail_v');
  if (existing) {
    existing.frame = { position: [-fuselage * 0.44, 420, 60], rotationDeg: [90, 0, 0] };
  }
  addComponent(context, {
    key: 'tail_v_right',
    type: 'wing',
    name: '右垂尾',
    role: 'v_tail',
    parentKey: 'body_main',
    frame: { position: [-fuselage * 0.44, -420, 60], rotationDeg: [90, 0, 0] },
    params: {},
    wingParams: vTailParams,
    wingStyle: { role: 'v_tail', capRoot: 'flat', capTip: 'flat', airfoilInvert: true },
  });
  context.notes.push('双垂尾 = 两片独立 v_tail，不用特殊类型（07 §6.5）。');
}

/** 生成 T 尾布局：平尾抬高到垂尾顶部。 */
function buildTTail(context: BuildContext, options: LayoutPresetOptions): void {
  buildConventional(context, options);
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  const hTail = context.components.find((item) => item.key === 'tail_h');
  const vTail = context.components.find((item) => item.key === 'tail_v');
  const finSpan = vTail?.wingParams?.wingMode === 'template' ? vTail.wingParams.span : 900;
  if (hTail) {
    hTail.frame = { position: [-fuselage * 0.44, 0, 60 + finSpan], rotationDeg: [0, 0, 0] };
  }
  context.notes.push('T 尾 = 平尾抬高到垂尾梢部（仅位置关系，无额外几何类型）。');
}

/**
 * 生成复合布局草稿。
 * 所有预设共用同一份文档结构（01 §5.1.3），纯多旋翼只是"没有 wing/tilt 的文档"。
 */
export function compositeLayoutPreset(
  id: CompositeLayoutPresetId,
  options: LayoutPresetOptions = {},
): CompositeLayoutDraft {
  const context: BuildContext = { components: [], relations: [], notes: [] };
  switch (id) {
    case 'conventional':
      buildConventional(context, options);
      break;
    case 'distributed_propulsion':
      buildDistributedPropulsion(context, options);
      break;
    case 'lift_cruise':
      buildLiftCruise(context, options);
      break;
    case 'tilt_wing':
      buildTiltWing(context, options);
      break;
    case 'tilt_rotor':
      buildTiltRotor(context, options);
      break;
    case 'canard_triplane':
      buildCanardTriplane(context, options);
      break;
    case 'box_wing':
      buildBoxWing(context, options);
      break;
    case 'flying_wing':
      buildFlyingWing(context, options);
      break;
    case 'twin_fin':
      buildTwinFin(context, options);
      break;
    case 't_tail':
      buildTTail(context, options);
      break;
    default: {
      const exhaustive: never = id;
      throw new Error(`未知的复合布局预设：${String(exhaustive)}`);
    }
  }

  return {
    name: options.name ?? id,
    units: { length: 'mm', angle: 'deg' },
    axes: { forward: '+X', right: '+Y', up: '+Z', eulerOrder: 'Rz*Ry*Rx' },
    components: context.components,
    relations: context.relations,
    notes: [...context.notes, '倾转状态只在导出时烘焙到当前角度；设计文档只存设计姿态（01 §5.6.4）。'],
    disclaimer: COMPOSITE_LAYOUT_DISCLAIMER,
  };
}

/** 全部复合布局预设 id。 */
export const COMPOSITE_LAYOUT_PRESETS: readonly CompositeLayoutPresetId[] = [
  'conventional',
  'distributed_propulsion',
  'lift_cruise',
  'tilt_wing',
  'tilt_rotor',
  'canard_triplane',
  'box_wing',
  'flying_wing',
  'twin_fin',
  't_tail',
];

/** 便捷：取某部件（找不到返回 `undefined`）。 */
export function findComponent(
  layout: CompositeLayoutDraft,
  key: string,
): CompositeComponentDraft | undefined {
  return layout.components.find((item) => item.key === key);
}

/** 布局内的翼面部件。 */
export function wingComponents(layout: CompositeLayoutDraft): CompositeComponentDraft[] {
  return layout.components.filter((item) => item.type === 'wing' && item.wingParams !== undefined);
}

/** 布局内的动力单元（旋翼 + 螺旋桨）。 */
export function propulsorComponents(layout: CompositeLayoutDraft): CompositeComponentDraft[] {
  return layout.components.filter((item) => item.type === 'rot' || item.type === 'prop');
}

/** 几何量汇总（只算几何，不判断性能）。 */
export interface CompositeLayoutSummary {
  componentCount: number
  wingCount: number
  rotorCount: number
  propellerCount: number
  tiltGroupCount: number
  /** 各翼面面积之和（按各自 mirrored 语义，不重复计镜像副本）。 */
  totalWingAreaGeometric: number
  /** 最大翼面总展长。 */
  maxSpanGeometric: number
  /** 桨盘面积之和（几何量）。 */
  totalRotorDiskAreaGeometric: number
  disclaimer: string
}

/** 汇总布局的几何量。 */
export function summarizeCompositeLayout(layout: CompositeLayoutDraft): CompositeLayoutSummary {
  let wingCount = 0;
  let rotorCount = 0;
  let propellerCount = 0;
  let tiltGroupCount = 0;
  let totalArea = 0;
  let maxSpan = 0;
  let diskArea = 0;

  for (const component of layout.components) {
    if (component.type === 'wing' && component.wingParams) {
      wingCount += 1;
      const mirrored = component.wingStyle?.mirrored ?? true;
      const metrics = computeWingMetrics(component.wingParams, { mirrored });
      totalArea += metrics.planformAreaGeometric;
      maxSpan = Math.max(maxSpan, metrics.spanGeometric);
    } else if (component.type === 'rot') {
      rotorCount += 1;
      const diameter = Number(component.params.diameter ?? 0);
      diskArea += Math.PI * (diameter / 2) ** 2;
    } else if (component.type === 'prop') {
      propellerCount += 1;
      const diameter = Number(component.params.diameter ?? 0);
      diskArea += Math.PI * (diameter / 2) ** 2;
    } else if (component.type === 'tilt') {
      tiltGroupCount += 1;
    }
  }

  return {
    componentCount: layout.components.length,
    wingCount,
    rotorCount,
    propellerCount,
    tiltGroupCount,
    totalWingAreaGeometric: totalArea,
    maxSpanGeometric: maxSpan,
    totalRotorDiskAreaGeometric: diskArea,
    disclaimer: COMPOSITE_LAYOUT_DISCLAIMER,
  };
}

/** 供 02/05 参考：翼面角色允许集合（01 I14：`role` 只能出现在 `type:'wing'` 上）。 */
export const WING_ROLES_REQUIRING_FRAME_ROTATION: Readonly<Record<string, [number, number, number]>> = {
  v_tail: [90, 0, 0],
};
