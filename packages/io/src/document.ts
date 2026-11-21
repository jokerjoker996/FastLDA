/**
 * 设计文档 → 规范化只读快照（交换与校验的唯一输入视图）。
 *
 * 同时接受两种在报告中出现过的写法（05 §5.1 与 01 §5.3），避免因契约实现差异丢数据：
 * - `components`: `Record<id, Component>`（01 决策 D5）或 `Component[]`（05 样例）；
 * - `assets`: `Record<id, PartAsset>` 或 `PartAsset[]`；
 * - `anchors`: `Record<string, Vec3>`（01）或 `Record<string, {position, direction?, role?}>`（02/05），
 *   并兼容 `anchorDirs` / `anchorRoles` 两张旁表（05 §5.5 第 5 条）。
 *
 * 本模块只做只读投影，**不修改文档、不补默认值到文档**（未知字段原样保留由 json.cloneJson 保证）。
 */

import { computeDocHash, isPlainObject, readBoolean, readNumber, readString } from './json';
import {
  aabbFromArray,
  aabbFromPoints,
  applyTransform,
  composeTransform,
  IDENTITY_TRANSFORM,
  isVec3,
  transformAabb,
  type Aabb,
} from './math';
import type {
  AnchorView,
  AssetMeasureView,
  AssetView,
  ComponentView,
  DesignSnapshot,
  FrameView,
  MountIntentView,
  PartGeometry,
  RigidTransform,
  Vec3,
} from './types';

export interface NormalizeResult {
  ok: boolean;
  snapshot?: DesignSnapshot;
  error?: { code: string; message: string };
}

function asVec3(value: unknown): Vec3 | null {
  if (isVec3(value)) return [value[0], value[1], value[2]];
  if (Array.isArray(value) && value.length >= 3) {
    const [x, y, z] = value;
    const n = [readNumber(x), readNumber(y), readNumber(z)];
    if (n.every((v) => v !== null)) return [n[0] as number, n[1] as number, n[2] as number];
  }
  if (isPlainObject(value)) {
    const x = readNumber(value.x);
    const y = readNumber(value.y);
    const z = readNumber(value.z);
    if (x !== null && y !== null && z !== null) return [x, y, z];
  }
  return null;
}

function asFrame(value: unknown): FrameView {
  const obj = isPlainObject(value) ? value : {};
  const position = asVec3(obj.position) ?? [0, 0, 0];
  const rotationDeg = asVec3(obj.rotationDeg) ?? [0, 0, 0];
  const scale = asVec3(obj.scale);
  return scale ? { position, rotationDeg, scale } : { position, rotationDeg };
}

function normalizeAnchors(raw: unknown, dirs: unknown, roles: unknown): Record<string, AnchorView> {
  const out: Record<string, AnchorView> = {};
  const dirMap = isPlainObject(dirs) ? dirs : {};
  const roleMap = isPlainObject(roles) ? roles : {};
  if (isPlainObject(raw)) {
    for (const key of Object.keys(raw)) {
      const entry = raw[key];
      if (isVec3(entry)) {
        const direction = asVec3(dirMap[key]) ?? undefined;
        const role = readString(roleMap[key]);
        out[key] = direction ? { position: [entry[0], entry[1], entry[2]], direction, role } : { position: [entry[0], entry[1], entry[2]], role };
        continue;
      }
      if (isPlainObject(entry)) {
        const position = asVec3(entry.position) ?? [0, 0, 0];
        const direction = asVec3(entry.direction) ?? undefined;
        const role = readString(entry.role);
        const view: AnchorView = { position };
        if (direction) view.direction = direction;
        if (role) view.role = role;
        out[key] = view;
      }
    }
  }
  return out;
}

