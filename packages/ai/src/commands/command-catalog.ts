/**
 * 命令注册表摘要（01 §6.2 的闭合集合）—— AI 侧的**白名单唯一真相**
 *
 * 为什么 AI 侧要有一份：`packages/ai` 必须能在**不 import `@fastlda/core`** 的情况下，
 * 在计划提交给内核之前就把非法命令挡下来（04 §4.4 阶段 C 第 1、5 步）。
 * 这里只记录"结构事实"（有哪些键、引用哪个字段、哪些字段是尺寸、AI 默认是否允许），
 * **不复制** payload 的 zod schema —— 深度校验的权威在内核，AI 做的是预检。
 *
 * 三条硬规则（01 §5.6.1 答复 1；04 §5.1 命名空间红线）：
 * 1. 命令 `type` 只能是下表 28 个核心注册键之一；
 * 2. `design.*` / `parts.*` 是**工具名**，出现在命令 `type` 里一律 `E_UNKNOWN_COMMAND`；
 * 3. `previewId` 不是命令字段；`id` / `transactionId` / `createdAtMs` 由 `CommandBus` 补齐。
 */

import type { ToolPermission } from '../types'

/**
 * 核心注册表当前共 28 个键；按域与既有报告表顺序组织，便于人工对表。
 */
export const COMMAND_KEYS_V1 = [
  'doc.init_from_template',
  'doc.import_candidate',
  'component.create',
  'component.update_derived',
  'component.delete',
  'component.reparent',
  'component.set_frame',
  'component.set_param',
  'component.set_params',
  'component.rename',
  'component.clone',
  'component.mirror',
  'component.array',
  'component.coaxial',
  'component.set_mount',
  'relation.upsert',
  'relation.update_rule',
  'relation.remove',
  'link.upsert',
  'link.remove',
  'asset.register',
  'asset.replace_component_asset',
  'wing.set_mode',
  'wing.add_section',
  'wing.update_section',
  'wing.remove_section',
  'wing.set_sections',
  'airfoil.register',
  'airfoil.replace',
] as const

export type CommandKey = (typeof COMMAND_KEYS_V1)[number]

/** 工具命名空间：出现即非法命令名（01 AC-32 / 04 A26） */
export const TOOL_NAMESPACE_PREFIXES = ['design.', 'parts.'] as const

/** 尺寸类参数名（小写比较）：这些键的值必须 > 0（01 不变量 I5 / 04 A13） */
export const POSITIVE_PARAM_NAMES: readonly string[] = [
  'diameter',
  'innerdiameter',
  'outerdiameter',
  'rootdiameter',
  'tipdiameter',
  'length',
  'span',
  'chord',
  'rootchord',
  'tipchord',
  'height',
  'thickness',
  'wallthickness',
  'tipclearance',
  'lipradius',
  'radiusmm',
  'spacingmm',
  'stationspan',
  'taper',
  'bladecount',
  'count',
]

export interface RefFieldSpec {
  /** payload 内的字段名 */
  field: string
  /** true = 值是 id 数组；false = 值是单个 id */
  many: boolean
}

export interface ParamKeySpec {
  /** payload 内的字段名（值是参数名） */
  field: string
  many: boolean
}

/** 一条命令的**结构摘要**（不是 payload schema 的替代品） */
export interface CommandSpecSummary {
  type: CommandKey
  /** payload 必填顶层字段 */
  requires: string[]
  /** 引用部件的字段 */
  componentRefs: RefFieldSpec[]
  /** 引用布局关系的字段 */
  relationRefs: RefFieldSpec[]
  /** 引用参数链接的字段 */
  linkRefs: RefFieldSpec[]
  /** 引用参数名的字段（用于范围/正数校验） */
  paramKeys: ParamKeySpec[]
  /** payload 内直属的尺寸字段（值必须 > 0） */
  positiveFields: string[]
  /** 是否需要用户显式开启（W3 / P1） */
  aiDefaultAllowed: boolean
  permission: ToolPermission
  /** 给模型看的英文一句话（进 system prompt 的命令清单） */
  summary: string
}

