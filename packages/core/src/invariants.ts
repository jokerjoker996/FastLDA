/**
 * 文档不变量（01 §6.4 I1–I16）。
 *
 * 定位：**内核的兜底防线**。命令层的 `validate()` 负责给用户看得懂的错误，
 * 这里的检查负责"无论如何都不许把一个坏文档交给界面/保存/导出"。
 *
 * 重要语义（01 §6.3 步骤 5 的注）：不变量检查失败属于**程序缺陷**而非用户输入问题，
 * 一旦触发必须能dump 出 `document` + `commands` 以便回归。因此这里**只报告、不修复**。
 */
import type {
  CommandRefs,
  CommandWarning,
  Component,
  ComponentId,
  ErrorCode,
  FastLDADocument
} from '@fastlda/contracts';
import {
  FastLDAError,
  WING_TEMPLATE_ONLY_KEYS,
  isFiniteVec3,
  nearlyEqual
} from '@fastlda/contracts';
import {
  WING_MODE_KEY,
  WING_SECTION_KEY,
  readWingMode,
  readWingSections
} from './wing.js';
import { ancestorIdsOf, childIdsOf, listChildren } from './tree.js';
import { isPositiveLengthParam } from './document.js';

/** 一条不变量违反。 */
export interface InvariantViolation {
  /** 与 01 §6.4 的编号一一对应（`I1`…`I16`），便于测试与缺陷定位。 */
  invariant: string;
  code: ErrorCode;
  message: string;
  refs?: CommandRefs;
}

/** `frame.scale` 的判定端口：02 的生成器清单决定"参数化部件是否允许等比缩放"。 */
export interface ScalePolicyPort {
  /** 该部件对应的生成器是否声明 `supportsUniformScale`（缺省按 `false` 处理）。 */
  supportsUniformScale(component: Component): boolean;
}

/** 默认策略：**只有无参数化模型的导入资产**允许 `frame.scale`（I16 的保守读法）。 */
export const CONSERVATIVE_SCALE_POLICY: ScalePolicyPort = {
  supportsUniformScale: () => false
};

export interface InvariantOptions {
  scalePolicy?: ScalePolicyPort;
  /** 是否跳过"翼面模式互斥"（仅供 wing.set_mode 的事务中间态诊断）。 */
  skipWingModeExclusivity?: boolean;
}

function violation(
  invariant: string,
  code: ErrorCode,
  message: string,
  refs?: CommandRefs
): InvariantViolation {
  const value: InvariantViolation = { invariant, code, message };
  if (refs !== undefined) value.refs = refs;
  return value;
}

