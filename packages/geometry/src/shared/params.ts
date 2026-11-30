/**
 * 参数规格与解析。
 *
 * 契约（01 D15 + D16、02 §5.1/§5.6）：
 * - **参数只有一份真相 = `Component.params`**；`geometry` 里不放参数值。
 * - 每个参数必须声明变形方式 `mode`：
 *   `regenerate`（按参数重建几何）/ `uniform_scale`（等比缩放近似）/ `enum`（离散选择）。
 * - 键名严格采用 01 §5.4 的命名空间；扩展键在 spec 的 `note` 里标注"扩展键"。
 * - 本文件只做**解析与校验**，不猜用户意图：未知键报 `PARAM_UNKNOWN`，
 *   越界报 `PARAM_OUT_OF_RANGE` 并夹紧到合法区间（同时保留原始值的提示在 detail 里）。
 */

import type { Vec3 } from './math.js'
import { clamp } from './math.js'
import type { GeometryIssue } from './issues.js'
import { issue } from './issues.js'
import { toVec3 } from './anchors.js'

export type ParamMode = 'regenerate' | 'uniform_scale' | 'enum'

export type ParamType = 'length' | 'number' | 'int' | 'enum' | 'string' | 'bool' | 'vec3' | 'sections'

export interface ParamSpecBase {
  type: ParamType
  /** 默认值，缺省时必须由 `default` 字段给出（构造 spec 时强制）。 */
  mode: ParamMode
  /** 中文短标签，界面直接显示。 */
  label?: string
  /** 备注：写"仅外形，不代表气动性能"这类诚实声明。 */
  note?: string
  /** 是否为"扩展键"（01 §5.4 未列，需 01 登记）。 */
  extension?: boolean
}

export interface ScalarParamSpec extends ParamSpecBase {
  type: 'length' | 'number' | 'int'
  default: number
  min: number
  max: number
  step?: number
  /**
   * 单位标签，**仅用于显示**；内部长度恒为 mm、角度恒为 deg。
   * `ratio` 是无量纲量（锥度、收缩比例），不属于单位换算，也不参与任何长度/角度换算。
   */
  unit?: 'mm' | 'deg' | 'count' | 'ratio'
}

export interface EnumParamSpec extends ParamSpecBase {
  type: 'enum'
  default: string
  values: readonly string[]
}

/** 稳定引用（例如翼型资产 ID），不把动态资产库硬编码成枚举。 */
export interface StringParamSpec extends ParamSpecBase {
  type: 'string'
  default: string
}

export interface BoolParamSpec extends ParamSpecBase {
  type: 'bool'
  default: boolean
}

export interface Vec3ParamSpec extends ParamSpecBase {
  type: 'vec3'
  default: Vec3
  min?: number
  max?: number
}

/**
 * 数组型参数（机身截面、机翼截面）。
 * `default` 只放**浅层结构**：完整校验由所属模板的 `build()` 负责，
 * 因为截面字段随部件族变化（机身 5 族 vs 翼面 2 级表示）。
 */
export interface SectionsParamSpec extends ParamSpecBase {
  type: 'sections'
  default: readonly unknown[]
  minSections?: number
  maxSections?: number
}

export type ParamSpec = ScalarParamSpec | EnumParamSpec | StringParamSpec | BoolParamSpec | Vec3ParamSpec | SectionsParamSpec

export type ParamSchema = Record<string, ParamSpec>

export type ParamValue = number | string | boolean | Vec3 | readonly unknown[] | Record<string, unknown>

export type ParamValues = Record<string, ParamValue>

export interface ResolveResult {
  values: ParamValues
  issues: GeometryIssue[]
}

function isScalarSpec(spec: ParamSpec): spec is ScalarParamSpec {
  return spec.type === 'length' || spec.type === 'number' || spec.type === 'int'
}

/**
 * 用 schema 解析用户输入：补默认值、夹紧越界、拒绝未知键。
 * 返回的 `values` 是**可以直接喂给生成器**的规整参数。
 */
