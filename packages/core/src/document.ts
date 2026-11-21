/**
 * 设计文档的构造与基础操作（决策 D1 / D2 / D3）。
 *
 * 文档是**纯 JSON**：无 `Date`、无 `Map`、无类实例、无函数；时间一律 epoch 毫秒整数。
 * 因此这里所有构造函数都要求外部注入 `now` / `idFactory`（内核零环境全局）。
 */
import type {
  DesignSnapshot,
  FastLDADocument,
  IdFactory,
  ParamScalar,
  ParamSource,
  Vec3
} from '@fastlda/contracts';
import {
  AXES,
  DESIGN_SCHEMA,
  DESIGN_SCHEMA_VERSION,
  UNITS,
  createFrame
} from '@fastlda/contracts';

/** 新建文档的输入。 */
export interface CreateDocumentOptions {
  documentId: string;
  /** 用户可见的项目名。 */
  name: string;
  /** epoch 毫秒。 */
  createdAtMs: number;
  /** 仅信息性（不参与兼容性判断，06 §6.8）。 */
  appVersion?: string;
  description?: string;
  /** 初始 `globals`（模板可预置 `maxCurrent` 之类的全局变量）。 */
  globals?: Record<string, ParamScalar>;
}

/** 应用的默认 appVersion（与包版本分离；仅信息性）。 */
export const DEFAULT_APP_VERSION = '0.1.0';

/** 新建一份**空**设计文档（`revision = 0`，尚无任何部件）。 */
export function createEmptyDocument(options: CreateDocumentOptions): FastLDADocument {
  return {
    schema: DESIGN_SCHEMA,
    schemaVersion: DESIGN_SCHEMA_VERSION,
    documentId: options.documentId,
    revision: 0,
    units: { length: UNITS.length, angle: UNITS.angle },
    axes: {
      forward: AXES.forward,
      right: AXES.right,
      up: AXES.up,
      eulerOrder: AXES.eulerOrder
    },
    meta: {
      name: options.name,
      createdAtMs: options.createdAtMs,
      appVersion: options.appVersion ?? DEFAULT_APP_VERSION,
      ...(options.description === undefined ? {} : { description: options.description })
    },
    globals: { ...(options.globals ?? {}) },
    assets: {},
    components: {},
    links: {},
    relations: {},
    rootOrder: [],
    airfoils: {}
  };
}

/** 只读快照（导出 / 校验 / 渲染都用它，05 §6.4）。 */
export function snapshotOf(document: FastLDADocument): DesignSnapshot {
  return { document, revision: document.revision };
}

/** 文档里是否还没有任何设计内容（`doc.init_from_template` 只允许在此状态执行）。 */
export function isEmptyDocument(document: FastLDADocument): boolean {
  return (
    Object.keys(document.components).length === 0 &&
    Object.keys(document.relations).length === 0 &&
    Object.keys(document.links).length === 0
  );
}

// ───────────────────────────── 参数命名与取值 ─────────────────────────────

/**
 * 参数键命名空间（01 §5.4）：键按 `<域>.<项>` 命名，避免多领域抢同一层键。
 * 首版允许不带域前缀的短键（`diameter`、`span`…），但**跨域共享**的参数必须带域前缀。
 */
export const PARAM_NAMESPACE_PREFIXES: readonly string[] = Object.freeze([
  'rot.',
  'prop.',
  'duct.',
  'arm.',
  'body.',
  'wing.',
  'tilt.'
]) as readonly string[];

/** 必须是正数（> 0）的长度类参数键（不变量 I5 的判定输入）。 */
export const POSITIVE_LENGTH_PARAMS: readonly string[] = Object.freeze([
  'diameter',
  'innerDiameter',
  'outerDiameter',
  'height',
  'wallThickness',
  'lipRadius',
  'tipClearance',
  'length',
  'width',
  'span',
  'rootChord',
  'tipChord',
  'chord',
  'thickness',
  'radius',
  'radiusMm',
  'spacingMm',
  'pitch',
  'bladeChord',
  'fuselageLength',
  'sectionDiameter',
  'armLength'
]) as readonly string[];

/** 允许为 0 的长度类参数键（`zOffset`、偏移量等，I5 不检查 > 0）。 */
export const NON_POSITIVE_LENGTH_PARAMS: readonly string[] = Object.freeze([
  'zOffset',
  'leOffset',
  'originOffsetMm'
]) as readonly string[];

/** 不可被任何命令修改的部件字段（`E_IMMUTABLE_FIELD`）。 */
export const IMMUTABLE_COMPONENT_FIELDS: readonly string[] = Object.freeze([
  'id',
  'type',
  'schema'
]) as readonly string[];

/** 是否是"必须 > 0"的长度参数。 */
export function isPositiveLengthParam(key: string): boolean {
  if (POSITIVE_LENGTH_PARAMS.includes(key)) return true;
  // 带域前缀的写法（`arm.diameter`）也命中同一条规则
  const dot = key.lastIndexOf('.');
  return dot > 0 && POSITIVE_LENGTH_PARAMS.includes(key.slice(dot + 1));
}

/** 取数值参数（非数值返回 `undefined`，不做静默转换）。 */
export function numericParam(
  params: Record<string, unknown>,
  key: string
): number | undefined {
  const value = params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 取字符串参数。 */
export function stringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === 'string' ? value : undefined;
}

/** 取布尔参数。 */
export function booleanParam(params: Record<string, unknown>, key: string): boolean | undefined {
  const value = params[key];
  return typeof value === 'boolean' ? value : undefined;
}

/** 默认参数来源：新建参数一律 `{kind:'default'}`，被用户改过后才变 `manual`。 */
export const DEFAULT_PARAM_SOURCE: ParamSource = Object.freeze({ kind: 'default' } as ParamSource);

/** 生成一条 `manual` 来源标记。 */
export function manualSource(): ParamSource {
  return { kind: 'manual' };
}

/** 生成一条 `rule` 来源标记（布局规则派生）。 */
export function ruleSource(relationId: string): ParamSource {
  return { kind: 'rule', relationId };
}

/** 生成一条 `link` 来源标记。 */
export function linkSource(linkId: string): ParamSource {
  return { kind: 'link', linkId };
}

// ───────────────────────────── 帧构造 ─────────────────────────────

/** 位置的快捷构造（深拷贝，避免共享数组被就地修改）。 */
export function position(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

/** 帧的快捷构造。 */
export function frameAt(position: Vec3, rotationDeg: Vec3 = [0, 0, 0]) {
  return createFrame(position, rotationDeg);
}

/**
 * 深拷贝文档（`structuredClone` 的等价物；不引入任何依赖）。
 * 用于"只读快照"与 undo/redo 的安全边界。
 */
export function cloneDocument<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 文档的一个可读摘要（日志 / AI 上下文的极简形态，不含整份文档）。 */
export interface DocumentDigest {
  documentId: string;
  revision: number;
  name: string;
  componentCount: number;
  linkCount: number;
  relationCount: number;
  airfoilCount: number;
  assetCount: number;
  rootIds: string[];
}

/** 生成摘要。 */
export function digestOf(document: FastLDADocument): DocumentDigest {
  return {
    documentId: document.documentId,
    revision: document.revision,
    name: document.meta.name,
    componentCount: Object.keys(document.components).length,
    linkCount: Object.keys(document.links).length,
    relationCount: Object.keys(document.relations).length,
    airfoilCount: Object.keys(document.airfoils).length,
    assetCount: Object.keys(document.assets).length,
    rootIds: [...document.rootOrder]
  };
}
