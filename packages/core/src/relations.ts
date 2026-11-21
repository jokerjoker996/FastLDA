/**
 * 布局关系（`relations`）的派生：mirror / array / coaxial / tilt（01 §5.2 D8、§6.2 第 10–12 条）。
 *
 * 关键决策：关系以**规则**保存，**不展开成多个独立副本**。因此：
 * - 派生结果是成员自己的 `frame` / `params`（成员始终在 `components` 里真实存在）；
 * - 由规则写出的参数一律标记 `paramSources[param] = {kind:'rule', relationId}`（R3 / AC-24）；
 * - 关系只在 `relation.*` 命令的事务内重新派生，**不会**在每次提交时覆盖用户手工拖动的位置
 *   （否则用户永远拖不动一个有关系的部件）。
 *
 * 首版不支持的能力（明确报出，不静默）：
 * - `array` 的 `count` 与 `memberIds.length` 不一致时，**不**自动增删部件；
 *   只按现有成员重新分布并给 `W_RELATION_KEPT_PARTIAL`（增删部件请用 `component.clone`）。
 * - 跨父级（成员 `parentId` 不同）的 mirror/coaxial/array 不做世界坐标求解，给同一条警告。
 */
import type {
  ArrayRule,
  CommandWarning,
  Component,
  ComponentId,
  CoaxialRule,
  FastLDADocument,
  MirrorRule,
  Relation,
  RelationId,
  TiltRule,
  Vec3
} from '@fastlda/contracts';
import { degToRad, radToDeg, roundVec3 } from '@fastlda/contracts';
import { axisAngleToEulerDeg, composeLocal, eulerDegToMatrix, matrixToEulerDeg, multiplyMat3, applyMat3, transposeMat3, type Mat3, type WorldTransform } from './transform.js';

/** 派生结果。 */
export interface RelationApplyResult {
  affected: ComponentId[];
  warnings: CommandWarning[];
}

/** 坐标平面镜像矩阵。 */
function mirrorMatrix(plane: 'xy' | 'xz' | 'yz'): Mat3 {
  if (plane === 'xy') return [1, 0, 0, 0, 1, 0, 0, 0, -1];
  if (plane === 'xz') return [1, 0, 0, 0, -1, 0, 0, 0, 1];
  return [-1, 0, 0, 0, 1, 0, 0, 0, 1];
}

function isMirrorRule(rule: Relation['rule']): rule is MirrorRule {
  return ['yz', 'xz', 'xy'].includes((rule as MirrorRule).plane);
}

function isArrayRule(rule: Relation['rule']): rule is ArrayRule {
  return (rule as ArrayRule).layoutMode === 'circular' || (rule as ArrayRule).layoutMode === 'linear';
}

function isCoaxialRule(rule: Relation['rule']): rule is CoaxialRule {
  return typeof (rule as CoaxialRule).spacingMm === 'number';
}

function isTiltRule(rule: Relation['rule']): rule is TiltRule {
  return Array.isArray((rule as TiltRule).tiltAxis);
}

/** 镜像一个朝向（`R' = M·R·M`），返回欧拉角（deg）。 */
export function mirrorRotationDeg(rotationDeg: Vec3, plane: 'xy' | 'xz' | 'yz' = 'yz'): Vec3 {
  const rotation = eulerDegToMatrix(rotationDeg);
  const mirror = mirrorMatrix(plane);
  const mirrored = multiplyMat3(multiplyMat3(mirror, rotation), mirror);
  return matrixToEulerDeg(mirrored);
}

/** 镜像一个位置。 */
export function mirrorPosition(position: Vec3, plane: 'xy' | 'xz' | 'yz' = 'yz'): Vec3 {
  if (plane === 'xy') return [position[0], position[1], -position[2]];
  if (plane === 'xz') return [position[0], -position[1], position[2]];
  return [-position[0], position[1], position[2]];
}

