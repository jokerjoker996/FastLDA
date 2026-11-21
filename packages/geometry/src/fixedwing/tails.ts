/**
 * 尾翼配置（07 §6.5）：平尾 / 垂尾 / T 尾 / 双垂尾 / V 尾 / 无尾
 * ---------------------------------------------------------------------------
 * 设计原则（与 07 §4.1 第 1 条、01 §5.6.4 第 1 条一致）：
 * **不新增尾翼类型、不写第二套几何代码**——平尾/垂尾/鸭翼/小翼/撑杆统一为
 * `type:'wing'` + `role`；垂尾靠 `frame.rotationDeg=[90,0,0]` 把展向轴 +Y 转到 +Z，
 * 双垂尾 = 两片 v_tail，V 尾 = 一片带上反的 h_tail + YZ 镜像。
 *
 * 输出的仍是**草稿**（本地 `key`），由内核翻译成 `component.create` / `relation.upsert`。
 */

import { createWingTemplate } from '../wing/presets';
import type { WingTemplateParams } from '../wing/types';
import { COMPOSITE_LAYOUT_DISCLAIMER } from './types';
import type { CompositeComponentDraft, CompositeLayoutDraft, LayoutRelationDraft } from './types';

/** 尾翼配置 id。 */
export type TailConfigurationId = 'conventional' | 't_tail' | 'twin_fin' | 'v_tail' | 'tailless';

/** 构造选项。 */
export interface TailConfigurationOptions {
  /** 尾翼挂载的父级 key（默认 `body_main`）。 */
  parentKey?: string;
  airfoilId?: string;
  /** 机身占位长度，用于把尾翼放到机尾；只影响 `position.x`。 */
  fuselageLength?: number;
  /** 垂尾高度 = 垂尾 wing 的半展长（mm），缺省用角色默认值。 */
  finSpanMm?: number;
  /** V 尾上反角（度，正 = 展向外端上抬），默认 35。 */
  vTailDihedralDeg?: number;
  /** 是否生成 YZ 镜像关系（默认 true，与 01 D8 一致：不展开左右副本）。 */
  mirrored?: boolean;
}

/** 尾翼配置结果：部件 + 关系 + 说明。 */
export interface TailConfigurationResult {
  id: TailConfigurationId
  label: string
  description: string
  components: CompositeComponentDraft[]
  relations: LayoutRelationDraft[]
  notes: string[]
}

const DEFAULT_FUSELAGE_LENGTH = 4200;
const DEFAULT_FIN_SPAN = 900;
const DEFAULT_V_TAIL_DIHEDRAL = 35;

const TAIL_TEXT: Record<TailConfigurationId, { label: string; description: string }> = {
  conventional: { label: '常规尾翼', description: '一片平尾 + 一片垂尾（各自可选镜像）' },
  t_tail: { label: 'T 尾', description: '平尾抬高到垂尾梢部' },
  twin_fin: { label: '双垂尾', description: '一片平尾 + 左右两片垂尾' },
  v_tail: { label: 'V 尾', description: '一片带上反的翼面 + YZ 镜像，兼作平尾与垂尾' },
  tailless: { label: '无尾（飞翼）', description: '不生成尾翼部件；俯仰配平不在首版几何范围' },
};

/** 平尾参数（模板模式；角色默认值 + 可选翼型）。 */
function horizontalTailParams(options: TailConfigurationOptions): WingTemplateParams {
  return createWingTemplate('h_tail', { airfoilId: options.airfoilId ?? '' });
}

/** 垂尾参数。 */
function verticalTailParams(options: TailConfigurationOptions): WingTemplateParams {
  const overrides: Partial<WingTemplateParams> = { airfoilId: options.airfoilId ?? '' };
  if (typeof options.finSpanMm === 'number' && options.finSpanMm > 0) {
    overrides.span = options.finSpanMm;
  }
  return createWingTemplate('v_tail', overrides);
}

/** 机尾站位（机身坐标下）。 */
function tailStationX(options: TailConfigurationOptions): number {
  const fuselage = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  return -fuselage * 0.44;
}

function mirrorRelation(key: string, memberKeys: string[]): LayoutRelationDraft {
  return { key, kind: 'mirror', memberKeys, rule: { plane: 'yz' }, linkPolicy: 'instance' };
}

/**
 * 生成某种尾翼配置的部件草稿。
 * @param id 配置 id
 * @param options 选项
 */