function normalizeMeasure(raw: unknown): AssetMeasureView | undefined {
  if (!isPlainObject(raw)) return undefined;
  const measure: AssetMeasureView = {};
  const bbox = raw.bboxAabbMm;
  if (Array.isArray(bbox) && bbox.length === 6) {
    const nums = bbox.map((v) => readNumber(v));
    if (nums.every((v) => v !== null)) measure.bboxAabbMm = nums as number[];
  }
  const tip = readNumber(raw.tipPathRadiusMm);
  if (tip !== null) measure.tipPathRadiusMm = tip;
  const tri = readNumber(raw.triCount);
  if (tri !== null) measure.triCount = tri;
  const watertight = readBoolean(raw.watertight);
  if (watertight !== undefined) measure.watertight = watertight;
  const volume = readNumber(raw.volumeMm3);
  if (volume !== null) measure.volumeMm3 = volume;
  const quality = readString(raw.volumeQuality);
  if (quality) measure.volumeQuality = quality;
  const nonManifold = readNumber(raw.nonManifoldEdgeCount);
  if (nonManifold !== null) measure.nonManifoldEdgeCount = nonManifold;
  const degenerate = readNumber(raw.degenerateTriangleCount);
  if (degenerate !== null) measure.degenerateTriangleCount = degenerate;
  const boundary = readNumber(raw.boundaryEdges);
  if (boundary !== null) measure.boundaryEdges = boundary;
  const upAxis = readString(raw.upAxis);
  if (upAxis) measure.upAxis = upAxis;
  return measure;
}

function normalizeLicense(raw: unknown): AssetView['license'] {
  if (!isPlainObject(raw)) return undefined;
  return {
    name: readString(raw.name),
    spdx: readString(raw.spdx),
    author: readString(raw.author),
    url: readString(raw.url),
    status: readString(raw.status),
    redistributable: readBoolean(raw.redistributable),
    recordedAt: readString(raw.recordedAt),
  };
}

function eachEntry<T>(raw: unknown, build: (value: unknown, id: string) => T | null): T[] {
  const out: T[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isPlainObject(item)) continue;
      const id = readString(item.id) ?? '';
      const built = build(item, id);
      if (built) out.push(built);
    }
    return out;
  }
  if (isPlainObject(raw)) {
    for (const id of Object.keys(raw)) {
      const built = build(raw[id], id);
      if (built) out.push(built);
    }
  }
  return out;
}

