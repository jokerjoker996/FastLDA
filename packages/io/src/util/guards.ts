/** 结构判断小工具（纯函数，无副作用）。 */

export type PlainRecord = Record<string, unknown>

export function isRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export function asFiniteNumber(value: unknown): number | undefined {
  return isFiniteNumber(value) ? value : undefined
}

/** `[x, y, z]` 且全为有限数。返回**新数组**，避免把外部引用存进快照。 */
export function asVec3(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const [x, y, z] = value
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return undefined
  return [x, y, z]
}

/** 读取可能缺失的字符串字段（不做 trim，保留原始内容）。 */
export function getString(source: unknown, key: string): string | undefined {
  if (!isRecord(source)) return undefined
  const value = source[key]
  return typeof value === 'string' ? value : undefined
}

export function getRecord(source: unknown, key: string): PlainRecord | undefined {
  if (!isRecord(source)) return undefined
  const value = source[key]
  return isRecord(value) ? value : undefined
}

export function getNumber(source: unknown, key: string): number | undefined {
  if (!isRecord(source)) return undefined
  const value = source[key]
  return isFiniteNumber(value) ? value : undefined
}