function relationWorldTransforms(document: FastLDADocument): Record<string, WorldTransform> {
  const cache: Record<string, WorldTransform> = {};
  const visiting = new Set<string>();
  const resolve = (id: string): WorldTransform => {
    if (cache[id]) return cache[id];
    const component = document.components[id];
    const identity: WorldTransform = { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], scale: 1 };
    if (!component || visiting.has(id)) return identity;
    visiting.add(id);
    const parent = component.parentId ? resolve(component.parentId) : identity;
    const rawScale = component.frame.scale;
    const scale = rawScale && Math.abs(rawScale[0] - rawScale[1]) < 1e-6 && Math.abs(rawScale[1] - rawScale[2]) < 1e-6 ? rawScale[0] : 1;
    const world = composeLocal(parent, component.frame.position, component.frame.rotationDeg, scale);
    visiting.delete(id);
    cache[id] = world;
    return world;
  };
  for (const id of Object.keys(document.components)) resolve(id);
  return cache;
}

/** 同一父级校验；不同父级返回 `false`（调用方给警告并跳过）。 */
function shareParent(document: FastLDADocument, members: readonly Component[]): boolean {
  const first = members[0];
  if (first === undefined) return true;
  return members.every((member) => member.parentId === first.parentId);
}

/** `instance` 策略下可以被共享的参数（排除非数值参数与用户保留的独立参数）。 */
export function shareableParamsOf(
  component: Component,
  detached: readonly string[] = []
): string[] {
  const detachedSet = new Set(detached);
  return Object.keys(component.params)
    .filter((key) => !detachedSet.has(key))
    .filter((key) => typeof component.params[key] === 'number')
    .sort();
}

/**
 * 把 `source` 的可共享数值参数同步到 `target`（`instance` 策略）。
 * 只同步数值参数：字符串/布尔参数（如翼面 `wingMode`）不共享，避免把模式也带歪。
 */
export function syncInstanceParams(
  source: Component,
  target: Component,
  relationId: RelationId,
  detached: readonly string[] = []
): string[] {
  const synced: string[] = [];
  for (const key of shareableParamsOf(source, detached)) {
    const value = source.params[key];
    if (typeof value !== 'number') continue;
    if (target.params[key] === value) {
      target.paramSources[key] = { kind: 'rule', relationId };
      continue;
    }
    target.params[key] = value;
    target.paramSources[key] = { kind: 'rule', relationId };
    synced.push(key);
  }
  return synced;
}

/** 圆形阵列中第 i 个成员的位置。 */
function circularPosition(rule: Extract<ArrayRule, { layoutMode: 'circular' }>, index: number): Vec3 {
  const count = Math.max(1, rule.count);
  const angle = degToRad(rule.startAngleDeg + (360 * index) / count);
  const cx = rule.center[0];
  const cy = rule.center[1];
  const cz = rule.center[2];
  const r = rule.radiusMm;
  const cos = Math.cos(angle) * r;
  const sin = Math.sin(angle) * r;
  switch (rule.axis) {
    case 'x':
      return [cx, cy + cos, cz + sin];
    case 'y':
      return [cx + cos, cy, cz + sin];
    case 'z':
    default:
      return [cx + cos, cy + sin, cz];
  }
}

/** 圆形阵列中第 i 个成员的朝向（绕 `axis` 旋转 `angle`）。 */
function circularRotation(
  rule: Extract<ArrayRule, { layoutMode: 'circular' }>,
  index: number
): Vec3 {
  const count = Math.max(1, rule.count);
  const angleDeg = rule.startAngleDeg + (360 * index) / count;
  if (!rule.rotateMembers) return [0, 0, 0];
  switch (rule.axis) {
    case 'x':
      return [angleDeg, 0, 0];
    case 'y':
      return [0, angleDeg, 0];
    case 'z':
    default:
      return [0, 0, angleDeg];
  }
}