/** 全部不变量检查。返回空数组 = 通过。 */
export function checkInvariants(
  document: FastLDADocument,
  options: InvariantOptions = {}
): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const scalePolicy = options.scalePolicy ?? CONSERVATIVE_SCALE_POLICY;
  const componentIds = Object.keys(document.components);

  // ── I8 版本号 ──
  if (!Number.isInteger(document.revision) || document.revision < 0) {
    out.push(
      violation('I8', 'E_INVARIANT', `revision 必须是非负整数，当前为 ${String(document.revision)}`)
    );
  }

  // ── I1 父级存在 / 自身记录合法 ──
  for (const id of componentIds) {
    const component = document.components[id];
    if (component === undefined) continue;
    if (component.id !== id) {
      out.push(
        violation('I1', 'E_INVARIANT', `部件表键 ${id} 与 component.id ${component.id} 不一致`, {
          componentId: id
        })
      );
    }
    if (component.parentId !== null && document.components[component.parentId] === undefined) {
      out.push(
        violation('I1', 'E_UNKNOWN_COMPONENT', `部件 ${component.name} 的父级不存在`, {
          componentId: id
        })
      );
    }
    if (!isFiniteVec3(component.frame.position)) {
      out.push(violation('I1', 'E_INVALID_PARAM', `部件 ${component.name} 的 position 非法`, { componentId: id }));
    }
    if (!isFiniteVec3(component.frame.rotationDeg)) {
      out.push(
        violation('I1', 'E_INVALID_PARAM', `部件 ${component.name} 的 rotationDeg 非法`, { componentId: id })
      );
    }
    // ── I14 role 只能在 wing 上 ──
    if (component.role !== undefined && component.type !== 'wing') {
      out.push(
        violation('I14', 'E_INVARIANT', `部件 ${component.name} 的 role 只能用于 wing 类型`, {
          componentId: id
        })
      );
    }
    // ── I5 尺寸必须为正 ──
    for (const [key, value] of Object.entries(component.params)) {
      if (typeof value !== 'number') continue;
      if (!Number.isFinite(value)) {
        out.push(
          violation('I5', 'E_INVALID_PARAM', `参数 ${key} 不是有限数`, { componentId: id, param: key })
        );
        continue;
      }
      if (isPositiveLengthParam(key) && value <= 0) {
        out.push(
          violation('I5', 'E_INVALID_PARAM', `参数 ${key} 必须大于 0（当前 ${value}）`, {
            componentId: id,
            param: key
          })
        );
      }
    }
    // ── I6 资产引用 ──
    if (component.assetId !== undefined && document.assets[component.assetId] === undefined) {
      out.push(
        violation('I6', 'E_INVARIANT', `部件 ${component.name} 引用的资产不存在`, {
          componentId: id,
          assetId: component.assetId
        })
      );
    }
    // ── I15 / I16 frame.scale ──
    const scale = component.frame.scale;
    if (scale !== undefined) {
      if (!isFiniteVec3(scale) || scale.some((value) => value <= 0)) {
        out.push(
          violation('I15', 'E_INVALID_PARAM', `部件 ${component.name} 的 scale 必须是正的有限三维向量`, { componentId: id })
        );
      } else {
        const parametric = component.geometry !== undefined;
        const nonUniform = !nearlyEqual(scale[0], scale[1]) || !nearlyEqual(scale[1], scale[2]);
        if (parametric && (nonUniform || !scalePolicy.supportsUniformScale(component))) {
          out.push(
            violation(
              'I16',
              'E_SCALE_NOT_ALLOWED',
              `部件 ${component.name} 是参数化部件，尺寸必须通过参数修改，不能用网格缩放`,
              { componentId: id }
            )
          );
        }
      }
    }
    // ── 翼面相关（I10–I13） ──
    if (component.type === 'wing') {
      out.push(...checkWingInvariants(document, component, options));
    }
  }

  // ── I2 无环 ──
  for (const id of componentIds) {
    const chain = ancestorIdsOf(document, id);
    if (chain.includes(id)) {
      out.push(violation('I2', 'E_CYCLE', `部件 ${id} 的父子关系形成环`, { componentId: id }));
    }
  }

  // ── I9 rootOrder 与顶层集合一致 ──
  const actualRoots = listChildren(document, null).map((component) => component.id);
  const declaredRoots = document.rootOrder;
  const declaredSet = new Set(declaredRoots);
  const missing = actualRoots.filter((id) => !declaredSet.has(id));
  const extra = declaredRoots.filter((id) => document.components[id]?.parentId !== null);
  if (missing.length > 0 || extra.length > 0 || declaredRoots.length !== new Set(declaredRoots).size) {
    out.push(
      violation(
        'I9',
        'E_INVARIANT',
        `rootOrder 与顶层部件集合不一致（缺 ${missing.length} 个，多 ${extra.length} 个）`,
        missing.length > 0 ? { componentId: missing[0] as ComponentId } : undefined
      )
    );
  }

  // ── I3 链接端点存在 ──
  const linkTargets = new Map<string, string[]>();
  for (const [linkId, link] of Object.entries(document.links)) {
    if (link.from.scope === 'component') {
      const source = document.components[link.from.componentId];
      if (source === undefined) {
        out.push(
          violation('I3', 'E_DANGLING_LINK', `链接 ${linkId} 的源部件不存在`, {
            linkId,
            componentId: link.from.componentId
          })
        );
      } else if (!Object.prototype.hasOwnProperty.call(source.params, link.from.param)) {
        out.push(
          violation('I3', 'E_DANGLING_LINK', `链接 ${linkId} 的源参数不存在`, {
            linkId,
            componentId: source.id,
            param: link.from.param
          })
        );
      }
    } else if (!Object.prototype.hasOwnProperty.call(document.globals, link.from.key)) {
      out.push(violation('I3', 'E_DANGLING_LINK', `链接 ${linkId} 引用的全局变量不存在`, { linkId }));
    }

    const target = document.components[link.to.componentId];
    if (target === undefined) {
      out.push(
        violation('I3', 'E_DANGLING_LINK', `链接 ${linkId} 的目标部件不存在`, {
          linkId,
          componentId: link.to.componentId
        })
      );
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(target.params, link.to.param)) {
      out.push(
        violation('I3', 'E_DANGLING_LINK', `链接 ${linkId} 的目标参数不存在`, {
          linkId,
          componentId: target.id,
          param: link.to.param
        })
      );
    }
    const key = `${link.to.componentId}\u0000${link.to.param}`;
    const list = linkTargets.get(key);
    if (list === undefined) linkTargets.set(key, [linkId]);
    else list.push(linkId);
  }

  // ── I7 一个参数不得被两条 link 控制 ──
  for (const [key, linkIds] of linkTargets) {
    if (linkIds.length <= 1) continue;
    const [componentId, param] = key.split('\u0000') as [string, string];
    out.push(
      violation('I7', 'E_INVARIANT', `参数 ${param} 被多条链接同时控制`, {
        componentId,
        param,
        linkId: linkIds[0]
      })
    );
  }

  // ── I4 布局关系成员 ──
  for (const [relationId, relation] of Object.entries(document.relations)) {
    const missingMembers = relation.memberIds.filter((id) => document.components[id] === undefined);
    if (missingMembers.length > 0) {
      out.push(
        violation('I4', 'E_RELATION_MEMBER_MISSING', `布局关系 ${relationId} 的成员不存在`, {
          relationId,
          componentId: missingMembers[0]
        })
      );
      continue;
    }
    if (relation.kind === 'mirror' && relation.memberIds.length !== 2) {
      out.push(
        violation('I4', 'E_RELATION_MEMBER_MISSING', `对称关系必须恰有 2 个成员`, { relationId })
      );
    }
    if (relation.kind === 'coaxial' && relation.memberIds.length !== 2) {
      out.push(
        violation('I4', 'E_RELATION_MEMBER_MISSING', `共轴关系必须恰有 2 个成员`, { relationId })
      );
    }
    if (relation.kind === 'array' && relation.memberIds.length < 1) {
      out.push(violation('I4', 'E_RELATION_MEMBER_MISSING', `阵列关系至少需要 1 个成员`, { relationId }));
    }
    if (relation.kind === 'tilt') {
      const rule = relation.rule;
      if ('minDeg' in rule && 'maxDeg' in rule && 'tiltAngleDeg' in rule) {
        const { minDeg, maxDeg, tiltAngleDeg } = rule;
        if (!(minDeg <= tiltAngleDeg && tiltAngleDeg <= maxDeg)) {
          out.push(
            violation(
              'I4',
              'E_INVALID_PARAM',
              `倾转角 ${tiltAngleDeg}° 超出限位 [${minDeg}, ${maxDeg}]`,
              { relationId }
            )
          );
        }
      }
    }
  }

  return out;
}

