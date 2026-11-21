/**
 * 内置模板（`doc.init_from_template` 的唯一实现）。
 *
 * 模板只产出**合法的设计文档内容**：合规编号、正确 `paramSources`、翼面模式互斥（D16）、
 * 翼型已注册（I12）。它**不生成任何网格**——几何由 02/07 的生成器按 `params` 纯函数产出。
 *
 * 命名约定（01 §5.4）：参数键不带域前缀时属于该部件族的默认命名空间；
 * 参数名一旦对外发布就不能改（会使已有项目的 `params` 失配），新增参数用带前缀的新键。
 */
import type { Component, ComponentId, FastLDADocument, IdFactory, RelationId, Vec3 } from '@fastlda/contracts';
import { createFrame } from '@fastlda/contracts';
import { createNaca4Airfoil } from './airfoil.js';
import { nextOrderIn } from './tree.js';

/** 首版内置模板。 */
export type TemplateId = 'empty' | 'quad_x_v1' | 'fixed_wing_v1' | 'compound_v1';

/** 全部模板（界面"新建"下拉的来源）。 */
export const TEMPLATE_IDS: readonly TemplateId[] = Object.freeze([
  'empty',
  'quad_x_v1',
  'fixed_wing_v1',
  'compound_v1'
]) as readonly TemplateId[];

/** 模板元信息（名称与一句话说明，供界面与 AI 引用）。 */
export interface TemplateInfo {
  id: TemplateId;
  name: string;
  description: string;
}

/** 模板清单。 */
export const TEMPLATE_INFOS: readonly TemplateInfo[] = Object.freeze([
  { id: 'empty', name: '空白设计', description: '只有整机坐标系，不含任何部件' },
  { id: 'quad_x_v1', name: '四旋翼（X 型）', description: '1 机身 + 4 机臂 + 4 旋翼' },
  { id: 'fixed_wing_v1', name: '常规固定翼', description: '1 机身 + 主翼 + 平尾 + 垂尾' },
  {
    id: 'compound_v1',
    name: '复合布局（倾转四旋翼）',
    description: '机身 + 主翼 + 平尾 + 垂尾 + 2 个倾转组（各带机臂与旋翼），倾转组左右对称'
  }
]) as readonly TemplateInfo[];

/** 模板构建的注入端口。 */
export interface TemplateContext {
  idFactory: IdFactory;
  /** 覆盖 `meta.name`（省略则保留原值）。 */
  name?: string;
  /** 默认翼型 id（省略则模板内部注册一个 NACA 4412）。 */
  airfoilId?: string;
}

/** 默认生成的翼型 id 前缀（与模板内注册的 id 一致）。 */
const TEMPLATE_AIRFOIL_PREFIX = 'af';

/** 机型常量：四旋翼的机臂长度（mm）与桨径（mm）。 */
export const QUAD_X_ARM_LENGTH_MM = 360;
export const QUAD_X_PROP_DIAMETER_MM = 320;

/** 内置模板会写进 `meta.description` 的一句话。 */
function descriptionOf(templateId: TemplateId): string {
  const info = TEMPLATE_INFOS.find((item) => item.id === templateId);
  return info?.description ?? '';
}

/** 把一个部件放进文档（自动分配 `order` 并维护 `rootOrder`）。 */
export function insertComponent(draft: FastLDADocument, component: Component): ComponentId {
  draft.components[component.id] = component;
  if (component.parentId === null && !draft.rootOrder.includes(component.id)) {
    draft.rootOrder.push(component.id);
  }
  return component.id;
}

interface ComponentSeed {
  type: Component['type'];
  parentId: ComponentId | null;
  name: string;
  position: Vec3;
  rotationDeg?: Vec3;
  params: Record<string, unknown>;
  geometry?: Component['geometry'];
  role?: Component['role'];
  tags?: string[];
  mount?: Component['mount'];
}

/** 按 seed 创建一个部件并插入文档。 */
function createComponent(draft: FastLDADocument, ctx: TemplateContext, seed: ComponentSeed): ComponentId {
  const id = ctx.idFactory(seed.type);
  const paramSources: Component['paramSources'] = {};
  for (const key of Object.keys(seed.params)) paramSources[key] = { kind: 'default' };
  const component: Component = {
    id,
    type: seed.type,
    name: seed.name,
    parentId: seed.parentId,
    order: nextOrderIn(draft, seed.parentId),
    frame: createFrame(seed.position, seed.rotationDeg ?? [0, 0, 0]),
    params: seed.params,
    paramSources
  };
  if (seed.role !== undefined) component.role = seed.role;
  if (seed.geometry !== undefined) component.geometry = seed.geometry;
  if (seed.tags !== undefined) component.tags = [...seed.tags];
  if (seed.mount !== undefined) component.mount = seed.mount;
  insertComponent(draft, component);
  return id;
}

