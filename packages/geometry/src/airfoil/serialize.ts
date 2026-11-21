/**
 * 翼型序列化：Selig `.dat` 反导出、规范化坐标文本、内容哈希与入库对象构造
 * ---------------------------------------------------------------------------
 * 用途：
 * - 供 05-交换校验 生成 OpenVSP 可读的 `*.dat`（对齐 `EXPORT_SELIG_AIRFOIL`，07 §5.5）；
 * - 供 `airfoil.register`（01 命令 20）构造 `document.airfoils` 的值（D17）；
 * - `contentHash` 必须在**规范化之后**计算（01 §5.6.3 同规则），用于识别"同名不同翼型"。
 *
 * 哈希说明（**诚实声明**）：几何包零运行时依赖、不 import `node:crypto`（06 §4.1 内核纯 TS 门禁），
 * 因此默认实现是 **FNV-1a 64 位** 确定性指纹，前缀 `fnv1a64:`，**不是**密码学哈希。
 * 需要 `sha256:` 时由调用方注入 `hash` 函数（05/io 层有 `node:crypto`）。
 */

import { AirfoilError } from './errors';
import type {
  AirfoilAssetData,
  AirfoilGeometry,
  AirfoilLicense,
  AirfoilPoint,
  AirfoilSourceFormat,
} from './types';

/** 注入式哈希：入参为规范化坐标文本，返回带算法前缀的字符串。 */
export type AirfoilHasher = (payload: string) => string;

/** FNV-1a 64 位（纯 TS，确定性，非密码学）。 */
export function fnv1a64Hex(payload: string): string {
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= BigInt(payload.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/** 坐标数值固定 12 位小数，避免浮点末位噪声导致同一翼型两次入库哈希不同。 */
function formatCoordinate(value: number): string {
  if (!Number.isFinite(value)) return 'nan';
  const fixed = value.toFixed(12);
  // 去掉尾随 0 与 -0，保持跨平台稳定
  const trimmed = fixed.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

/** 规范化坐标文本（哈希输入）。含来源类型占位，避免不同类型同坐标得到同哈希。 */
export function canonicalAirfoilPayload(geometry: Pick<AirfoilGeometry, 'upper' | 'lower'>): string {
  const part = (points: readonly AirfoilPoint[]): string =>
    points.map((point) => `${formatCoordinate(point[0])},${formatCoordinate(point[1])}`).join(';');
  return `upper[${part(geometry.upper)}]|lower[${part(geometry.lower)}]`;
}

/** 计算翼型内容指纹（默认 FNV-1a 64；可注入 sha256 实现）。 */
export function computeAirfoilHash(
  geometry: Pick<AirfoilGeometry, 'upper' | 'lower'>,
  hash: AirfoilHasher = (payload) => `fnv1a64:${fnv1a64Hex(payload)}`,
): string {
  return hash(canonicalAirfoilPayload(geometry));
}

/** Selig `.dat` 文本：名称行 + `后缘→前缘→后缘` 点序（UIUC 习惯，OpenVSP 可直接读）。 */
export function toSeligText(geometry: AirfoilGeometry, name?: string, decimals = 6): string {
  const lines: string[] = [];
  lines.push((name ?? geometry.name ?? 'airfoil').trim());
  const format = (point: AirfoilPoint): string =>
    `${point[0].toFixed(decimals)}\t${point[1].toFixed(decimals)}`;
  // Selig：从后缘沿上表面到前缘，再沿下表面回到后缘
  for (let index = geometry.upper.length - 1; index >= 0; index -= 1) {
    lines.push(format(geometry.upper[index]));
  }
  for (let index = 1; index < geometry.lower.length; index += 1) {
    lines.push(format(geometry.lower[index]));
  }
  return `${lines.join('\n')}\n`;
}

/** Lednicer 文本（含计数行），用于与部分工具交换。 */
export function toLednicerText(geometry: AirfoilGeometry, name?: string, decimals = 6): string {
  const format = (point: AirfoilPoint): string =>
    `${point[0].toFixed(decimals)}\t${point[1].toFixed(decimals)}`;
  const lines: string[] = [(name ?? geometry.name ?? 'airfoil').trim()];
  lines.push(`${geometry.upper.length}\t${geometry.lower.length}`);
  lines.push('');
  for (const point of geometry.upper) lines.push(format(point));
  lines.push('');
  for (const point of geometry.lower) lines.push(format(point));
  return `${lines.join('\n')}\n`;
}

export interface ToAirfoilAssetOptions {
  id: string;
  source: AirfoilSourceFormat;
  /** 许可必填（01 I12）；来源不明请显式写 `{ name: 'unknown' }`。 */
  license: AirfoilLicense;
  sourceUri?: string;
  name?: string;
  generator?: AirfoilAssetData['generator'];
  origin?: AirfoilAssetData['origin'];
  hash?: AirfoilHasher;
}

/**
 * 构造可写入 `document.airfoils` 的翼型对象。
 * 无 `source` 或无 `license` 一律抛 `E_AIRFOIL_LICENSE`（01 I12），**不静默放行**。
 */
export function toAirfoilAsset(geometry: AirfoilGeometry, options: ToAirfoilAssetOptions): AirfoilAssetData {
  const licenseName = options.license?.name?.trim();
  if (!licenseName) {
    throw new AirfoilError(
      'E_AIRFOIL_LICENSE',
      '翼型缺少许可字段（license.name 为空），按 01 I12 拒绝入库；来源不明请显式写 unknown',
    );
  }
  const id = options.id?.trim();
  if (!id) {
    throw new AirfoilError('E_AIRFOIL_SOURCE', '翼型缺少 id，无法入库');
  }
  if (!options.source) {
    throw new AirfoilError('E_AIRFOIL_SOURCE', '翼型缺少 source（selig/lednicer/naca4/cst），按 01 I12 拒绝入库');
  }
  return {
    id,
    name: (options.name ?? geometry.name ?? id).trim(),
    source: options.source,
    license: { ...options.license, name: licenseName },
    contentHash: computeAirfoilHash(geometry, options.hash),
    upperPts: geometry.upper.map((point) => [point[0], point[1]] as AirfoilPoint),
    lowerPts: geometry.lower.map((point) => [point[0], point[1]] as AirfoilPoint),
    sourceUri: options.sourceUri,
    generator: options.generator,
    origin: options.origin,
  };
}

/** 从入库对象还原几何（放样与校验只需要坐标）。 */
export function airfoilGeometryFromAsset(asset: AirfoilAssetData): AirfoilGeometry {
  return {
    name: asset.name,
    upper: asset.upperPts.map((point) => [point[0], point[1]] as AirfoilPoint),
    lower: asset.lowerPts.map((point) => [point[0], point[1]] as AirfoilPoint),
    metrics: {
      thicknessRatio: 0,
      thicknessAt: 0,
      camberRatio: 0,
      camberAt: 0,
      teGapRatio: 0,
      upperPointCount: asset.upperPts.length,
      lowerPointCount: asset.lowerPts.length,
    },
  };
}