/** 线性阵列第 i 个成员的位置（以第一个成员为基准）。 */
function linearPosition(
  rule: Extract<ArrayRule, { layoutMode: 'linear' }>,
  base: Vec3,
  index: number
): Vec3 {
  const direction = rule.direction;
  const length = Math.sqrt(direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2);
  if (!Number.isFinite(length) || length <= 1e-9) return [...base] as Vec3;
  const k = (rule.spacingMm * index) / length;
  return [base[0] + direction[0] * k, base[1] + direction[1] * k, base[2] + direction[2] * k];
}

/** 派生选项：帧派生与参数同步可以分开执行（见 `applyAllRelations` 的说明）。 */
export interface ApplyRelationOptions {
  /** 是否按规则重写成员 `frame`（默认 `true`）。 */
  frames?: boolean;
  /** 是否按 `linkPolicy:'instance'` 同步参数（默认 `true`）。 */
  params?: boolean;
}

/**
 * 按关系规则派生成员的 `frame` / `params`（就地修改）。
 *
 * 成员顺序有语义：`memberIds[0]` 是基准成员（mirror 的"源"、coaxial 的下层、array 的第 0 个）。
 */
export function applyRelation(
  document: FastLDADocument,
  relationId: RelationId,
  options: ApplyRelationOptions = {}
): RelationApplyResult {
  const deriveFrames = options.frames !== false;
  const deriveParams = options.params !== false;
  const result: RelationApplyResult = { affected: [], warnings: [] };
  const relation = document.relations[relationId];
  if (relation === undefined) return result;

  const members: Component[] = [];
  for (const id of relation.memberIds) {
    const member = document.components[id];
    if (member === undefined) {
      result.warnings.push({
        code: 'W_RELATION_KEPT_PARTIAL',
        message: `布局关系 ${relationId} 的成员 ${id} 不存在，已跳过`,
        refs: { relationId, componentId: id }
      });
      continue;
    }
    members.push(member);
  }
  const base = members[0];
  if (base === undefined) return result;

  if (!shareParent(document, members)) {
    result.warnings.push({
      code: 'W_RELATION_KEPT_PARTIAL',
      message: `布局关系 ${relationId} 的成员不在同一父级下，首版不做跨父级求解`,
      refs: { relationId, componentId: base.id }
    });
    return result;
  }

  const rule = relation.rule;

  if (deriveFrames) {
  if (relation.kind === 'mirror' && isMirrorRule(rule)) {
    const worldSpace = rule.space === 'world';
    const worlds = worldSpace ? relationWorldTransforms(document) : {};
    const identity: WorldTransform = { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], scale: 1 };
    const baseWorld = worldSpace ? worlds[base.id] ?? identity : identity;
    const parentWorld = worldSpace && base.parentId ? worlds[base.parentId] ?? identity : identity;
    const origin = rule.origin ?? [0, 0, 0];
    const mirror = mirrorMatrix(rule.plane);
    const relativeWorld: Vec3 = [baseWorld.position[0] - origin[0], baseWorld.position[1] - origin[1], baseWorld.position[2] - origin[2]];
    const mirroredRelative = mirrorPosition(relativeWorld, rule.plane);
    const mirroredWorldPosition: Vec3 = [mirroredRelative[0] + origin[0], mirroredRelative[1] + origin[1], mirroredRelative[2] + origin[2]];
    const mirroredWorldRotation = multiplyMat3(multiplyMat3(mirror, baseWorld.rotation), mirror);
    for (let i = 1; i < members.length; i += 1) {
      const member = members[i] as Component;
      let mirroredPosition: Vec3;
      let mirroredRotation: Vec3;
      if (worldSpace) {
        const delta: Vec3 = [mirroredWorldPosition[0] - parentWorld.position[0], mirroredWorldPosition[1] - parentWorld.position[1], mirroredWorldPosition[2] - parentWorld.position[2]];
        const local = applyMat3(transposeMat3(parentWorld.rotation), delta);
        mirroredPosition = [local[0] / parentWorld.scale, local[1] / parentWorld.scale, local[2] / parentWorld.scale];
        mirroredRotation = matrixToEulerDeg(multiplyMat3(transposeMat3(parentWorld.rotation), mirroredWorldRotation));
      } else {
        mirroredPosition = mirrorPosition(base.frame.position, rule.plane);
        mirroredRotation = mirrorRotationDeg(base.frame.rotationDeg, rule.plane);
      }
      if (
        mirroredPosition[0] !== member.frame.position[0] ||
        mirroredPosition[1] !== member.frame.position[1] ||
        mirroredPosition[2] !== member.frame.position[2]
      ) {
        member.frame.position = roundVec3(mirroredPosition);
        result.affected.push(member.id);
      }
      const currentRotation = member.frame.rotationDeg;
      if (
        Math.abs(currentRotation[0] - mirroredRotation[0]) > 1e-6 ||
        Math.abs(currentRotation[1] - mirroredRotation[1]) > 1e-6 ||
        Math.abs(currentRotation[2] - mirroredRotation[2]) > 1e-6
      ) {
        member.frame.rotationDeg = mirroredRotation;
        result.affected.push(member.id);
      }
    }
  } else if (relation.kind === 'coaxial' && isCoaxialRule(rule)) {
    let cursor = base.frame.position[2];
    for (let i = 1; i < members.length; i += 1) {
      const member = members[i] as Component;
      const nextZ = roundZ(cursor + rule.spacingMm);
      if (member.frame.position[2] !== nextZ) {
        member.frame.position = [member.frame.position[0], member.frame.position[1], nextZ];
        result.affected.push(member.id);
      }
      cursor = nextZ;
    }
    if (rule.diametersMm !== undefined) {
      members.forEach((member, index) => {
        const diameter = rule.diametersMm?.[index];
        if (diameter === undefined || member.type !== 'rot' && member.type !== 'prop') return;
        if (member.params['diameter'] !== diameter) {
          member.params['diameter'] = diameter;
          member.paramSources['diameter'] = { kind: 'rule', relationId };
          result.affected.push(member.id);
        }
      });
    }
    if (rule.spinDirs !== undefined) {
      members.forEach((member, index) => {
        const spinDir = rule.spinDirs?.[index];
        if (spinDir === undefined) return;
        if (member.params['spinDir'] !== spinDir) {
          member.params['spinDir'] = spinDir;
          member.paramSources['spinDir'] = { kind: 'rule', relationId };
          result.affected.push(member.id);
        }
      });
    }
  } else if (relation.kind === 'array' && isArrayRule(rule)) {
    if (rule.layoutMode === 'circular') {
      members.forEach((member, index) => {
        const target = roundVec3(circularPosition(rule, index));
        if (!sameVec3(member.frame.position, target)) {
          member.frame.position = target;
          result.affected.push(member.id);
        }
        const rotation = circularRotation(rule, index);
        if (!sameVec3(member.frame.rotationDeg, rotation)) {
          member.frame.rotationDeg = rotation;
          result.affected.push(member.id);
        }
      });
      if (rule.count !== members.length) {
        result.warnings.push({
          code: 'W_RELATION_KEPT_PARTIAL',
          message: `阵列 count=${rule.count} 与成员数 ${members.length} 不一致：已按现有成员分布，增删成员请用复制命令`,
          refs: { relationId, componentId: base.id }
        });
      }
    } else {
      members.forEach((member, index) => {
        const target = roundVec3(linearPosition(rule, base.frame.position, index));
        if (!sameVec3(member.frame.position, target)) {
          member.frame.position = target;
          result.affected.push(member.id);
        }
      });
    }
  } else if (relation.kind === 'tilt' && isTiltRule(rule)) {
    const rotation = axisAngleToEulerDeg(rule.tiltAxis, rule.tiltAngleDeg);
    for (const member of members) {
      if (!sameVec3(member.frame.rotationDeg, rotation)) {
        member.frame.rotationDeg = rotation;
        result.affected.push(member.id);
      }
    }
  }

  }

  // instance 策略：基准成员的数值参数同步到其余成员（每次提交都要做，见 applyAllRelations）
  if (deriveParams && relation.linkPolicy === 'instance') {
    for (let i = 1; i < members.length; i += 1) {
      const member = members[i] as Component;
      const detached = relation.detachedParams?.[member.id] ?? [];
      const synced = syncInstanceParams(base, member, relationId, detached);
      if (synced.length > 0) result.affected.push(member.id);
    }
  }

  return result;
}

