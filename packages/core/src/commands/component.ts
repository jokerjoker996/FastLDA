/**
 * 部件类命令（01 §6.2 第 2–9 条 + 第 15 条 `component.set_mount`）。
 *
 * 共同约定：
 * - 一律先 `validate`（只读预检）再 `apply`（纯修改）；致命问题抛 `FastLDAError`，非致命 `ctx.warn`；
 * - **不改 `id` / `type`**（`E_IMMUTABLE_FIELD`）；
 * - `frame` 是唯一位置真相（D6），`mount` 只记意图，**不移动任何几何**。
 */
import type {
  Component,
  ComponentFrame,
  ComponentId,
  ComponentMount,
  FastLDADocument,
  ParamSource,
  Vec3,
  WingRole
} from '@fastlda/contracts';
import {
  COMPONENT_ID_PREFIXES,
  FastLDAError,
  WING_ROLES,
  createFrame,
  isComponentMesh,
  isFiniteVec3,
  nearlyEqual
} from '@fastlda/contracts';
import type { CommandContext, CommandSpec } from './spec.js';
import {
  booleanOr,
  optionalBoolean,
  optionalObject,
  optionalString,
  optionalVec3,
  payloadEnum,
  payloadObject,
  payloadString,
  payloadStringArray,
  payloadVec3
} from './spec.js';
import { isPositiveLengthParam, linkSource, manualSource } from '../document.js';
import { linksControllingParam, removeLinksTouching } from '../links.js';
import { detachMembersFromRelations } from '../relations.js';
import {
  descendantIdsOf,
  hasChildren,
  nextOrderIn,
  snapshotSubtree,
  subtreeIdsOf,
  wouldCreateCycle
} from '../tree.js';
import {
  eulerDegToMatrix,
  matrixToEulerDeg,
  multiplyMat3,
  transposeMat3,
  applyMat3,
  subVec3,
  type Mat3
} from '../transform.js';

/** 允许的部件族。 */
const COMPONENT_TYPES = COMPONENT_ID_PREFIXES;

/** 从 payload 解析可选 frame（部分字段）。 */
function parsePartialFrame(
  payload: Record<string, unknown>,
  key: string,
  refs: { componentId?: ComponentId }
): Partial<ComponentFrame> {
  const raw = optionalObject(payload, key, refs);
  const frame: Partial<ComponentFrame> = {};
  if (raw === undefined) return frame;
  if (raw['position'] !== undefined) frame.position = payloadVec3(raw, 'position', refs);
  if (raw['rotationDeg'] !== undefined) frame.rotationDeg = payloadVec3(raw, 'rotationDeg', refs);
  if (raw['scale'] !== undefined) frame.scale = payloadVec3(raw, 'scale', refs);
  return frame;
}

/** 导入网格允许单轴缩放；参数化部件的尺寸仍必须走语义参数。 */
function assertScaleAllowed(component: Component | undefined, scale: Vec3): void {
  if (scale.some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new FastLDAError({
      code: 'E_INVALID_PARAM',
      message: '缩放的三个分量都必须是大于 0 的有限数',
      refs: component === undefined ? undefined : { componentId: component.id }
    });
  }
  if (component !== undefined && component.geometry !== undefined) {
    throw new FastLDAError({
      code: 'E_SCALE_NOT_ALLOWED',
      message: `部件 ${component.name} 是参数化部件，尺寸必须通过参数修改，不能用网格缩放`,
      refs: { componentId: component.id }
    });
  }
}

/** 校验一个参数值（结构 + 正数）。 */
function assertParamValue(componentId: ComponentId, param: string, value: unknown): void {
  if (value === undefined) {
    throw new FastLDAError({
      code: 'E_INVALID_PARAM',
      message: `参数 ${param} 的值不能是 undefined`,
      refs: { componentId, param }
    });
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: `参数 ${param} 必须是有限数`,
        refs: { componentId, param }
      });
    }
    if (isPositiveLengthParam(param) && value <= 0) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: `参数 ${param} 必须大于 0（当前 ${value}）`,
        refs: { componentId, param }
      });
    }
    return;
  }
  if (typeof value === 'string' || typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === null || typeof item === 'object') {
        // 允许对象数组（如 sections），由不变量做深入校验
        continue;
      }
    }
    return;
  }
  if (typeof value === 'object' && value !== null) return;
  throw new FastLDAError({
    code: 'E_INVALID_PARAM',
    message: `参数 ${param} 的类型不受支持`,
    refs: { componentId, param }
  });
}

// ───────────────────────────── component.create ─────────────────────────────