/** 文档规范化：任何输入都返回结构化结果，不抛异常。 */
export function normalizeDocument(document: unknown): NormalizeResult {
  if (!isPlainObject(document)) {
    return { ok: false, error: { code: 'E_SCHEMA', message: '设计文档必须是 JSON 对象' } };
  }
  const schema = readString(document.schema) ?? '';
  if (schema !== 'fastlda.design/v1') {
    return { ok: false, error: { code: 'E_SCHEMA', message: `不支持的文档 schema：${schema || '(缺失)'}` } };
  }
  const schemaVersion = readNumber(document.schemaVersion) ?? 1;

  const assets = eachEntry<AssetView>(document.assets, (value, id) => {
    const obj = isPlainObject(value) ? value : {};
    const assetId = readString(obj.id) ?? id;
    if (!assetId) return null;
    const view: AssetView = {
      id: assetId,
      anchors: normalizeAnchors(obj.anchors, obj.anchorDirs, obj.anchorRoles),
    };
    const category = readString(obj.category);
    if (category) view.category = category;
    const units = readString(obj.units);
    if (units) view.units = units;
    const originPolicy = readString(obj.originPolicy) ?? readString(obj.originMode);
    if (originPolicy) view.originPolicy = originPolicy;
    const measure = normalizeMeasure(obj.measure);
    if (measure) view.measure = measure;
    const license = normalizeLicense(obj.license);
    if (license) view.license = license;
    const contentHash = readString(obj.contentHash) ?? readString(obj.assetHash) ?? readString(obj.sha256);
    if (contentHash) view.contentHash = contentHash;
    return view;
  });

  const components = eachEntry<ComponentView>(document.components, (value, id) => {
    const obj = isPlainObject(value) ? value : {};
    const componentId = readString(obj.id) ?? id;
    if (!componentId) return null;
    const type = readString(obj.type) ?? 'misc';
    const mountRaw = isPlainObject(obj.mount) ? obj.mount : {};
    const anchorMount = normalizeAnchors(obj.anchors, obj.anchorDirs, obj.anchorRoles);
    const mount: MountIntentView = {};
    const parentAnchor = readString(mountRaw.parentAnchor);
    if (parentAnchor) mount.parentAnchor = parentAnchor;
    const ownAnchor = readString(mountRaw.ownAnchor);
    if (ownAnchor) mount.ownAnchor = ownAnchor;
    const mode = readString(mountRaw.mode);
    if (mode === 'free' || mode === 'anchored') mount.mode = mode;
    const toleranceMm = readNumber(mountRaw.toleranceMm);
    if (toleranceMm !== null) mount.toleranceMm = toleranceMm;
    const unbound = readBoolean(mountRaw.unbound);
    if (unbound !== undefined) mount.unbound = unbound;

    const boundRaw = readBoolean(obj.bound);
    const hasMountAnchor = Boolean(anchorMount.mount);
    const bound = boundRaw ?? (mount.unbound === true ? false : hasMountAnchor || mount.mode !== 'free');

    const view: ComponentView = {
      id: componentId,
      type,
      name: readString(obj.name) ?? componentId,
      parentId: readString(obj.parentId) ?? null,
      order: readNumber(obj.order) ?? 0,
      frame: asFrame(obj.frame),
      params: isPlainObject(obj.params) ? obj.params : {},
      anchors: anchorMount,
      bound,
    };
    const role = readString(obj.role);
    if (role) view.role = role;
    const visible = readBoolean(obj.visible);
    if (visible !== undefined) view.visible = visible;
    const assetId = readString(obj.assetId);
    if (assetId) view.assetId = assetId;
    if (Object.keys(mount).length > 0) view.mount = mount;
    if (Array.isArray(obj.tags)) {
      const tags = obj.tags.filter((t): t is string => typeof t === 'string');
      if (tags.length > 0) view.tags = tags;
    }
    return view;
  });

  const unitsRaw = isPlainObject(document.units) ? document.units : {};
  const axesRaw = isPlainObject(document.axes) ? document.axes : {};
  const metaRaw = isPlainObject(document.meta) ? document.meta : {};
  const rootOrderRaw = Array.isArray(document.rootOrder) ? document.rootOrder : [];
  const rootOrder = rootOrderRaw.filter((v): v is string => typeof v === 'string');

  const snapshot: DesignSnapshot = {
    schema,
    schemaVersion,
    revision: readNumber(document.revision) ?? 0,
    documentId: readString(document.documentId) ?? '',
    units: {
      length: readString(unitsRaw.length) ?? '',
      angle: readString(unitsRaw.angle) ?? '',
    },
    axes: {
      forward: readString(axesRaw.forward) ?? '',
      right: readString(axesRaw.right) ?? '',
      up: readString(axesRaw.up) ?? '',
    },
    meta: {
      name: readString(metaRaw.name) ?? '',
      appVersion: readString(metaRaw.appVersion),
      createdAtMs: readNumber(metaRaw.createdAtMs) ?? undefined,
      description: readString(metaRaw.description),
    },
    components,
    assets,
    airfoils: isPlainObject(document.airfoils) ? (document.airfoils as Record<string, unknown>) : {},
    relations: Array.isArray(document.relations) ? document.relations : isPlainObject(document.relations) ? Object.values(document.relations) : [],
    links: Array.isArray(document.links) ? document.links : isPlainObject(document.links) ? Object.values(document.links) : [],
    rootOrder,
    docHash: readString(document.docHash) ?? undefined,
  };

  return { ok: true, snapshot };
}

export function findComponent(snapshot: DesignSnapshot, id: string): ComponentView | undefined {
  return snapshot.components.find((c) => c.id === id);
}

export function findAsset(snapshot: DesignSnapshot, id: string | undefined): AssetView | undefined {
  if (!id) return undefined;
  return snapshot.assets.find((a) => a.id === id);
}

/** 部件有效锚点：部件自带优先，其次资产锚点（05 §5.5 第 2 条）。 */
export function effectiveAnchors(snapshot: DesignSnapshot, component: ComponentView): Record<string, AnchorView> {
  const asset = findAsset(snapshot, component.assetId);
  const out: Record<string, AnchorView> = {};
  if (asset) {
    for (const key of Object.keys(asset.anchors)) out[key] = asset.anchors[key];
  }
  for (const key of Object.keys(component.anchors)) out[key] = component.anchors[key];
  return out;
}

/** 父级链（从根到自身，不含自身）。存在环或缺失父级时返回已遍历部分并由调用方判定。 */
export function parentChain(snapshot: DesignSnapshot, id: string): { chain: ComponentView[]; missingParentId?: string; cycle: boolean } {
  const byId = new Map(snapshot.components.map((c) => [c.id, c]));
  const chain: ComponentView[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && current.parentId) {
    if (seen.has(current.parentId)) return { chain, cycle: true };
    seen.add(current.parentId);
    const parent = byId.get(current.parentId);
    if (!parent) return { chain, missingParentId: current.parentId, cycle: false };
    chain.unshift(parent);
    current = parent;
  }
  return { chain, cycle: false };
}

