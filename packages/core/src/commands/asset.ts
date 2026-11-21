/**
 * 资产命令（01 §6.2 第 14 条）：`asset.register` / `asset.replace_component_asset`。
 *
 * 许可随资产走（输入设计文档 §6.1）：**无 `license` 或 `contentHash` 的资产不允许入库**。
 * `calibration` 块定义见 01 §5.6.3，规范化顺序固定：
 * 读文件 → 单位换算 mm → upAxis 换算 Z-up → uniformScale → rotationDeg → originPolicy 平移 →
 * 写 anchors（内部 mm 系） → 校验 → **最后**计算 contentHash。
 */
import type {
  AssetCalibration,
  ComponentId,
  FastLDADocument,
  PartAsset,
  Vec3
} from '@fastlda/contracts';
import { COMPONENT_ID_PREFIXES, FastLDAError, isFiniteVec3 } from '@fastlda/contracts';
import type { CommandSpec } from './spec.js';
import {
  optionalObject,
  optionalVec3,
  payloadObject,
  payloadString
} from './spec.js';
import { manualSource } from '../document.js';

/** 解析 `LicenseInfo`。 */
function parseLicense(raw: Record<string, unknown>, ctxRefs?: { assetId?: string }) {
  const name = payloadString(raw, 'name', ctxRefs);
  const license: { name: string; url?: string; attribution?: string } = { name };
  const url = raw['url'];
  if (typeof url === 'string') license.url = url;
  const attribution = raw['attribution'];
  if (typeof attribution === 'string') license.attribution = attribution;
  if (name.trim().length === 0) {
    throw new FastLDAError({ code: 'E_INVARIANT', message: '资产缺少许可名称' });
  }
  return license;
}

/** 解析 anchors 表。 */
function parseAnchors(raw: unknown): Record<string, Vec3> {
  const anchors: Record<string, Vec3> = {};
  if (raw === undefined || raw === null) return anchors;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FastLDAError({ code: 'E_SCHEMA', message: '资产 anchors 必须是对象' });
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isFiniteVec3(value)) {
      throw new FastLDAError({ code: 'E_SCHEMA', message: `资产锚点 ${key} 必须是 [x,y,z]` });
    }
    anchors[key] = [value[0], value[1], value[2]];
  }
  return anchors;
}

/** 解析一个完整的资产对象。 */
export function parsePartAsset(raw: Record<string, unknown>): PartAsset {
  const id = payloadString(raw, 'id', undefined);
  const category = payloadString(raw, 'category', { assetId: id });
  if (!(COMPONENT_ID_PREFIXES as readonly string[]).includes(category)) {
    throw new FastLDAError({
      code: 'E_SCHEMA',
      message: `资产 category 必须是 ${COMPONENT_ID_PREFIXES.join(' | ')}`,
      refs: { assetId: id }
    });
  }
  const sourceRaw = raw['source'];
  const source = sourceRaw === 'user' || sourceRaw === 'ai' || sourceRaw === 'standard'
    ? sourceRaw
    : undefined;
  if (source === undefined) {
    throw new FastLDAError({
      code: 'E_SCHEMA',
      message: '资产 source 必须是 standard | user | ai',
      refs: { assetId: id }
    });
  }
  const units = raw['units'] ?? 'mm';
  if (units !== 'mm') {
    throw new FastLDAError({
      code: 'E_SCHEMA',
      message: '资产入库后单位必须是 mm（换算在导入边界完成）',
      refs: { assetId: id }
    });
  }
  const licenseRaw = payloadObject(raw, 'license', { refs: { assetId: id } });
  const contentHash = payloadString(raw, 'contentHash', { assetId: id });
  const asset: PartAsset = {
    id,
    category: category as PartAsset['category'],
    source,
    modelUri: payloadString(raw, 'modelUri', { assetId: id }),
    units: 'mm',
    originPolicy: typeof raw['originPolicy'] === 'string' ? raw['originPolicy'] : 'hub_center',
    anchors: parseAnchors(raw['anchors']),
    license: parseLicense(licenseRaw, { assetId: id }),
    contentHash
  };
  const spinAxis = optionalVec3(raw, 'spinAxis', { assetId: id });
  if (spinAxis !== undefined) asset.spinAxis = spinAxis;
  const paramsSchema = optionalObject(raw, 'paramsSchema');
  if (paramsSchema !== undefined) {
    const parsed: NonNullable<PartAsset['paramsSchema']> = {};
    for (const [key, value] of Object.entries(paramsSchema)) {
      if (typeof value !== 'object' || value === null) continue;
      const record = value as Record<string, unknown>;
      const def = record['default'];
      if (typeof def !== 'number' || !Number.isFinite(def)) continue;
      parsed[key] = {
        default: def,
        mode: typeof record['mode'] === 'string' ? record['mode'] : 'std',
        ...(typeof record['min'] === 'number' ? { min: record['min'] } : {}),
        ...(typeof record['max'] === 'number' ? { max: record['max'] } : {})
      };
    }
    asset.paramsSchema = parsed;
  }
  return asset;
}