export interface ComponentCreatePayload {
  type: Component['type'];
  parentId: ComponentId | null;
  name: string;
  frame: Partial<ComponentFrame>;
  params: Record<string, unknown>;
  role?: WingRole;
  assetId?: string;
  tags?: string[];
  clientId?: string;
  /** 引用同一事务中先创建的父部件。 */
  parentClientId?: string;
  geometry?: { templateId: string; generatorVersion: string };
  mesh?: Component['mesh'];
}

/** 第 2 条：新建部件（返回**含新 id**）。 */
export const componentCreate: CommandSpec<ComponentCreatePayload> = {
  type: 'component.create',
  parsePayload(payload) {
    const type = payloadEnum(payload, 'type', COMPONENT_TYPES, { refs: {} });
    const parentRaw = payload['parentId'];
    let parentId: ComponentId | null = null;
    if (parentRaw !== undefined && parentRaw !== null) {
      if (typeof parentRaw !== 'string' || parentRaw.length === 0) {
        throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.parentId 必须是字符串或 null' });
      }
      parentId = parentRaw;
    }
    const roleRaw = payload['role'];
    const result: ComponentCreatePayload = {
      type,
      parentId,
      name: optionalString(payload, 'name') ?? defaultNameOf(type),
      frame: parsePartialFrame(payload, 'frame', {}),
      params: payloadObject(payload, 'params', { fallbackEmpty: true })
    };
    if (roleRaw !== undefined && roleRaw !== null) {
      if (typeof roleRaw !== 'string' || !(WING_ROLES as readonly string[]).includes(roleRaw)) {
        throw new FastLDAError({
          code: 'E_SCHEMA',
          message: `payload.role 取值必须是 ${WING_ROLES.join(' | ')}`
        });
      }
      result.role = roleRaw as WingRole;
    }
    const assetId = optionalString(payload, 'assetId');
    if (assetId !== undefined) result.assetId = assetId;
    const clientId = optionalString(payload, 'clientId');
    if (clientId !== undefined) result.clientId = clientId;
    const parentClientId = optionalString(payload, 'parentClientId');
    if (parentClientId !== undefined) result.parentClientId = parentClientId;
    const tags = payload['tags'];
    if (Array.isArray(tags)) result.tags = payloadStringArray(payload, 'tags');
    const geometry = optionalObject(payload, 'geometry');
    if (geometry !== undefined) {
      result.geometry = {
        templateId: payloadString(geometry, 'templateId'),
        generatorVersion: payloadString(geometry, 'generatorVersion')
      };
    }
    const mesh = payload['mesh'];
    if (mesh !== undefined) {
      if (!isComponentMesh(mesh)) {
        throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.mesh 必须是有效的三角网格' });
      }
      result.mesh = {
        positions: [...mesh.positions],
        indices: [...mesh.indices],
        ...(mesh.normals ? { normals: [...mesh.normals] } : {})
      };
    }
    return result;
  },
  validate(document, payload, ctx) {
    if (payload.parentId !== null && document.components[payload.parentId] === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `父级部件 ${payload.parentId} 不存在`,
        refs: { componentId: payload.parentId }
      });
    }
    if (payload.role !== undefined && payload.type !== 'wing') {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: 'role 只能用于 wing 类型（I14）',
        refs: { componentId: payload.parentId ?? undefined }
      });
    }
    if (payload.assetId !== undefined && document.assets[payload.assetId] === undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `资产 ${payload.assetId} 不存在`,
        refs: { assetId: payload.assetId }
      });
    }
    for (const [key, value] of Object.entries(payload.params)) {
      assertParamValue('(new)', key, value);
      if (key === 'scale') assertScaleAllowed(undefined, payload.params['scale'] as Vec3);
      if (key === 'bladeCount' && (payload.type === 'rot' || payload.type === 'prop') && (!Number.isInteger(value) || (value as number) < 2 || (value as number) > 6)) {
        throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '桨叶数量必须是 2–6 的整数', refs: { param: key } });
      }
    }
    if (payload.frame.scale !== undefined) assertScaleAllowed(undefined, payload.frame.scale);
    void ctx;
  },
  apply(draft, payload, ctx) {
    const id = ctx.idFactory(payload.type);
    const parentId = payload.parentClientId === undefined
      ? payload.parentId
      : ctx.created.get(payload.parentClientId) ?? null;
    if (payload.parentClientId !== undefined && parentId === null) {
      throw new FastLDAError({ code: 'E_UNKNOWN_COMPONENT', message: `临时父部件 ${payload.parentClientId} 尚未创建` });
    }
    const position = payload.frame.position ?? [0, 0, 0];
    const rotationDeg = payload.frame.rotationDeg ?? [0, 0, 0];
    const frame = createFrame(position, rotationDeg);
    if (payload.frame.scale !== undefined) frame.scale = payload.frame.scale;
    const paramSources: Record<string, ParamSource> = {};
    for (const key of Object.keys(payload.params)) paramSources[key] = { kind: 'default' };
    const component: Component = {
      id,
      type: payload.type,
      name: payload.name,
      parentId,
      order: nextOrderIn(draft, parentId),
      frame,
      params: { ...payload.params },
      paramSources
    };
    // 参数化旋转部件的生成器都以局部 +Z 为转轴。这里是在声明模板契约，
    // 不是从网格法向猜测；导入资产仍必须携带自己的 spinAxis。
    if ((payload.type === 'rot' || payload.type === 'prop' || payload.type === 'duct') &&
      payload.assetId === undefined && component.params['spinAxis'] === undefined) {
      component.params['spinAxis'] = [0, 0, 1];
      paramSources['spinAxis'] = { kind: 'default' };
    }
    if (payload.role !== undefined) component.role = payload.role;
    if (payload.assetId !== undefined) component.assetId = payload.assetId;
    if (payload.geometry !== undefined) component.geometry = { ...payload.geometry };
    if (payload.mesh !== undefined) component.mesh = {
      positions: [...payload.mesh.positions],
      indices: [...payload.mesh.indices],
      ...(payload.mesh.normals ? { normals: [...payload.mesh.normals] } : {})
    };
    if (payload.tags !== undefined) component.tags = [...payload.tags];
    draft.components[id] = component;
    if (parentId === null) draft.rootOrder.push(id);
    if (payload.clientId !== undefined) ctx.created.set(payload.clientId, id);
  },
  affected(_document, payload) {
    return payload.parentId === null ? [] : [payload.parentId];
  },
  describe(payload) {
    return `新建${payload.name}（${payload.type}）`;
  }
};