export function tailConfigurationDrafts(
  id: TailConfigurationId,
  options: TailConfigurationOptions = {},
): TailConfigurationResult {
  const parentKey = options.parentKey ?? 'body_main';
  const airfoilId = options.airfoilId ?? '';
  const x = tailStationX(options);
  const components: CompositeComponentDraft[] = [];
  const relations: LayoutRelationDraft[] = [];
  const notes: string[] = [];
  const mirrored = options.mirrored !== false;

  const addHorizontalTail = (position: [number, number, number], key = 'tail_h', name = '平尾'): void => {
    components.push({
      key,
      type: 'wing',
      name,
      role: 'h_tail',
      parentKey,
      frame: { position, rotationDeg: [0, 0, 0] },
      params: {},
      wingParams: horizontalTailParams(options),
      wingStyle: { role: 'h_tail', capRoot: 'flat', capTip: 'flat', mirrored },
    });
    if (mirrored) relations.push(mirrorRelation(`rel_mirror_${key}`, [key]));
  };

  const addVerticalTail = (
    position: [number, number, number],
    key = 'tail_v',
    name = '垂尾',
  ): void => {
    components.push({
      key,
      type: 'wing',
      name,
      role: 'v_tail',
      parentKey,
      // 展向 +Y → +Z：绕 X 轴 90°（右手定则）
      frame: { position, rotationDeg: [90, 0, 0] },
      params: {},
      wingParams: verticalTailParams(options),
      // 垂尾厚度方向朝 −Y，需要朝 +Y 时置 airfoilInvert
      wingStyle: { role: 'v_tail', capRoot: 'flat', capTip: 'flat', airfoilInvert: true },
    });
  };

  const finSpan =
    typeof options.finSpanMm === 'number' && options.finSpanMm > 0 ? options.finSpanMm : DEFAULT_FIN_SPAN;

  switch (id) {
    case 'conventional':
      addHorizontalTail([x, 0, 60]);
      addVerticalTail([x, 0, 60]);
      notes.push('常规尾翼：平尾由 YZ 镜像生成，垂尾单独一片（01 D8：镜像不展开副本）。');
      break;
    case 't_tail':
      addVerticalTail([x, 0, 60]);
      // T 尾：平尾抬到垂尾梢部
      addHorizontalTail([x, 0, 60 + finSpan], 'tail_h', 'T 尾平尾');
      notes.push('T 尾：只改平尾的安装高度，不引入新几何类型。');
      break;
    case 'twin_fin': {
      const finOffset = 420;
      addHorizontalTail([x, 0, 60]);
      addVerticalTail([x, finOffset, 60], 'tail_v_right', '右垂尾');
      addVerticalTail([x, -finOffset, 60], 'tail_v_left', '左垂尾');
      notes.push('双垂尾：两片独立 v_tail，避开机身中线；不用特殊类型。');
      break;
    }
    case 'v_tail': {
      const dihedral = options.vTailDihedralDeg ?? DEFAULT_V_TAIL_DIHEDRAL;
      components.push({
        key: 'tail_v',
        type: 'wing',
        name: 'V 尾',
        role: 'h_tail',
        parentKey,
        frame: { position: [x, 0, 60], rotationDeg: [0, 0, 0] },
        params: {},
        wingParams: createWingTemplate('h_tail', {
          airfoilId,
          dihedralDeg: dihedral,
          span: options.finSpanMm ?? 900,
        }),
        wingStyle: { role: 'h_tail', capRoot: 'flat', capTip: 'flat', mirrored },
      });
      if (mirrored) relations.push(mirrorRelation('rel_mirror_tail_v', ['tail_v']));
      notes.push(
        `V 尾 = 一片上反 ${dihedral}° 的翼面 + YZ 镜像（一片兼作平尾与垂尾），不用特殊类型。`,
      );
      break;
    }
    case 'tailless':
      notes.push('无尾布局：不生成 tail 部件；配平与操纵面不在首版几何范围（07 §1.3）。');
      break;
    default: {
      const exhaustive: never = id;
      throw new Error(`未知的尾翼配置：${String(exhaustive)}`);
    }
  }

  return {
    id,
    label: TAIL_TEXT[id].label,
    description: TAIL_TEXT[id].description,
    components,
    relations,
    notes,
  };
}

/** 全部尾翼配置 id（顺序即界面展示顺序）。 */
export const TAIL_CONFIGURATIONS: readonly TailConfigurationId[] = [
  'conventional',
  't_tail',
  'twin_fin',
  'v_tail',
  'tailless',
];

/**
 * 便捷：把某尾翼配置装进一份最小布局草稿（含机身占位），便于直接校验/预览。
 * 正式文档由内核按 `componentType` 分配 id，这里只产出草稿。
 */
export function tailConfigurationLayout(
  id: TailConfigurationId,
  options: TailConfigurationOptions = {},
): CompositeLayoutDraft {
  const fuselageLength = options.fuselageLength ?? DEFAULT_FUSELAGE_LENGTH;
  const tails = tailConfigurationDrafts(id, options);
  const body: CompositeComponentDraft = {
    key: options.parentKey ?? 'body_main',
    type: 'body',
    name: '机身（占位）',
    parentKey: null,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: { length: fuselageLength },
  };
  return {
    name: `tail_${id}`,
    units: { length: 'mm', angle: 'deg' },
    axes: { forward: '+X', right: '+Y', up: '+Z', eulerOrder: 'Rz*Ry*Rx' },
    components: [body, ...tails.components],
    relations: tails.relations,
    notes: tails.notes,
    disclaimer: COMPOSITE_LAYOUT_DISCLAIMER,
  };
}