/** 翼面相关不变量（I10 / I11 / I12 / I13）。 */
function checkWingInvariants(
  document: FastLDADocument,
  component: Component,
  options: InvariantOptions
): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const mode = readWingMode(component);
  const sections = readWingSections(component);

  // I13：两种表示互斥
  if (!options.skipWingModeExclusivity) {
    const hasSections = Object.prototype.hasOwnProperty.call(component.params, WING_SECTION_KEY);
    const templateKeys = WING_TEMPLATE_ONLY_KEYS.filter((key) =>
      Object.prototype.hasOwnProperty.call(component.params, key)
    );
    if (mode === 'template' && hasSections) {
      out.push(
        violation('I13', 'E_WING_MODE', `翼面 ${component.name} 处于模板模式，但文档里出现了 sections`, {
          componentId: component.id
        })
      );
    }
    if (mode === 'sections' && templateKeys.length > 0) {
      out.push(
        violation(
          'I13',
          'E_WING_MODE',
          `翼面 ${component.name} 处于截面模式，但仍有模板参数 ${templateKeys.join('、')}`,
          { componentId: component.id, param: templateKeys[0] }
        )
      );
    }
  }

  if (mode === 'sections') {
    if (sections.length < 2) {
      out.push(
        violation('I11', 'E_INVARIANT', `翼面 ${component.name} 至少需要 2 个截面`, {
          componentId: component.id
        })
      );
    }
    let previousStation = Number.NEGATIVE_INFINITY;
    const seenSids = new Set<string>();
    for (const section of sections) {
      if (!Number.isFinite(section.stationSpan)) {
        out.push(
          violation('I10', 'E_SECTION_ORDER', `截面站位非法`, {
            componentId: component.id,
            sectionId: section.sid
          })
        );
        continue;
      }
      if (section.stationSpan <= previousStation) {
        out.push(
          violation(
            'I10',
            'E_SECTION_ORDER',
            `翼面 ${component.name} 的截面站位必须严格递增（${section.stationSpan} ≤ ${previousStation}）`,
            { componentId: component.id, sectionId: section.sid }
          )
        );
      }
      previousStation = section.stationSpan;
      if (seenSids.has(section.sid)) {
        out.push(
          violation('I10', 'E_SECTION_ORDER', `截面编号 ${section.sid} 重复`, {
            componentId: component.id,
            sectionId: section.sid
          })
        );
      }
      seenSids.add(section.sid);
    }
  }

  // I12：翼型引用必须存在且带 source/license/contentHash
  const referenced: string[] = [];
  const defaultAirfoil = component.params['airfoilId'];
  if (typeof defaultAirfoil === 'string') referenced.push(defaultAirfoil);
  for (const section of sections) {
    const override = section.airfoilId;
    if (typeof override === 'string') referenced.push(override);
  }
  for (const airfoilId of referenced) {
    // 空引用与 wing/geometry 的公开契约一致：使用内置 NACA 0012 兜底，而不是查一个不存在的空键。
    if (airfoilId.trim().length === 0) continue;
    const airfoil = document.airfoils[airfoilId];
    if (airfoil === undefined) {
      out.push(
        violation('I12', 'E_AIRFOIL_MISSING', `翼面 ${component.name} 引用的翼型 ${airfoilId} 不存在`, {
          componentId: component.id,
          airfoilId
        })
      );
      continue;
    }
    if (
      airfoil.source === undefined ||
      airfoil.license === undefined ||
      typeof airfoil.license.name !== 'string' ||
      airfoil.license.name.trim().length === 0 ||
      typeof airfoil.contentHash !== 'string' ||
      airfoil.contentHash.length === 0
    ) {
      out.push(
        violation('I12', 'E_AIRFOIL_LICENSE', `翼型 ${airfoilId} 缺少来源或来源许可`, {
          airfoilId,
          componentId: component.id
        })
      );
    }
  }

  return out;
}