export interface ComponentUpdateDerivedPayload {
  componentId: ComponentId
  params: Component['params']
  geometry: { templateId: string; generatorVersion: string }
  mesh: NonNullable<Component['mesh']>
  notes?: string
}

/** 仅更新受控派生结果，保留 id、层级、引用和一次撤销事务。 */
export const componentUpdateDerived: CommandSpec<ComponentUpdateDerivedPayload> = {
  type: 'component.update_derived',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const rawGeometry = payloadObject(payload, 'geometry');
    const mesh = payload['mesh'];
    if (!isComponentMesh(mesh)) throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.mesh 必须是有效的三角网格', refs: { componentId } });
    return {
      componentId,
      params: payloadObject(payload, 'params', { fallbackEmpty: true }),
      geometry: {
        templateId: payloadString(rawGeometry, 'templateId'),
        generatorVersion: payloadString(rawGeometry, 'generatorVersion')
      },
      mesh: {
        positions: [...mesh.positions], indices: [...mesh.indices],
        ...(mesh.normals ? { normals: [...mesh.normals] } : {})
      },
      ...(optionalString(payload, 'notes') === undefined ? {} : { notes: optionalString(payload, 'notes') })
    };
  },
  validate(document, payload) {
    const component = document.components[payload.componentId];
    if (!component) throw new FastLDAError({ code: 'E_UNKNOWN_COMPONENT', message: `派生部件 ${payload.componentId} 不存在`, refs: { componentId: payload.componentId } });
    if (component.geometry?.templateId !== 'fastlda.operation.fuse_fillet' || payload.geometry.templateId !== component.geometry.templateId) {
      throw new FastLDAError({ code: 'E_IMMUTABLE_FIELD', message: '只允许更新同模板的派生融合结果', refs: { componentId: payload.componentId } });
    }
    for (const [key, value] of Object.entries(payload.params)) assertParamValue(payload.componentId, key, value);
  },
  apply(draft, payload) {
    const component = draft.components[payload.componentId]!;
    component.params = structuredClone(payload.params);
    component.paramSources = Object.fromEntries(Object.keys(payload.params).map(key => [key, component.paramSources[key] ?? { kind: 'default' }]));
    component.geometry = { ...payload.geometry };
    component.mesh = {
      positions: [...payload.mesh.positions], indices: [...payload.mesh.indices],
      ...(payload.mesh.normals ? { normals: [...payload.mesh.normals] } : {})
    };
    if (payload.notes !== undefined) component.notes = payload.notes;
  },
  affected(_document, payload) { return [payload.componentId]; },
  describe(payload) { return `更新派生几何 ${payload.componentId}`; }
};