/** 注册默认翼型（若模板需要翼面）。返回可用的 `airfoilId`。 */
function ensureTemplateAirfoil(draft: FastLDADocument, ctx: TemplateContext): string {
  if (ctx.airfoilId !== undefined) {
    if (draft.airfoils[ctx.airfoilId] !== undefined) return ctx.airfoilId;
  }
  for (const id of Object.keys(draft.airfoils)) {
    const existing = draft.airfoils[id];
    if (existing !== undefined) return existing.id;
  }
  const id = ctx.idFactory(TEMPLATE_AIRFOIL_PREFIX);
  draft.airfoils[id] = createNaca4Airfoil({
    id,
    name: 'NACA 4412（内置）',
    params: { m: 0.04, p: 0.4, t: 0.12 }
  });
  return id;
}

/** 四旋翼 X 型布局的机臂角度（度，从 +X 起算，逆时针）。 */
const QUAD_X_ANGLES_DEG = [45, 135, 225, 315] as const;

/** 四旋翼机臂命名（与角度一一对应）。 */
const QUAD_X_ARM_NAMES = ['前右', '后右', '后左', '前左'] as const;

/**
 * 应用模板到一份**空文档**（`doc.init_from_template` 在事务内调用它）。
 *
 * 只允许在空文档上执行（由命令层校验 `E_INVARIANT`），避免"模板覆盖用户设计"。
 */
export function applyTemplate(
  draft: FastLDADocument,
  templateId: TemplateId,
  ctx: TemplateContext
): void {
  if (ctx.name !== undefined && ctx.name.length > 0) {
    draft.meta.name = ctx.name;
  }
  if (templateId === 'empty') return;

  const bodyId = createComponent(draft, ctx, {
    type: 'body',
    parentId: null,
    name: '机身',
    position: [0, 0, 40],
    params: { length: 220, width: 90, height: 60 },
    geometry: { templateId: 'std.body.capsule', generatorVersion: '1' },
    tags: ['structure']
  });

  if (templateId === 'quad_x_v1') {
    buildQuadArms(draft, ctx, bodyId, 'rotor');
    draft.meta.description = descriptionOf(templateId);
    return;
  }

  const airfoilId = ensureTemplateAirfoil(draft, ctx);

  if (templateId === 'fixed_wing_v1') {
    buildFixedWing(draft, ctx, bodyId, airfoilId, { withTiltedRotors: false });
    draft.meta.description = descriptionOf(templateId);
    return;
  }

  // compound_v1：固定翼 + 左右倾转组（镜像关系）
  buildFixedWing(draft, ctx, bodyId, airfoilId, { withTiltedRotors: true });
  draft.meta.description = descriptionOf(templateId);
}

/** 在机身下建四支机臂 + 四个旋翼（X 型）。返回旋翼 id 列表。 */
function buildQuadArms(
  draft: FastLDADocument,
  ctx: TemplateContext,
  bodyId: ComponentId,
  kind: 'rotor' | 'tilted'
): ComponentId[] {
  const rotorIds: ComponentId[] = [];
  QUAD_X_ANGLES_DEG.forEach((angleDeg, index) => {
    const rad = (angleDeg * Math.PI) / 180;
    const armLength = QUAD_X_ARM_LENGTH_MM;
    const armName = QUAD_X_ARM_NAMES[index] ?? `机臂${index + 1}`;
    const parentId = kind === 'tilted' ? createTiltGroup(draft, ctx, bodyId, angleDeg, armName) : bodyId;
    // 非倾转布局：机臂中心按角度落在机身四周（父级没有旋转，必须自己摆位）；
    // 倾转布局：父级（tilt 组）已带角度，机臂只需沿自身 +X 摆到半长处。
    const armCenter: Vec3 = kind === 'tilted'
      ? [armLength / 2, 0, 0]
      : [
          Math.cos((angleDeg * Math.PI) / 180) * (armLength / 2),
          Math.sin((angleDeg * Math.PI) / 180) * (armLength / 2),
          0
        ];
    const armId = createComponent(draft, ctx, {
      type: 'arm',
      parentId,
      name: `${armName}机臂`,
      position: armCenter,
      rotationDeg: kind === 'tilted' ? [0, 0, 0] : [0, 0, angleDeg],
      params: {
        root: [0, 0, 0],
        tip: [armLength, 0, 0],
        section: 'round',
        diameter: 16,
        taper: 0.85
      },
      geometry: { templateId: 'std.arm.tube', generatorVersion: '1' }
    });
    const rotorId = createComponent(draft, ctx, {
      type: 'rot',
      parentId: armId,
      name: `${armName}旋翼`,
      position: [armLength / 2, 0, 14],
      params: {
        diameter: QUAD_X_PROP_DIAMETER_MM,
        bladeCount: 2,
        spinDir: index % 2 === 0 ? 'ccw' : 'cw',
        display: 'blades'
      },
      geometry: { templateId: 'std.rotor.paddle', generatorVersion: '1' },
      tags: ['lift'],
      mount: { parentAnchor: 'tip', ownAnchor: 'hub_center', mode: 'free' }
    });
    rotorIds.push(rotorId);
  });
  return rotorIds;
}

