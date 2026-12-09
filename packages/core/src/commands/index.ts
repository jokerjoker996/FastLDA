/**
 * 命令注册表（01 §6.2）：首版**闭合集合**（R9：新增必须先加 schema + 测试 + 影响面声明）。
 *
 * 命名空间 `<域>.<动作>`：`doc.*` / `component.*` / `relation.*` / `link.*` / `asset.*` /
 * `wing.*` / `airfoil.*`。`design.*` 是 **AI 工具名**，出现在命令里一律 `E_UNKNOWN_COMMAND`。
 *
 * 表里共 23 个 `type`，对应报告 20 行（第 13/14/20 行各含两条命令：upsert/remove、register/replace）。
 */
import type { CommandSpec } from './spec.js';
import { FastLDAError } from '@fastlda/contracts';
import { docInitFromTemplate } from './doc.js';
import { candidateImport } from './candidate.js';
import {
  componentClone,
  componentCreate,
  componentDelete,
  componentRename,
  componentReparent,
  componentSetFrame,
  componentSetMount,
  componentSetParam,
  componentSetParams,
  componentUpdateDerived
} from './component.js';
import { relationRemove, relationUpdateRule, relationUpsert } from './relation.js';
import { componentArray, componentCoaxial, componentMirror } from './operations.js';
import { linkRemove, linkUpsert } from './link.js';
import { assetRegister, assetReplaceComponentAsset } from './asset.js';
import {
  wingAddSection,
  wingRemoveSection,
  wingSetMode,
  wingSetSections,
  wingUpdateSection
} from './wing.js';
import { airfoilRegister, airfoilReplace } from './airfoil.js';

/** 任意规范的宽松类型（注册表内部用）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseSpec = CommandSpec<any>;

function collect(...specs: LooseSpec[]): Map<string, LooseSpec> {
  const map = new Map<string, LooseSpec>();
  for (const spec of specs) {
    if (map.has(spec.type)) {
      throw new FastLDAError({
        code: 'E_INTERNAL',
        message: `命令类型重复注册：${spec.type}`
      });
    }
    map.set(spec.type, spec);
  }
  return map;
}

/** 全部命令（注册顺序 = 文档顺序，便于阅读，不构成执行顺序）。 */
export const COMMAND_SPECS: readonly LooseSpec[] = Object.freeze([
  docInitFromTemplate,
  candidateImport,
  componentCreate,
  componentUpdateDerived,
  componentDelete,
  componentReparent,
  componentSetFrame,
  componentSetParam,
  componentSetParams,
  componentRename,
  componentClone,
  componentMirror,
  componentArray,
  componentCoaxial,
  relationUpsert,
  relationUpdateRule,
  relationRemove,
  linkUpsert,
  linkRemove,
  assetRegister,
  assetReplaceComponentAsset,
  componentSetMount,
  wingSetMode,
  wingAddSection,
  wingUpdateSection,
  wingRemoveSection,
  wingSetSections,
  airfoilRegister,
  airfoilReplace
]) as readonly LooseSpec[];

const REGISTRY: Map<string, LooseSpec> = collect(...COMMAND_SPECS);

/** 全部已注册的命令 `type`（闭合集合，供 AI 工具层与测试遍历）。 */
export const COMMAND_TYPES: readonly string[] = Object.freeze(
  [...REGISTRY.keys()]
) as readonly string[];

/** 按域分组的命令清单（AI 提示与帮助文档用）。 */
export const COMMAND_TYPES_BY_DOMAIN: Readonly<Record<string, readonly string[]>> = (() => {
  const groups: Record<string, string[]> = {};
  for (const type of COMMAND_TYPES) {
    const dot = type.indexOf('.');
    const domain = dot < 0 ? type : type.slice(0, dot);
    const list = groups[domain] ?? [];
    list.push(type);
    groups[domain] = list;
  }
  return groups;
})();

/** 取命令规范；不存在抛 `E_UNKNOWN_COMMAND`（含"命令不能叫 design.*"的提示）。 */
export function getCommandSpec(type: string): LooseSpec {
  const spec = REGISTRY.get(type);
  if (spec !== undefined) return spec;
  const hint = type.startsWith('design.')
    ? '（design.* 属于 AI 工具名，不是命令类型）'
    : `（可用命令：${[...REGISTRY.keys()].join(', ')}）`;
  throw new FastLDAError({
    code: 'E_UNKNOWN_COMMAND',
    message: `未知命令 ${type}${hint}`
  });
}

/** 是否是已注册命令。 */
export function isKnownCommand(type: string): boolean {
  return REGISTRY.has(type);
}

/** 命令的可读描述（历史面板与 AI 解释共用）。 */
export function describeCommand(type: string, payload: Record<string, unknown>): string {
  const spec = REGISTRY.get(type);
  if (spec === undefined) return type;
  try {
    const parsed = spec.parsePayload(payload);
    return spec.describe(parsed);
  } catch {
    return type;
  }
}

export { docInitFromTemplate };
export type { DocInitPayload } from './doc.js';
export type { AnyCommandSpec, CommandContext, CommandSpec } from './spec.js';
export type {
  ComponentClonePayload,
  ComponentCreatePayload,
  ComponentDeletePayload,
  ComponentRenamePayload,
  ComponentReparentPayload,
  ComponentSetFramePayload,
  ComponentSetMountPayload,
  ComponentSetParamPayload,
  ComponentUpdateDerivedPayload,
  SetParamItem
} from './component.js';
export { componentsReferencingAirfoil } from './airfoil.js';
export type {
  AirfoilRegisterPayload,
  AirfoilReplacePayload
} from './airfoil.js';
export type {
  AssetRegisterPayload,
  AssetReplacePayload
} from './asset.js';
export type { LinkRemovePayload, LinkUpsertPayload } from './link.js';
export type {
  RelationRemovePayload,
  RelationUpdateRulePayload,
  RelationUpsertPayload
} from './relation.js';
export type {
  SectionInput,
  WingAddSectionPayload,
  WingRemoveSectionPayload,
  WingSetModePayload,
  WingUpdateSectionPayload
} from './wing.js';