function defaultNameOf(type: Component['type']): string {
  const map: Record<string, string> = {
    asm: '组件',
    body: '机身',
    arm: '机臂',
    wing: '翼面',
    rot: '旋翼',
    prop: '螺旋桨',
    duct: '涵道',
    motor: '电机',
    power: '电源',
    gear: '起落装置',
    load: '载荷',
    tilt: '倾转组',
    misc: '部件'
  };
  return map[type] ?? '部件';
}

// ───────────────────────────── component.delete ─────────────────────────────

export interface ComponentDeletePayload {
  componentIds: ComponentId[];
  cascade: 'error' | 'subtree';
}

/** 第 3 条：删除部件（连带清理 link / relation）。 */
export const componentDelete: CommandSpec<ComponentDeletePayload> = {
  type: 'component.delete',
  parsePayload(payload) {
    return {
      componentIds: payloadStringArray(payload, 'componentIds', { nonEmpty: true }),
      cascade: payloadEnum(payload, 'cascade', ['error', 'subtree'] as const, { fallback: 'error' })
    };
  },
  validate(document, payload) {
    for (const id of payload.componentIds) {
      if (document.components[id] === undefined) {
        throw new FastLDAError({
          code: 'E_UNKNOWN_COMPONENT',
          message: `要删除的部件 ${id} 不存在`,
          refs: { componentId: id }
        });
      }
      if (payload.cascade === 'error' && hasChildren(document, id)) {
        throw new FastLDAError({
          code: 'E_INVARIANT',
          message: '该部件仍有子级，请先删除子级或使用级联删除',
          refs: { componentId: id }
        });
      }
    }
  },
  apply(draft, payload) {
    const targets = new Set<ComponentId>();
    for (const id of payload.componentIds) {
      const ids = payload.cascade === 'subtree' ? subtreeIdsOf(draft, id) : [id];
      for (const item of ids) targets.add(item);
    }
    removeLinksTouching(draft, targets);
    detachMembersFromRelations(draft, targets);
    for (const id of targets) {
      delete draft.components[id];
      const index = draft.rootOrder.indexOf(id);
      if (index >= 0) draft.rootOrder.splice(index, 1);
    }
  },
  affected(_document, payload) {
    return [...payload.componentIds];
  },
  describe(payload) {
    return payload.componentIds.length === 1
      ? '删除 1 个部件'
      : `删除 ${payload.componentIds.length} 个部件`;
  }
};

// ───────────────────────────── component.reparent ─────────────────────────────

export interface ComponentReparentPayload {
  componentId: ComponentId;
  newParentId: ComponentId | null;
  keepWorldTransform: boolean;
}

/** 世界变换 → 相对新父级的局部变换（`keepWorldTransform` 用）。 */
function localFrameUnder(
  document: FastLDADocument,
  component: Component,
  newParentId: ComponentId | null
): { position: Vec3; rotationDeg: Vec3 } {
  const world = worldOf(document, component);
  const parentWorld = newParentId === null ? identityWorld() : worldOf(document, document.components[newParentId] as Component);
  const inverseParent: Mat3 = transposeMat3(parentWorld.rotation);
  const delta = subVec3(world.position, parentWorld.position);
  const localPosition = applyMat3(inverseParent, delta);
  const localRotation = multiplyMat3(inverseParent, world.rotation);
  return { position: localPosition, rotationDeg: matrixToEulerDeg(localRotation) };
}

interface WorldState {
  position: Vec3;
  rotation: Mat3;
}

function identityWorld(): WorldState {
  return { position: [0, 0, 0], rotation: eulerDegToMatrix([0, 0, 0]) };
}

function worldOf(document: FastLDADocument, component: Component): WorldState {
  const chain: Component[] = [];
  const seen = new Set<string>();
  let cursorId: string | null = component.id;
  for (let guard = 0; guard < 10000; guard += 1) {
    const nextId: string | null = cursorId;
    if (nextId === null) break;
    if (seen.has(nextId)) break;
    seen.add(nextId);
    const node: Component | undefined = document.components[nextId];
    if (node === undefined) break;
    chain.push(node);
    cursorId = node.parentId;
  }
  let world = identityWorld();
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i] as Component;
    const rotated = applyMat3(world.rotation, node.frame.position);
    world = {
      position: [
        world.position[0] + rotated[0],
        world.position[1] + rotated[1],
        world.position[2] + rotated[2]
      ],
      rotation: multiplyMat3(world.rotation, eulerDegToMatrix(node.frame.rotationDeg))
    };
  }
  return world;
}