/** 断言通过；第一个违反项转成 `FastLDAError` 抛出。 */
export function assertInvariants(document: FastLDADocument, options: InvariantOptions = {}): void {
  const violations = checkInvariants(document, options);
  const first = violations[0];
  if (first === undefined) return;
  throw new FastLDAError({
    code: first.code,
    message: `[不变量 ${first.invariant}] ${first.message}`,
    refs: first.refs
  });
}

/** 只读校验的结果（`design.validate` 工具的返回形态）。 */
export interface DocumentValidation {
  ok: boolean;
  violations: InvariantViolation[];
  warnings: CommandWarning[];
}

/**
 * 不变量 + 非阻断警告的完整校验。**不写文档、不入历史**（01 §5.6.1 `design.validate`）。
 *
 * 口径（各领域共用，勿各自发挥）：
 * - `ok` **只**由 `violations.length === 0` 决定；`warnings` 是"合法但值得提示"
 *   （如 `W_UNBOUND_MOUNT` 未绑定安装点），**不得**算进 `ok`——否则"权威路径"与
 *   "退化路径"会对同一份文档给出相反结论（AI 接入最初就踩了这一点，已在两处对齐）。
 * - 需要"有没有提醒"时，由调用方派生 `hasWarnings = warnings.length > 0`，不要引入第二个 `ok`。
 */
export function validateDocument(
  document: FastLDADocument,
  options: InvariantOptions = {}
): DocumentValidation {
  const violations = checkInvariants(document, options);
  return { ok: violations.length === 0, violations, warnings: collectWarnings(document) };
}

/** 非阻断警告（悬挂安装意图、生成器过期等）。 */
export function collectWarnings(document: FastLDADocument): CommandWarning[] {
  const warnings: CommandWarning[] = [];
  for (const id of Object.keys(document.components)) {
    const component = document.components[id];
    if (component === undefined) continue;
    if (component.mount?.mode === 'anchored') {
      const parentAnchor = component.mount.parentAnchor;
      const tolerance = component.mount.toleranceMm ?? 0;
      if (parentAnchor !== undefined) {
        // 首版不求解锚点，只在"锚点与 frame 明显不重合"时给提示（D6：绝不自动改 frame）
        if (tolerance > 0 && isFarFromParent(component, tolerance)) {
          warnings.push({
            code: 'W_ANCHOR_MISMATCH',
            message: `部件 ${component.name} 与父级安装点偏差超过 ${tolerance}mm`,
            refs: { componentId: id }
          });
        }
      }
    }
    if (component.mount?.unbound === true) {
      warnings.push({
        code: 'W_UNBOUND_MOUNT',
        message: `部件 ${component.name} 尚未绑定安装点`,
        refs: { componentId: id }
      });
    }
  }
  return warnings;
}

/**
 * 首版的保守判定：`anchored` 且 `ownAnchor` 与 `parentAnchor` **相同**时，要求位置与父级原点
 * 基本重合（锚点语义尚未物化为几何，这是唯一可自动判定的情形）。
 */
function isFarFromParent(component: Component, toleranceMm: number): boolean {
  const [x, y, z] = component.frame.position;
  const distance = Math.sqrt(x * x + y * y + z * z);
  return distance > toleranceMm && component.mount?.ownAnchor === component.mount?.parentAnchor;
}

/** 供命令层复用的"该父级下有无子级"（`cascade:'error'` 时用）。 */
export function childrenOf(document: FastLDADocument, id: ComponentId): ComponentId[] {
  return childIdsOf(document, id);
}
