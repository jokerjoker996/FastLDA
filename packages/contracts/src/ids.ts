/**
 * 稳定编号（决策 D7）：`<前缀>_<ULID>`。
 *
 * 规则（01 §5.2 D7 / AC-02）：
 * - 编号创建后**永不变更、永不复用**；改名只改 `name`。
 * - 撤销/重做/重放复用命令里记录的 id，因此编号在历史重放后依然稳定。
 * - 前缀表达部件族（`rot_`、`arm_`…），因此 `component.type` 必须等于 id 前缀。
 *
 * 环境约束（06 §4.1 R-B）：本模块**不读** `Date.now()`、**不读** `Math.random()`。
 * 时间与随机数一律由调用方注入；未注入时使用确定性序列（golden 测试可逐字节复现）。
 */

/** Crockford Base32：去掉了 I / L / O / U，避免人工抄写歧义。 */
export const ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const ULID_LENGTH = 26;

/** 部件族前缀：与 `Component.type` 一一对应（01 §5.3）。 */
export type IdPrefix =
  | 'asm'
  | 'body'
  | 'arm'
  | 'wing'
  | 'rot'
  | 'prop'
  | 'duct'
  | 'motor'
  | 'power'
  | 'gear'
  | 'load'
  | 'tilt'
  | 'misc';

export const COMPONENT_ID_PREFIXES: readonly IdPrefix[] = [
  'asm',
  'body',
  'arm',
  'wing',
  'rot',
  'prop',
  'duct',
  'motor',
  'power',
  'gear',
  'load',
  'tilt',
  'misc',
];

/** 部件类型（= id 前缀）。`tilt` 是只提供变换的父级，默认不产生几何。 */
export type ComponentType = IdPrefix;

/** 翼面功能角色：只有 `type:'wing'` 允许携带（不变量 I14）。取消 `tail` 类型。 */
export type WingRole = 'main_wing' | 'h_tail' | 'v_tail' | 'canard' | 'winglet' | 'strut';

export const WING_ROLES: readonly WingRole[] = [
  'main_wing',
  'h_tail',
  'v_tail',
  'canard',
  'winglet',
  'strut',
];

/** 非部件实体的编号前缀（同样 26 位 ULID 主体）。 */
export type EntityPrefix =
  | 'cmd'
  | 'tx'
  | 'pv'
  | 'lnk'
  | 'rel'
  | 'sec'
  | 'ast'
  | 'af'
  | 'doc'
  | 'job';

export type ComponentId = string;
export type AssetId = string;
export type AirfoilId = string;
export type LinkId = string;
export type RelationId = string;
export type SectionId = string;
export type CommandId = string;
export type TransactionId = string;
export type PreviewId = string;
export type DocumentId = string;

/** ULID 主体：Crockford Base32 的 26 个字符。 */
const ULID_BODY = '[0-9A-HJKMNP-TV-Z]{26}';

/** 通用实体编号：2–6 位小写前缀 + `_` + 26 位 ULID（`af_`/`tx_` 是两位前缀）。 */
export const ENTITY_ID_PATTERN = new RegExp(`^[a-z]{2,6}_${ULID_BODY}$`);

/** 部件编号：3–6 位前缀（AC-01 的断言形态）。 */
export const COMPONENT_ID_PATTERN = new RegExp(`^[a-z]{3,6}_${ULID_BODY}$`);

export function isValidEntityId(value: unknown): value is string {
  return typeof value === 'string' && ENTITY_ID_PATTERN.test(value);
}

export function idPrefixOf(id: string): string {
  const at = id.indexOf('_');
  return at < 0 ? '' : id.slice(0, at);
}

export function isIdWithPrefix(id: unknown, prefix: string): id is string {
  return typeof id === 'string' && id.startsWith(`${prefix}_`) && ENTITY_ID_PATTERN.test(id);
}

export function isComponentType(value: unknown): value is IdPrefix {
  return typeof value === 'string' && (COMPONENT_ID_PREFIXES as readonly string[]).includes(value);
}

/**
 * 部件编号校验：格式正确**且**前缀属于部件族、且（给出 type 时）前缀等于 type。
 * 组件表以 id 为键，这条校验是不变量 I1 的前置条件。
 */