/** 第 4 条：改父级（环检测）。 */
export const componentReparent: CommandSpec<ComponentReparentPayload> = {
  type: 'component.reparent',
  parsePayload(payload) {
    const raw = payload['newParentId'];
    let newParentId: ComponentId | null = null;
    if (raw !== undefined && raw !== null) {
      if (typeof raw !== 'string' || raw.length === 0) {
        throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.newParentId 必须是字符串或 null' });
      }
      newParentId = raw;
    }
    return {
      componentId: payloadString(payload, 'componentId'),
      newParentId,
      keepWorldTransform: booleanOr(payload, 'keepWorldTransform', false)
    };
  },
  validate(document, payload) {
    if (document.components[payload.componentId] === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `部件 ${payload.componentId} 不存在`,
        refs: { componentId: payload.componentId }
      });
    }
    if (payload.newParentId !== null && document.components[payload.newParentId] === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `目标父级 ${payload.newParentId} 不存在`,
        refs: { componentId: payload.newParentId }
      });
    }
    if (wouldCreateCycle(document, payload.componentId, payload.newParentId)) {
      throw new FastLDAError({
        code: 'E_CYCLE',
        message: '不能把部件移到自己的子级下',
        refs: { componentId: payload.componentId }
      });
    }
  },
  apply(draft, payload) {
    const component = draft.components[payload.componentId] as Component;
    if (payload.keepWorldTransform) {
      const local = localFrameUnder(draft, component, payload.newParentId);
      component.frame.position = local.position;
      component.frame.rotationDeg = local.rotationDeg;
    }
    component.parentId = payload.newParentId;
    component.order = nextOrderIn(draft, payload.newParentId, [component.id]);
    if (payload.newParentId === null && !draft.rootOrder.includes(component.id)) {
      draft.rootOrder.push(component.id);
    }
  },
  affected(_document, payload) {
    return payload.newParentId === null
      ? [payload.componentId]
      : [payload.componentId, payload.newParentId];
  },
  describe(payload) {
    return payload.newParentId === null ? '移到顶层' : '改父级';
  }
};

// ───────────────────────────── component.set_frame ─────────────────────────────

export interface ComponentSetFramePayload {
  componentId: ComponentId;
  frame: Partial<ComponentFrame>;
}

/** 第 5 条：位置/朝向/缩放（**拖动的落点命令**）。 */
export const componentSetFrame: CommandSpec<ComponentSetFramePayload> = {
  type: 'component.set_frame',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    return {
      componentId,
      frame: parsePartialFrame(payload, 'frame', { componentId })
    };
  },
  validate(document, payload) {
    const component = document.components[payload.componentId];
    if (component === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `部件 ${payload.componentId} 不存在`,
        refs: { componentId: payload.componentId }
      });
    }
    if (payload.frame.scale !== undefined) assertScaleAllowed(component, payload.frame.scale);
  },
  apply(draft, payload) {
    const component = draft.components[payload.componentId] as Component;
    if (payload.frame.position !== undefined) component.frame.position = [...payload.frame.position] as Vec3;
    if (payload.frame.rotationDeg !== undefined) {
      component.frame.rotationDeg = [...payload.frame.rotationDeg] as Vec3;
    }
    if (payload.frame.scale !== undefined) component.frame.scale = [...payload.frame.scale] as Vec3;
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe(payload) {
    if (payload.frame.scale !== undefined && payload.frame.position === undefined) return '缩放';
    if (payload.frame.rotationDeg !== undefined && payload.frame.position === undefined) return '旋转';
    return '移动';
  }
};

// ───────────────────────────── component.set_param(s) ─────────────────────────────

export interface SetParamItem {
  componentId: ComponentId;
  param: string;
  value: unknown;
  force: boolean;
}

export interface ComponentSetParamPayload {
  items: SetParamItem[];
  source: 'manual';
}

function parseSetParamItems(payload: Record<string, unknown>): SetParamItem[] {
  const raw = payload['items'] ?? [payload];
  if (!Array.isArray(raw)) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.items 必须是数组' });
  }
  return raw.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.items 的每一项必须是对象' });
    }
    const record = item as Record<string, unknown>;
    const componentId = payloadString(record, 'componentId');
    const param = payloadString(record, 'param', { componentId });
    if (!Object.prototype.hasOwnProperty.call(record, 'value')) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: 'payload 缺少 value',
        refs: { componentId, param }
      });
    }
    return {
      componentId,
      param,
      value: record['value'],
      force: optionalBoolean(record, 'force') ?? false
    };
  });
}