/** 解析校准块（供 `asset.register` 与 `asset.replace_component_asset` 共用）。 */
export function parseCalibration(raw: Record<string, unknown>): AssetCalibration {
  const unitsRaw = raw['units'];
  const units = unitsRaw === 'mm' || unitsRaw === 'm' || unitsRaw === 'cm' || unitsRaw === 'in'
    ? unitsRaw
    : 'mm';
  const upAxisRaw = raw['upAxis'];
  const upAxis = upAxisRaw === 'Y' ? 'Y' : 'Z';
  const originRaw = raw['originPolicy'];
  const originPolicy =
    originRaw === 'root_end' || originRaw === 'bbox_center' || originRaw === 'custom'
      ? originRaw
      : 'hub_center';
  const confirmedRaw = raw['confirmedBy'];
  const calibration: AssetCalibration = {
    units,
    upAxis,
    originPolicy,
    confirmedBy:
      confirmedRaw === 'ai-suggested-user-confirmed' ? 'ai-suggested-user-confirmed' : 'user'
  };
  const uniformScale = raw['uniformScale'];
  if (typeof uniformScale === 'number' && Number.isFinite(uniformScale) && uniformScale > 0) {
    calibration.uniformScale = uniformScale;
  }
  const originOffset = raw['originOffsetMm'];
  if (isFiniteVec3(originOffset)) calibration.originOffsetMm = [originOffset[0], originOffset[1], originOffset[2]];
  const rotationDeg = raw['rotationDeg'];
  if (isFiniteVec3(rotationDeg)) calibration.rotationDeg = [rotationDeg[0], rotationDeg[1], rotationDeg[2]];
  const anchorsRaw = raw['anchors'];
  if (anchorsRaw !== undefined) calibration.anchors = parseAnchors(anchorsRaw);
  const sizeMapping = raw['sizeMapping'];
  if (Array.isArray(sizeMapping)) {
    const parsed: NonNullable<AssetCalibration['sizeMapping']> = [];
    for (const item of sizeMapping) {
      if (typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      const param = record['param'];
      const from = record['from'];
      if (typeof param !== 'string') continue;
      if (
        from !== 'bboxX' &&
        from !== 'bboxY' &&
        from !== 'bboxZ' &&
        from !== 'maxDim' &&
        from !== 'userValue'
      ) {
        continue;
      }
      const entry: { param: string; from: typeof from; value?: number } = { param, from };
      if (typeof record['value'] === 'number') entry.value = record['value'];
      parsed.push(entry);
    }
    if (parsed.length > 0) calibration.sizeMapping = parsed;
  }
  return calibration;
}

export interface AssetRegisterPayload {
  asset: PartAsset;
}

/** 第 14 条（前段）：资产入库（许可与 contentHash 必填）。 */
export const assetRegister: CommandSpec<AssetRegisterPayload> = {
  type: 'asset.register',
  parsePayload(payload) {
    return { asset: parsePartAsset(payloadObject(payload, 'asset', { refs: {} })) };
  },
  validate(document, payload) {
    if (document.assets[payload.asset.id] !== undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `资产 ${payload.asset.id} 已存在`,
        refs: { assetId: payload.asset.id }
      });
    }
  },
  apply(draft, payload) {
    draft.assets[payload.asset.id] = { ...payload.asset };
  },
  affected() {
    return [];
  },
  describe(payload) {
    return `导入资产 ${payload.asset.id}`;
  }
};

export interface AssetReplacePayload {
  componentId: ComponentId;
  assetId: string;
  /** 若资产尚未入库，可在同一事务内一并注册（避免"资产换了但尺寸还是旧的"中间态）。 */
  asset?: PartAsset;
  calibration?: AssetCalibration;
  /** 随之调整的参数（**必须同一事务**，见 AC-43）。 */
  params?: Record<string, unknown>;
  /** 资产替换后要用的锚点（覆盖组件 `mount`）。 */
  anchors?: { ownAnchor?: string; parentAnchor?: string };
}