export function isValidComponentId(value: unknown, type?: IdPrefix): value is ComponentId {
  if (typeof value !== 'string' || !COMPONENT_ID_PATTERN.test(value)) return false;
  const prefix = idPrefixOf(value);
  if (!isComponentType(prefix)) return false;
  return type === undefined ? true : prefix === type;
}

function encodeBytesToBase32(bytes: readonly number[]): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    acc = acc * 256 + (bytes[i] & 0xff);
    bits += 8;
    while (bits >= 5) {
      const shift = bits - 5;
      const divisor = 2 ** shift;
      const value = Math.floor(acc / divisor) % 32;
      out += ID_ALPHABET.charAt(value);
      acc %= divisor;
      bits = shift;
    }
  }
  if (bits > 0) {
    const padded = (acc * 2 ** (5 - bits)) % 32;
    out += ID_ALPHABET.charAt(padded);
  }
  return out;
}

function encodeTime48(timeMs: number): string {
  const safe = Math.max(0, Math.floor(timeMs));
  const bytes = [0, 0, 0, 0, 0, 0];
  let rest = safe;
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  return encodeBytesToBase32(bytes);
}

function fnv1a(text: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function xorshift32(state: number): number {
  let x = state === 0 ? 0x9e3779b9 : state >>> 0;
  x ^= (x << 13) >>> 0;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  return x >>> 0;
}

export type IdFactory = (prefix: string) => string;

export interface RandomIdFactoryOptions {
  /** 注入时钟（epoch 毫秒）。不得在内部默认调用 `Date.now()`。 */
  now: () => number;
  /** 注入随机源：返回 [0,1)。 */
  random: () => number;
}

/**
 * 生产用 ULID 工厂：`(48 位时间 + 80 位随机) → 26 位 Crockford Base32`。
 * 宿主（main / renderer 的注入层）负责提供 `now` 与 `random`（crypto）。
 */
export function createRandomIdFactory(options: RandomIdFactoryOptions): IdFactory {
  const { now, random } = options;
  return (prefix: string): string => {
    const time = encodeTime48(now());
    const bytes: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const r = random();
      const unit = Number.isFinite(r) ? Math.min(0.999999, Math.max(0, r)) : 0;
      bytes.push(Math.floor(unit * 256) & 0xff);
    }
    return `${prefix}_${time}${encodeBytesToBase32(bytes)}`;
  };
}

export interface SequentialIdFactoryOptions {
  /** 注入时钟；默认固定 0（确定性）。 */
  now?: () => number;
  /** 种子：同一份文档用同一 seed 即可得到可复现的编号序列。 */
  seed?: number | string;
}

/**
 * 确定性 ULID 工厂（测试 / golden / 无加密源的兜底）：
 * 时间来自注入时钟，80 位随机部分来自 `seed + 计数器` 的 xorshift 展开。
 * 同一个 (seed, 计数器) 必得同一个 id；计数器单调递增保证进程内不重复。
 */
export function createSequentialIdFactory(options: SequentialIdFactoryOptions = {}): IdFactory {
  const now = options.now ?? (() => 0);
  const seedText = typeof options.seed === 'string' ? options.seed : String(options.seed ?? 0);
  let counter = 0;
  return (prefix: string): string => {
    counter += 1;
    const time = encodeTime48(now());
    let state = fnv1a(`${seedText}:${counter}`, 0x811c9dc5);
    const bytes: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      state = xorshift32(state + i * 0x9e3779b9);
      bytes.push(state & 0xff);
    }
    return `${prefix}_${time}${encodeBytesToBase32(bytes)}`;
  };
}

/** 便捷包装：生成不与该表冲突的部件编号。 */
export function nextComponentId(
  factory: IdFactory,
  type: IdPrefix,
  exists: (id: string) => boolean,
  attempts = 64,
): ComponentId {
  for (let i = 0; i < attempts; i += 1) {
    const candidate = factory(type);
    if (!exists(candidate)) return candidate;
  }
  // 理论上不可达；显式抛错优于静默返回重复编号。
  throw new Error(`nextComponentId: 无法为 type=${type} 生成未占用编号（尝试 ${attempts} 次）`);
}