function validateSetParamItem(
  document: FastLDADocument,
  item: SetParamItem,
  ctx: CommandContext
): void {
  const component = document.components[item.componentId];
  if (component === undefined) {
    throw new FastLDAError({
      code: 'E_UNKNOWN_COMPONENT',
      message: `部件 ${item.componentId} 不存在`,
      refs: { componentId: item.componentId, param: item.param }
    });
  }
  if (item.param === 'id' || item.param === 'type' || item.param === 'schema') {
    throw new FastLDAError({
      code: 'E_IMMUTABLE_FIELD',
      message: `${item.param} 不可修改`,
      refs: { componentId: item.componentId, param: item.param }
    });
  }
  assertParamValue(item.componentId, item.param, item.value);
  if (item.param === 'bladeCount' && (component.type === 'rot' || component.type === 'prop')) {
    if (!Number.isInteger(item.value) || (item.value as number) < 2 || (item.value as number) > 6) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: '桨叶数量必须是 2–6 的整数',
        refs: { componentId: item.componentId, param: item.param }
      });
    }
  }

  const controlling = linksControllingParam(document, item.componentId, item.param);
  if (controlling.length > 0) {
    if (!item.force) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: `参数 ${item.param} 由链接控制，请先断开链接或显式 force 覆盖`,
        refs: { componentId: item.componentId, param: item.param, linkId: controlling[0]?.id }
      });
    }
    ctx.warn(
      'W_LINK_OVERRIDDEN',
      { componentId: item.componentId, param: item.param, linkId: controlling[0]?.id },
      `参数 ${item.param} 已用手工值覆盖链接值`
    );
  }

  // 翼型引用必须存在（I12 的早期版本，给更准确的错误码）
  if (item.param === 'airfoilId') {
    if (typeof item.value !== 'string' || document.airfoils[item.value] === undefined) {
      throw new FastLDAError({
        code: 'E_AIRFOIL_MISSING',
        message: `翼型 ${String(item.value)} 不存在`,
        refs: { componentId: item.componentId, param: item.param }
      });
    }
  }
}

function applySetParamItem(draft: FastLDADocument, item: SetParamItem): void {
  const component = draft.components[item.componentId];
  if (component === undefined) return;
  component.params[item.param] = item.value as never;
  component.paramSources[item.param] = manualSource();
}

/** 第 6 条：单参数（载荷与 `component.set_params` 同构，便于"一次一个事务"）。 */
export const componentSetParam: CommandSpec<ComponentSetParamPayload> = {
  type: 'component.set_param',
  parsePayload(payload) {
    return { items: parseSetParamItems(payload), source: 'manual' };
  },
  validate(document, payload, ctx) {
    for (const item of payload.items) validateSetParamItem(document, item, ctx);
  },
  apply(draft, payload) {
    for (const item of payload.items) applySetParamItem(draft, item);
  },
  affected(_document, payload) {
    return [...new Set(payload.items.map((item) => item.componentId))];
  },
  describe(payload) {
    const first = payload.items[0];
    if (first === undefined) return '修改参数';
    return payload.items.length === 1 ? `修改参数 ${first.param}` : `批量修改 ${payload.items.length} 个参数`;
  }
};

/** 第 7 条：批量（"让这两个机臂等长"、AI 批量改参）。 */
export const componentSetParams: CommandSpec<ComponentSetParamPayload> = {
  type: 'component.set_params',
  parsePayload(payload) {
    const items = parseSetParamItems(payload);
    if (items.length === 0) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: 'payload.items 不能为空' });
    }
    return { items, source: 'manual' };
  },
  validate(document, payload, ctx) {
    for (const item of payload.items) validateSetParamItem(document, item, ctx);
  },
  apply(draft, payload) {
    for (const item of payload.items) applySetParamItem(draft, item);
  },
  affected(_document, payload) {
    return [...new Set(payload.items.map((item) => item.componentId))];
  },
  describe(payload) {
    return `批量修改 ${payload.items.length} 个参数`;
  }
};

// ───────────────────────────── component.rename ─────────────────────────────

export interface ComponentRenamePayload {
  componentId: ComponentId;
  name: string;
}