/** 倾转组：只提供变换的父级，默认不产生几何（`type:'tilt'`）。 */
function createTiltGroup(
  draft: FastLDADocument,
  ctx: TemplateContext,
  bodyId: ComponentId,
  angleDeg: number,
  armName: string
): ComponentId {
  return createComponent(draft, ctx, {
    type: 'tilt',
    parentId: bodyId,
    name: `${armName}倾转组`,
    position: [0, 0, 0],
    rotationDeg: [0, 0, angleDeg],
    params: {},
    tags: ['tilt']
  });
}

/** 机身 + 主翼 + 平尾 + 垂尾（可选：左右倾转旋翼）。 */
function buildFixedWing(
  draft: FastLDADocument,
  ctx: TemplateContext,
  bodyId: ComponentId,
  airfoilId: string,
  options: { withTiltedRotors: boolean }
): void {
  createComponent(draft, ctx, {
    type: 'wing',
    parentId: bodyId,
    name: '主翼',
    role: 'main_wing',
    position: [60, 0, -10],
    params: {
      wingMode: 'template',
      span: 1200,
      rootChord: 260,
      tipChord: 180,
      sweepDeg: 5,
      dihedralDeg: 3,
      twistDeg: -1,
      incidenceDeg: 2,
      airfoilId
    },
    geometry: { templateId: 'std.wing.tapered', generatorVersion: '1' },
    tags: ['lift']
  });

  createComponent(draft, ctx, {
    type: 'wing',
    parentId: bodyId,
    name: '平尾',
    role: 'h_tail',
    position: [-360, 0, 10],
    params: {
      wingMode: 'template',
      span: 420,
      rootChord: 150,
      tipChord: 110,
      sweepDeg: 8,
      dihedralDeg: 0,
      twistDeg: 0,
      incidenceDeg: 0,
      airfoilId
    },
    geometry: { templateId: 'std.wing.tapered', generatorVersion: '1' },
    tags: ['control']
  });

  createComponent(draft, ctx, {
    type: 'wing',
    parentId: bodyId,
    name: '垂尾',
    role: 'v_tail',
    position: [-380, 0, 40],
    rotationDeg: [90, 0, 0],
    params: {
      wingMode: 'template',
      span: 260,
      rootChord: 170,
      tipChord: 110,
      sweepDeg: 12,
      dihedralDeg: 0,
      twistDeg: 0,
      incidenceDeg: 0,
      airfoilId
    },
    geometry: { templateId: 'std.wing.tapered', generatorVersion: '1' },
    tags: ['control']
  });

  if (!options.withTiltedRotors) return;

  // 复合布局：左右两个倾转组 + 机臂 + 旋翼，并建立 mirror 关系（规则保存，不展开副本）
  const leftTilt = createComponent(draft, ctx, {
    type: 'tilt',
    parentId: bodyId,
    name: '左倾转组',
    position: [0, 520, -10],
    params: {},
    tags: ['tilt']
  });
  const rightTilt = createComponent(draft, ctx, {
    type: 'tilt',
    parentId: bodyId,
    name: '右倾转组',
    position: [0, -520, -10],
    params: {},
    tags: ['tilt']
  });

  for (const [tiltId, label] of [
    [leftTilt, '左'],
    [rightTilt, '右']
  ] as const) {
    const armId = createComponent(draft, ctx, {
      type: 'arm',
      parentId: tiltId,
      name: `${label}短舱`,
      position: [0, 0, 0],
      params: { root: [0, 0, 0], tip: [180, 0, 0], section: 'round', diameter: 90, taper: 1 },
      geometry: { templateId: 'std.arm.tube', generatorVersion: '1' }
    });
    createComponent(draft, ctx, {
      type: 'rot',
      parentId: armId,
      name: `${label}倾转旋翼`,
      position: [180, 0, 120],
      params: { diameter: 620, bladeCount: 3, spinDir: label === '左' ? 'ccw' : 'cw', display: 'blades' },
      geometry: { templateId: 'std.rotor.paddle', generatorVersion: '1' },
      tags: ['lift', 'cruise'],
      mount: { parentAnchor: 'tip', ownAnchor: 'hub_center', mode: 'free' }
    });
  }

  const relationId: RelationId = ctx.idFactory('rel');
  draft.relations[relationId] = {
    id: relationId,
    kind: 'mirror',
    memberIds: [leftTilt, rightTilt],
    rule: { plane: 'yz' },
    linkPolicy: 'instance',
    plane: 'yz'
  };
}