const SPECS: CommandSpecSummary[] = [
  {
    type: 'doc.init_from_template',
    requires: ['templateId'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W3',
    summary: '初始化整机模板（AI 默认不触发）',
  },
  {
    type: 'doc.import_candidate',
    requires: ['candidate', 'sourceFormat', 'contentHash', 'schemaHash'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W3',
    summary: '从严格树或编译后 LLM 候选创建新设计（AI 默认禁止，需用户确认预览）',
  },
  {
    type: 'component.update_derived',
    requires: ['componentId', 'params', 'geometry', 'mesh'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W2',
    summary: '内部受控派生更新；模型必须调用 design.rebuild_fairing，不得直接提供网格',
  },
  {
    type: 'component.create',
    requires: ['type'],
    componentRefs: [{ field: 'parentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '新建部件；返回新 id（同事务内后续命令不得引用该新件，见 clientId 限制）',
  },
  {
    type: 'component.delete',
    requires: ['componentIds', 'cascade'],
    componentRefs: [{ field: 'componentIds', many: true }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: "删除部件；cascade 必须显式 'error' 或 'subtree'",
  },
  {
    type: 'component.reparent',
    requires: ['componentId', 'newParentId'],
    componentRefs: [
      { field: 'componentId', many: false },
      { field: 'newParentId', many: false },
    ],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '改父级（内核做环检测）',
  },
  {
    type: 'component.set_frame',
    requires: ['componentId', 'frame'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '改位置/朝向/等比缩放（mm、度，R = Rz·Ry·Rx）',
  },
  {
    type: 'component.set_param',
    requires: ['componentId', 'param', 'value'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [{ field: 'param', many: false }],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '改单个参数；被 link 控制的参数需 force:true 或先 link.remove',
  },
  {
    type: 'component.set_params',
    requires: ['items'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '批量改参；items[] 每项含 componentId/param/value',
  },
  {
    type: 'component.rename',
    requires: ['componentId', 'name'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '改名（不改 id）',
  },
  {
    type: 'component.clone',
    requires: ['componentIds'],
    componentRefs: [{ field: 'componentIds', many: true }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: "复制部件；relationPolicy 'keep'|'break'、linkPolicy 'instance'|'independent'",
  },
  {
    type: 'component.mirror',
    requires: ['componentId'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: "镜像复制部件；plane 默认 'yz'，linkPolicy 默认 'instance'",
  },
  {
    type: 'component.array',
    requires: ['componentId', 'count'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: ['count', 'radiusMm'],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '创建 2–24 个部件的环形阵列；radiusMm 必须大于 0',
  },
  {
    type: 'component.coaxial',
    requires: ['componentId'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '创建共轴旋翼；spacingMm 非零（可为负），alternateSpin 默认 true',
  },
  {
    type: 'component.set_mount',
    requires: ['componentId', 'mount'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '只改安装意图（不移动几何、不改 frame）',
  },
  {
    type: 'relation.upsert',
    requires: ['kind', 'memberIds', 'rule'],
    componentRefs: [{ field: 'memberIds', many: true }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: "建布局关系；kind ∈ mirror|array|coaxial|tilt，mirror/coaxial 恰 2 个成员",
  },
  {
    type: 'relation.update_rule',
    requires: ['relationId', 'rulePatch'],
    componentRefs: [],
    relationRefs: [{ field: 'relationId', many: false }],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '改规则参数（如共轴间距）',
  },
  {
    type: 'relation.remove',
    requires: ['relationId'],
    componentRefs: [],
    relationRefs: [{ field: 'relationId', many: false }],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: "拆关系；releaseMembers 默认 'independent'",
  },
  {
    type: 'link.upsert',
    requires: ['from', 'to'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '建立参数链接（from 为 global 或 component 参数）',
  },
  {
    type: 'link.remove',
    requires: ['linkId'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [{ field: 'linkId', many: false }],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '断开链接并把当前值固化为 manual',
  },
  {
    type: 'asset.register',
    requires: ['asset'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W3',
    summary: '登记资产（必须带 license/contentHash；AI 侧 P1，需显式开启）',
  },
  {
    type: 'asset.replace_component_asset',
    requires: ['componentId', 'assetId'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W3',
    summary: '替换部件资产（与随之改变的 params 必须同一事务；AI 侧 P1）',
  },
  {
    type: 'wing.set_mode',
    requires: ['componentId', 'mode'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: "切换翼面模式 'template'|'sections'（回模板需 confirmDiscardEdits:true）",
  },
  {
    type: 'wing.add_section',
    requires: ['componentId', 'section'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: ['stationSpan'],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '加截面（template 模式下需 materialize:true）',
  },
  {
    type: 'wing.update_section',
    requires: ['componentId', 'sid', 'patch'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '改截面（用 sid 定位，不用数组下标）',
  },
  {
    type: 'wing.remove_section',
    requires: ['componentId', 'sid'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '删截面（剩余必须 ≥ 2）',
  },
  {
    type: 'wing.set_sections',
    requires: ['componentId', 'sections'],
    componentRefs: [{ field: 'componentId', many: false }],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: true,
    permission: 'W1',
    summary: '一次事务写回 2–12 个翼面截面；每项须含 stationSpan 与正数 chord',
  },
  {
    type: 'airfoil.register',
    requires: ['airfoil'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W3',
    summary: '登记翼型（必须带 source/license/contentHash；AI 侧 P1）',
  },
  {
    type: 'airfoil.replace',
    requires: ['airfoilId', 'airfoil'],
    componentRefs: [],
    relationRefs: [],
    linkRefs: [],
    paramKeys: [],
    positiveFields: [],
    aiDefaultAllowed: false,
    permission: 'W3',
    summary: '替换翼型（所有引用同一 revision 内跟随；AI 侧 P1）',
  },
]

/** 命令结构摘要表（只读、冻结） */
export const COMMAND_SPECS: readonly CommandSpecSummary[] = SPECS

const SPEC_BY_TYPE = new Map<string, CommandSpecSummary>(SPECS.map((spec) => [spec.type, spec]))

export interface CommandCatalog {
  /** 全部注册键（顺序即 01 §6.2 表序） */
  keys(): readonly string[]
  has(type: string): boolean
  get(type: string): CommandSpecSummary | null
  all(): readonly CommandSpecSummary[]
  /** 是否为工具命名空间（`design.*` / `parts.*`）——用于给出比"未知命令"更准确的错误信息 */
  isToolNamespace(type: string): boolean
}

/** 默认目录：核心注册表当前的 28 个键 */
export function createDefaultCommandCatalog(): CommandCatalog {
  return {
    keys: () => COMMAND_KEYS_V1,
    has: (type) => SPEC_BY_TYPE.has(type),
    get: (type) => SPEC_BY_TYPE.get(type) ?? null,
    all: () => COMMAND_SPECS,
    isToolNamespace: (type) =>
      TOOL_NAMESPACE_PREFIXES.some((prefix) => type.startsWith(prefix)),
  }
}

/** 参数名是否为尺寸类（值必须 > 0）。大小写不敏感，兼容 `inner_diameter` 写法 */
export function isPositiveParamName(param: string): boolean {
  const normalized = param.trim().toLowerCase().replace(/[_-]/g, '')
  return POSITIVE_PARAM_NAMES.includes(normalized)
}

/** 参数名是否属于"只允许等比缩放"以外的逐轴尺寸（保留给后续扩展；首版仅用于提示） */
export function isFrameScaleField(field: string): boolean {
  return field === 'scale'
}