export function resolveParams(
  schema: ParamSchema,
  input: Readonly<Record<string, unknown>> | undefined,
  locatorPrefix = 'params'
): ResolveResult {
  const values: ParamValues = {}
  const issues: GeometryIssue[] = []
  const source = input ?? {}

  for (const key of Object.keys(source)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) {
      issues.push(
        issue(
          'PARAM_UNKNOWN',
          'warning',
          `${locatorPrefix}/${key}`,
          `参数 \`${key}\` 不在该模板的 schema 内，已忽略（避免静默写入未知字段）`
        )
      )
    }
  }

  for (const [key, spec] of Object.entries(schema)) {
    const raw = source[key]
    const locator = `${locatorPrefix}/${key}`
    if (raw === undefined || raw === null) {
      values[key] = defaultOf(spec)
      continue
    }

    if (isScalarSpec(spec)) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        issues.push(
          issue('PARAM_TYPE_MISMATCH', 'error', locator, `参数 \`${key}\` 需要数值，收到 ${describe(raw)}；已回退默认值`)
        )
        values[key] = defaultOf(spec)
        continue
      }
      let value = raw
      if (spec.type === 'int') value = Math.round(value)
      const clamped = clamp(value, spec.min, spec.max)
      if (clamped !== value) {
        issues.push(
          issue(
            'PARAM_OUT_OF_RANGE',
            'warning',
            locator,
            `参数 \`${key}\`=${value} 超出 [${spec.min}, ${spec.max}]，已夹紧为 ${clamped}`
          )
        )
      }
      values[key] = clamped
      continue
    }

    if (spec.type === 'enum') {
      if (typeof raw !== 'string' || !spec.values.includes(raw)) {
        issues.push(
          issue(
            'PARAM_TYPE_MISMATCH',
            'error',
            locator,
            `参数 \`${key}\` 必须是 ${spec.values.map((v) => `'${v}'`).join('|')} 之一，收到 ${describe(raw)}；已回退默认值`
          )
        )
        values[key] = spec.default
        continue
      }
      values[key] = raw
      continue
    }

    if (spec.type === 'string') {
      if (typeof raw !== 'string') {
        issues.push(issue('PARAM_TYPE_MISMATCH', 'error', locator, `参数 \`${key}\` 需要字符串引用，收到 ${describe(raw)}；已回退默认值`))
        values[key] = spec.default
        continue
      }
      values[key] = raw
      continue
    }

    if (spec.type === 'bool') {
      if (typeof raw !== 'boolean') {
        issues.push(
          issue('PARAM_TYPE_MISMATCH', 'error', locator, `参数 \`${key}\` 需要布尔值，收到 ${describe(raw)}；已回退默认值`)
        )
        values[key] = spec.default
        continue
      }
      values[key] = raw
      continue
    }

    if (spec.type === 'vec3') {
      const vec = toVec3(raw)
      if (!vec) {
        issues.push(
          issue('PARAM_TYPE_MISMATCH', 'error', locator, `参数 \`${key}\` 需要 [x, y, z] 三元数组，收到 ${describe(raw)}；已回退默认值`)
        )
        values[key] = spec.default
        continue
      }
      let out: Vec3 = vec
      if (spec.min !== undefined || spec.max !== undefined) {
        const lo = spec.min ?? -Infinity
        const hi = spec.max ?? Infinity
        out = [clamp(vec[0], lo, hi), clamp(vec[1], lo, hi), clamp(vec[2], lo, hi)]
        if (out[0] !== vec[0] || out[1] !== vec[1] || out[2] !== vec[2]) {
          issues.push(
            issue('PARAM_OUT_OF_RANGE', 'warning', locator, `参数 \`${key}\` 的分量超出 [${lo}, ${hi}]，已夹紧`)
          )
        }
      }
      values[key] = out
      continue
    }

    // sections
    if (!Array.isArray(raw)) {
      issues.push(
        issue('PARAM_TYPE_MISMATCH', 'error', locator, `参数 \`${key}\` 需要数组，收到 ${describe(raw)}；已回退默认值`)
      )
      values[key] = spec.default
      continue
    }
    const list = raw as readonly unknown[]
    if (spec.minSections !== undefined && list.length < spec.minSections) {
      issues.push(
        issue(
          'SECTION_COUNT_OUT_OF_RANGE',
          'warning',
          locator,
          `参数 \`${key}\` 只有 ${list.length} 项，少于下限 ${spec.minSections}`
        )
      )
    }
    if (spec.maxSections !== undefined && list.length > spec.maxSections) {
      issues.push(
        issue(
          'SECTION_COUNT_OUT_OF_RANGE',
          'error',
          locator,
          `参数 \`${key}\` 有 ${list.length} 项，超过上限 ${spec.maxSections}`
        )
      )
    }
    values[key] = list
  }

  return { values, issues }
}

function describe(raw: unknown): string {
  if (raw === null) return 'null'
  if (Array.isArray(raw)) return `数组(${raw.length})`
  return `${typeof raw}(${String(raw)})`
}

export function defaultOf(spec: ParamSpec): ParamValue {
  if (spec.type === 'sections') return spec.default
  if (spec.type === 'vec3') return [spec.default[0], spec.default[1], spec.default[2]]
  return spec.default
}

/** 模板默认参数（新建部件用）。 */
export function defaultParams(schema: ParamSchema): ParamValues {
  const out: ParamValues = {}
  for (const [key, spec] of Object.entries(schema)) out[key] = defaultOf(spec)
  return out
}

// ───────────────────────────── 取值访问器 ─────────────────────────────
// 生成器一律通过这些访问器读参数：类型不明时给**显式默认**而不是 NaN，
// 保证"参数坏了也还能生成一个可测量的错几何"，而不是整条链路崩掉。

export function readNumber(values: ParamValues, key: string, fallback: number): number {
  const raw = values[key]
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback
}

export function readInt(values: ParamValues, key: string, fallback: number): number {
  const raw = values[key]
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return Math.round(fallback)
  return Math.round(raw)
}

export function readString(values: ParamValues, key: string, fallback: string): string {
  const raw = values[key]
  return typeof raw === 'string' ? raw : fallback
}

export function readBoolean(values: ParamValues, key: string, fallback: boolean): boolean {
  const raw = values[key]
  return typeof raw === 'boolean' ? raw : fallback
}

export function readVec3(values: ParamValues, key: string, fallback: Vec3): Vec3 {
  return toVec3(values[key]) ?? [fallback[0], fallback[1], fallback[2]]
}

export function readArray(values: ParamValues, key: string): readonly unknown[] {
  const raw = values[key]
  return Array.isArray(raw) ? raw : []
}

/** 带范围夹紧的单参数读取（生成器内部兜底，防止 schema 之外的调用路径给脏值）。 */
export function readNumberClamped(values: ParamValues, key: string, spec: ScalarParamSpec): number {
  const raw = readNumber(values, key, spec.default)
  const value = spec.type === 'int' ? Math.round(raw) : raw
  return clamp(value, spec.min, spec.max)
}