/**
 * 派生全部关系（按 id 排序，保证确定性）。
 *
 * **分层语义（重要）**：
 * - `frames` 只在"关系命令"提交时重写（`relation.upsert` / `update_rule`），否则用户永远拖不动
 *   一个属于关系的部件（每次提交都会被规则拉回去）；
 * - `params`（`linkPolicy:'instance'` 的参数共享）在**每次提交**都执行，这样
 *   "改左侧直径、右侧跟着变"（AC-12）才成立。
 */
export function applyAllRelations(
  document: FastLDADocument,
  options: ApplyRelationOptions = {}
): RelationApplyResult {
  const result: RelationApplyResult = { affected: [], warnings: [] };
  for (const relationId of Object.keys(document.relations).sort()) {
    const one = applyRelation(document, relationId, options);
    result.affected.push(...one.affected);
    result.warnings.push(...one.warnings);
  }
  result.affected = [...new Set(result.affected)];
  return result;
}

/** 删除关系后释放成员：把 `rule` 来源的参数改成 `manual`（默认不删部件）。 */
export function releaseRelationMembers(document: FastLDADocument, relation: Relation): ComponentId[] {
  const released: ComponentId[] = [];
  for (const memberId of relation.memberIds) {
    const member = document.components[memberId];
    if (member === undefined) continue;
    let touched = false;
    for (const [param, source] of Object.entries(member.paramSources)) {
      if (source.kind === 'rule' && source.relationId === relation.id) {
        member.paramSources[param] = { kind: 'manual' };
        touched = true;
      }
    }
    if (touched) released.push(memberId);
  }
  return released;
}