/** 世界变换（父级链复合；缺失父级时以其自身 frame 作为根）。 */
export function worldTransform(snapshot: DesignSnapshot, id: string): RigidTransform {
  const byId = new Map(snapshot.components.map((c) => [c.id, c]));
  const stack: ComponentView[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    stack.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  let tr: RigidTransform = IDENTITY_TRANSFORM;
  for (const component of stack) {
    tr = composeTransform(tr, component.frame);
  }
  return tr;
}

export function worldTransforms(snapshot: DesignSnapshot): Map<string, RigidTransform> {
  const out = new Map<string, RigidTransform>();
  for (const component of snapshot.components) {
    out.set(component.id, worldTransform(snapshot, component.id));
  }
  return out;
}

export interface PartBox {
  componentId: string;
  local: Aabb;
  world: Aabb;
  /** 数据来源：几何层 / 资产 measure / 不可用。 */
  source: 'geometry' | 'measure' | 'none';
  triCount: number | null;
  watertight: boolean | null;
  volumeQuality: string;
}

/** 计算每个部件的局部/世界包围盒（导入导出与检查共用，唯一入口）。 */
export function computePartBoxes(
  snapshot: DesignSnapshot,
  parts: PartGeometry[] | undefined,
  transforms?: Map<string, RigidTransform>,
): Map<string, PartBox> {
  const out = new Map<string, PartBox>();
  const world = transforms ?? worldTransforms(snapshot);
  const geometryById = new Map<string, PartGeometry>();
  if (parts) {
    for (const part of parts) geometryById.set(part.componentId, part);
  }
  for (const component of snapshot.components) {
    const tr = world.get(component.id) ?? IDENTITY_TRANSFORM;
    const geometry = geometryById.get(component.id);
    const asset = findAsset(snapshot, component.assetId);
    const measure = geometry?.measure ?? asset?.measure;
    let local: Aabb | null = null;
    let source: PartBox['source'] = 'none';
    if (geometry && geometry.positions.length >= 3) {
      local = aabbFromPoints(geometry.positions);
      source = 'geometry';
    } else if (measure?.bboxAabbMm) {
      local = aabbFromArray(measure.bboxAabbMm);
      source = local ? 'measure' : 'none';
    }
    if (!local) continue;
    const triCount =
      measure?.triCount ??
      (geometry?.indices && geometry.indices.length > 0
        ? Math.floor(geometry.indices.length / 3)
        : geometry
          ? Math.floor(geometry.positions.length / 9)
          : null);
    out.set(component.id, {
      componentId: component.id,
      local,
      world: transformAabb(tr, local),
      source,
      triCount,
      watertight: measure?.watertight ?? null,
      volumeQuality: measure?.volumeQuality ?? 'unavailable',
    });
  }
  return out;
}

/** 部件锚点的世界坐标。 */
export function anchorWorld(tr: RigidTransform, anchor: AnchorView): { position: Vec3; direction: Vec3 | null } {
  return {
    position: applyTransform(tr, anchor.position),
    direction: anchor.direction ? transformDirectionSafe(tr, anchor.direction) : null,
  };
}

function transformDirectionSafe(tr: RigidTransform, d: Vec3): Vec3 {
  return [
    tr.r[0] * d[0] + tr.r[1] * d[1] + tr.r[2] * d[2],
    tr.r[3] * d[0] + tr.r[4] * d[1] + tr.r[5] * d[2],
    tr.r[6] * d[0] + tr.r[7] * d[1] + tr.r[8] * d[2],
  ];
}

/** 文档哈希（05 §5.1 第 4、5 条）。 */
export function docHashOf(document: unknown): string {
  return computeDocHash(document);
}

/** 顶层部件（按 rootOrder，缺省按数组顺序）。 */
export function topLevelComponents(snapshot: DesignSnapshot): ComponentView[] {
  const roots = snapshot.components.filter((c) => c.parentId === null);
  if (snapshot.rootOrder.length === 0) return roots.sort((a, b) => a.order - b.order);
  const orderIndex = new Map(snapshot.rootOrder.map((id, index) => [id, index]));
  return roots.sort((a, b) => (orderIndex.get(a.id) ?? 1e9) - (orderIndex.get(b.id) ?? 1e9));
}