/** 第 8 条：改名（不改 id）。 */
export const componentRename: CommandSpec<ComponentRenamePayload> = {
  type: 'component.rename',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const name = payloadString(payload, 'name', { componentId }).trim();
    if (name.length === 0) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: '名称不能为空',
        refs: { componentId }
      });
    }
    return { componentId, name };
  },
  validate(document, payload) {
    if (document.components[payload.componentId] === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `部件 ${payload.componentId} 不存在`,
        refs: { componentId: payload.componentId }
      });
    }
  },
  apply(draft, payload) {
    const component = draft.components[payload.componentId];
    if (component !== undefined) component.name = payload.name;
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe(payload) {
    return `重命名为「${payload.name}」`;
  }
};

// ───────────────────────────── component.clone ─────────────────────────────

export interface ComponentClonePayload {
  componentIds: ComponentId[];
  relationPolicy: 'keep' | 'break';
  linkPolicy: 'instance' | 'independent';
  /** 镜像单部件时关闭；普通复制默认包含子树。 */
  includeChildren?: boolean;
  offset?: Vec3;
}

/** 第 9 条：复制（"复制后仍保留关系"）。 */
export const componentClone: CommandSpec<ComponentClonePayload> = {
  type: 'component.clone',
  parsePayload(payload) {
    const result: ComponentClonePayload = {
      componentIds: payloadStringArray(payload, 'componentIds', { nonEmpty: true }),
      relationPolicy: payloadEnum(payload, 'relationPolicy', ['keep', 'break'] as const, {
        fallback: 'break'
      }),
      linkPolicy: payloadEnum(payload, 'linkPolicy', ['instance', 'independent'] as const, {
        fallback: 'independent'
      }),
      includeChildren: payload['includeChildren'] !== false
    };
    const offset = optionalVec3(payload, 'offset');
    if (offset !== undefined) result.offset = offset;
    return result;
  },
  validate(document, payload) {
    for (const id of payload.componentIds) {
      if (document.components[id] === undefined) {
        throw new FastLDAError({
          code: 'E_UNKNOWN_COMPONENT',
          message: `要复制的部件 ${id} 不存在`,
          refs: { componentId: id }
        });
      }
    }
  },
  apply(draft, payload, ctx) {
    const offset = payload.offset ?? [0, 0, 0];
    const idMap = new Map<ComponentId, ComponentId>();
    for (const rootId of payload.componentIds) {
      const snapshot = payload.includeChildren === false ? [draft.components[rootId] as Component] : snapshotSubtree(draft, rootId);
      for (const original of snapshot) {
        const cloneId = ctx.idFactory(original.type);
        idMap.set(original.id, cloneId);
      }
    }
    for (const rootId of payload.componentIds) {
      const snapshot = payload.includeChildren === false ? [draft.components[rootId] as Component] : snapshotSubtree(draft, rootId);
      for (const original of snapshot) {
        const cloneId = idMap.get(original.id);
        if (cloneId === undefined) continue;
        const parentId = original.id === rootId
          ? draft.components[rootId]?.parentId ?? null
          : idMap.get(original.parentId ?? '') ?? original.parentId;
        const isRoot = original.id === rootId;
        const clone: Component = {
          ...original,
          id: cloneId,
          parentId,
          order: nextOrderIn(draft, parentId),
          frame: {
            position: isRoot
              ? [
                  original.frame.position[0] + offset[0],
                  original.frame.position[1] + offset[1],
                  original.frame.position[2] + offset[2]
                ]
              : [...original.frame.position] as Vec3,
            rotationDeg: [...original.frame.rotationDeg] as Vec3
          },
          params: { ...original.params },
          paramSources: { ...original.paramSources }
        };
        if (original.frame.scale !== undefined) clone.frame.scale = [...original.frame.scale] as Vec3;
        if (original.tags !== undefined) clone.tags = [...original.tags];
        draft.components[cloneId] = clone;
        if (parentId === null) draft.rootOrder.push(cloneId);
        ctx.created.set(`${original.id}:copy`, cloneId);
      }
    }

    // relationPolicy:'keep' —— 把副本加入同一关系（成员顺序保持"源成员在前"）
    if (payload.relationPolicy === 'keep') {
      for (const relationId of Object.keys(draft.relations).sort()) {
        const relation = draft.relations[relationId];
        if (relation === undefined) continue;
        const clonedMembers = relation.memberIds
          .map((id) => (payload.componentIds.includes(id) ? idMap.get(id) : undefined))
          .filter((id): id is ComponentId => typeof id === 'string');
        if (clonedMembers.length === 0) continue;
        if (clonedMembers.length !== relation.memberIds.length) {
          ctx.warn(
            'W_RELATION_KEPT_PARTIAL',
            { relationId, componentId: clonedMembers[0] },
            `布局关系 ${relationId} 只复制了部分成员，副本未加入该关系`
          );
          continue;
        }
        relation.memberIds = [...relation.memberIds, ...clonedMembers];
      }
    }

    // linkPolicy:'instance' —— 复制指向副本参数的链接
    if (payload.linkPolicy === 'instance') {
      for (const linkId of Object.keys(draft.links).sort()) {
        const link = draft.links[linkId];
        if (link === undefined) continue;
        const targetClone = idMap.get(link.to.componentId);
        if (targetClone === undefined) continue;
        if (link.from.scope === 'component') {
          const sourceClone = idMap.get(link.from.componentId);
          if (sourceClone === undefined) continue;
          const newId = ctx.idFactory('lnk');
          draft.links[newId] = {
            ...link,
            id: newId,
            from: { scope: 'component', componentId: sourceClone, param: link.from.param },
            to: { componentId: targetClone, param: link.to.param },
            createdBy: 'component.clone'
          };
          draft.components[targetClone]!.paramSources[link.to.param] = linkSource(newId);
          continue;
        }
        const newId = ctx.idFactory('lnk');
        draft.links[newId] = {
          ...link,
          id: newId,
          to: { componentId: targetClone, param: link.to.param },
          createdBy: 'component.clone'
        };
        draft.components[targetClone]!.paramSources[link.to.param] = linkSource(newId);
      }
    }
  },
  affected(_document, payload) {
    return [...payload.componentIds];
  },
  describe(payload) {
    return payload.componentIds.length === 1 ? '复制部件' : `复制 ${payload.componentIds.length} 个部件`;
  }
};