/** 找出包含某个成员的关系。 */
export function relationsOfMember(document: FastLDADocument, componentId: ComponentId): Relation[] {
  const out: Relation[] = [];
  for (const relationId of Object.keys(document.relations).sort()) {
    const relation = document.relations[relationId];
    if (relation === undefined) continue;
    if (relation.memberIds.includes(componentId)) out.push(relation);
  }
  return out;
}

/** 删除部件时，把成员从关系里摘掉；成员不足返回 `null`（调用方删除该关系）。 */
export function detachMembersFromRelations(
  document: FastLDADocument,
  removed: ReadonlySet<ComponentId>
): { kept: RelationId[]; removed: RelationId[] } {
  const kept: RelationId[] = [];
  const removedRelations: RelationId[] = [];
  for (const relationId of Object.keys(document.relations)) {
    const relation = document.relations[relationId];
    if (relation === undefined) continue;
    const surviving = relation.memberIds.filter((id) => !removed.has(id));
    const minimum = relation.kind === 'mirror' || relation.kind === 'coaxial' ? 2 : 1;
    if (surviving.length < minimum) {
      delete document.relations[relationId];
      removedRelations.push(relationId);
      continue;
    }
    if (surviving.length !== relation.memberIds.length) {
      relation.memberIds = surviving;
      kept.push(relationId);
    }
  }
  return { kept, removed: removedRelations };
}

function roundZ(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function sameVec3(a: Vec3, b: Vec3, epsilon = 1e-6): boolean {
  return (
    Math.abs(a[0] - b[0]) <= epsilon &&
    Math.abs(a[1] - b[1]) <= epsilon &&
    Math.abs(a[2] - b[2]) <= epsilon
  );
}

/** 角度转弧度（供 UI/几何层复用的同一实现）。 */
export { degToRad, radToDeg };