/** 第 14 条（后段）：替换部件资产（保留 id / parentId / frame 与仍有效的链接）。 */
export const assetReplaceComponentAsset: CommandSpec<AssetReplacePayload> = {
  type: 'asset.replace_component_asset',
  parsePayload(payload) {
    const componentId = payloadString(payload, 'componentId');
    const result: AssetReplacePayload = {
      componentId,
      assetId: payloadString(payload, 'assetId', { componentId })
    };
    const assetRaw = optionalObject(payload, 'asset');
    if (assetRaw !== undefined) result.asset = parsePartAsset(assetRaw);
    const calibrationRaw = optionalObject(payload, 'calibration');
    if (calibrationRaw !== undefined) result.calibration = parseCalibration(calibrationRaw);
    const paramsRaw = optionalObject(payload, 'params');
    if (paramsRaw !== undefined) result.params = paramsRaw;
    const anchorsRaw = optionalObject(payload, 'anchors');
    if (anchorsRaw !== undefined) {
      const anchors: { ownAnchor?: string; parentAnchor?: string } = {};
      const own = anchorsRaw['ownAnchor'];
      if (typeof own === 'string') anchors.ownAnchor = own;
      const parent = anchorsRaw['parentAnchor'];
      if (typeof parent === 'string') anchors.parentAnchor = parent;
      result.anchors = anchors;
    }
    return result;
  },
  validate(document, payload) {
    if (document.components[payload.componentId] === undefined) {
      throw new FastLDAError({
        code: 'E_UNKNOWN_COMPONENT',
        message: `部件 ${payload.componentId} 不存在`,
        refs: { componentId: payload.componentId }
      });
    }
    if (document.assets[payload.assetId] === undefined && payload.asset === undefined) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: `资产 ${payload.assetId} 未入库，请在同一事务内提供 asset 对象`,
        refs: { componentId: payload.componentId, assetId: payload.assetId }
      });
    }
    if (payload.asset !== undefined && payload.asset.id !== payload.assetId) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: 'payload.asset.id 必须等于 payload.assetId',
        refs: { assetId: payload.assetId }
      });
    }
  },
  apply(draft, payload) {
    if (payload.asset !== undefined) draft.assets[payload.asset.id] = { ...payload.asset };
    const component = draft.components[payload.componentId];
    if (component === undefined) return;
    component.assetId = payload.assetId;
    // 资产替换后，参数化模型身份失效：几何身份改为资产驱动（`geometry` 缺省 = 无参数化模型）
    delete component.geometry;
    if (payload.params !== undefined) {
      for (const [key, value] of Object.entries(payload.params)) {
        component.params[key] = value as never;
        component.paramSources[key] = manualSource();
      }
    }
    const anchors = payload.calibration?.anchors;
    if (anchors !== undefined) {
      const mount = component.mount ?? {};
      const firstAnchor = Object.keys(anchors)[0];
      if (mount.ownAnchor === undefined && firstAnchor !== undefined) mount.ownAnchor = firstAnchor;
      component.mount = mount;
    }
    if (payload.anchors !== undefined) {
      const mount = component.mount ?? {};
      if (payload.anchors.ownAnchor !== undefined) mount.ownAnchor = payload.anchors.ownAnchor;
      if (payload.anchors.parentAnchor !== undefined) mount.parentAnchor = payload.anchors.parentAnchor;
      component.mount = mount;
    }
  },
  affected(_document, payload) {
    return [payload.componentId];
  },
  describe() {
    return '替换为自定义模型';
  }
};

/** 供交换校验复用：资产是否可入库（许可 + 指纹）。 */
export function assetIsUsable(asset: Partial<PartAsset>): string[] {
  const problems: string[] = [];
  if (typeof asset.license?.name !== 'string' || asset.license.name.trim().length === 0) {
    problems.push('缺少 license.name');
  }
  if (typeof asset.contentHash !== 'string' || asset.contentHash.length === 0) {
    problems.push('缺少 contentHash');
  }
  if (asset.units !== undefined && asset.units !== 'mm') {
    problems.push('units 必须是 mm（导入边界换算后）');
  }
  return problems;
}

/** 供交换校验复用：确认某资产被哪些部件引用。 */
export function componentsUsingAsset(document: FastLDADocument, assetId: string): ComponentId[] {
  const out: ComponentId[] = [];
  for (const id of Object.keys(document.components).sort()) {
    const component = document.components[id];
    if (component?.assetId === assetId) out.push(id);
  }
  return out;
}