// ───────────────────────────── component.set_mount ─────────────────────────────

export interface ComponentSetMountPayload {
  componentId: ComponentId;
  mount: ComponentMount;
}

/** 第 15 条：改安装意图（**不移动任何几何**）。 */
export const componentSetMount: CommandSpec<ComponentSetMountPayload> = {
  type: 'component.set_mount',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const raw = payloadObject(payload, 'mount', { refs: { componentId } });
    const mount: ComponentMount = {};
    const parentAnchor = optionalString(raw, 'parentAnchor');
    if (parentAnchor !== undefined) mount.parentAnchor = parentAnchor;
    const ownAnchor = optionalString(raw, 'ownAnchor');
    if (ownAnchor !== undefined) mount.ownAnchor = ownAnchor;
    const mode = optionalString(raw, 'mode');
    if (mode !== undefined) {
      if (mode !== 'free' && mode !== 'anchored') {
        throw new FastLDAError({
          code: 'E_SCHEMA',
          message: 'mount.mode 取值必须是 free | anchored',
          refs: { componentId }
        });
      }
      mount.mode = mode;
    }
    const tolerance = optionalNumberOf(raw, 'toleranceMm', { componentId });
    if (tolerance !== undefined) mount.toleranceMm = tolerance;
    const unbound = optionalBoolean(raw, 'unbound', { componentId });
    if (unbound !== undefined) mount.unbound = unbound;
    return { componentId, mount };
  },
  validate(document, payload) {
    if (document.components[payload.componentId] === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `部件 ${payload.componentId} 不存在`,
        refs: { componentId: payload.componentId }
      });
    }
    if (payload.mount.toleranceMm !== undefined && payload.mount.toleranceMm < 0) {
      throw new FastLDAError({
        code: 'E_INVALID_PARAM',
        message: '安装容差不能为负',
        refs: { componentId: payload.componentId }
      });
    }
  },
  apply(draft, payload) {
    const component = draft.components[payload.componentId];
    if (component === undefined) return;
    component.mount = { ...payload.mount };
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe(payload) {
    return payload.mount.mode === 'anchored' ? '指定安装点' : '修改安装意图';
  }
};

function optionalNumberOf(
  payload: Record<string, unknown>,
  key: string,
  refs?: { componentId?: string }
): number | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: `${key} 必须是有限数`, refs });
  }
  return value;
}

/** 供事务层复用的辅助：某部件的全部后代（删除/复制/关系派生都可能需要）。 */
export function descendantsOf(document: FastLDADocument, id: ComponentId): ComponentId[] {
  return descendantIdsOf(document, id);
}

/** 供事务层复用：合法 frame 值校验。 */
export function isValidFrame(frame: Partial<ComponentFrame>): boolean {
  if (frame.position !== undefined && !isFiniteVec3(frame.position)) return false;
  if (frame.rotationDeg !== undefined && !isFiniteVec3(frame.rotationDeg)) return false;
  if (frame.scale !== undefined && !isFiniteVec3(frame.scale)) return false;
  return true;
}
