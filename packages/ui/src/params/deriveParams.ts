/**
 * 参数面板视图模型（03 §5.6）。
 *
 * 原则：
 * - 面板不硬编码任何部件的参数名；优先用 02/07 提供的 `ParamCatalogPort`（参数表）。
 *   未登记的参数一律用通用控件显示，并在帮助里指向「该参数暂无说明」。
 * - `source` 由文档的 `paramSources` **派生**，`value` 每次从文档读；面板不缓存旧值
 *   （否则撤销后会出现"面板显示旧值"）。
 * - 链接驱动 → 置灰 + 「断开链接」入口；规则驱动 → 置灰 + 规则徽标。
 *   首版**不提供**"对链接参数强制覆盖"（01 §6.2 #6 的 force 留给 AI）。
 */

import type { ComponentLike, ParamField, ParamMode, ParamSection, ParamSpecLike, ParamValue } from '../ports'

export interface DeriveParamsOptions {
  specs?: readonly ParamSpecLike[]
  /** 命令失败回写的字段级提示（key = 参数键）。 */
  invalid?: Record<string, { message: string; helpAnchor?: string }>
  /** 关系名映射：relationId → 便于阅读的规则名（如「共轴」「对称 3」）。 */
  relationLabels?: Record<string, string>
  /** 参数链接的来源描述（如「前左旋翼.直径」）。 */
  linkLabels?: Record<string, string>
}

const SIZE_KEYS = new Set([
  'diameter',
  'span',
  'rootChord',
  'tipChord',
  'chord',
  'length',
  'width',
  'height',
  'innerDiameter',
  'wallThickness',
  'bladeCount',
  'taper',
  'lipRadius',
  'tipClearance',
  'spacingMm',
])

const ADVANCED_KEYS = new Set(['lipRadius', 'tipClearance', 'thicknessScale', 'taper', 'symmetric', 'display'])

/** 只用于展示、不允许在参数面板里当数值改的键。 */
const READ_ONLY_KEYS = new Set(['sections', 'wingMode', 'incidentDeg'])

function inferMode(value: ParamValue | undefined): ParamMode {
  if (typeof value === 'number') return 'regenerate'
  if (typeof value === 'boolean') return 'bool'
  if (Array.isArray(value)) return 'vector'
  if (typeof value === 'string') return 'text'
  return 'regenerate'
}

function inferStep(mode: ParamMode, unit: string | undefined): number {
  if (unit === 'deg') return 1
  if (unit === 'ea') return 1
  if (mode === 'regenerate') return 1
  return 0.1
}

function precisionFor(step: number): number {
  if (step >= 1) return 0
  if (step >= 0.1) return 1
  return 2
}

function fallbackLabel(key: string): string {
  // 未知参数不硬翻：保留原键名（帮助里说明"该参数暂无说明"），避免把 diameter 翻错。
  return key.length > 8 ? `${key.slice(0, 8)}…` : key
}

function groupFor(spec: ParamSpecLike | undefined, key: string): string {
  if (spec?.group) return spec.group
  if (SIZE_KEYS.has(key)) return '主要尺寸'
  return '其它参数'
}

function sourceOf(component: ComponentLike, key: string): ParamField['source'] {
  const source = component.paramSources?.[key]
  if (!source) return 'default'
  if (source.kind === 'link') return 'link'
  if (source.kind === 'rule') return 'rule'
  if (source.kind === 'manual') return 'manual'
  return 'default'
}

/** 参数来源三态的渲染文案（03 §5.6 表格）。 */
export function sourceLabel(
  source: ParamField['source'],
  opts: { relationLabel?: string; linkLabel?: string } = {},
): string {
  switch (source) {
    case 'link':
      return opts.linkLabel ? `链接：${opts.linkLabel}` : '链接'
    case 'rule':
      return opts.relationLabel ? `规则：${opts.relationLabel}` : '规则'
    case 'manual':
      return '手工'
    default:
      return '默认'
  }
}

export function deriveParams(component: ComponentLike, opts: DeriveParamsOptions = {}): ParamSection[] {
  const specByKey = new Map<string, ParamSpecLike>()
  for (const spec of opts.specs ?? []) specByKey.set(spec.key, spec)

  const keys: string[] = []
  for (const key of specByKey.keys()) keys.push(key)
  for (const key of Object.keys(component.params ?? {})) {
    if (!specByKey.has(key)) keys.push(key)
  }

  const sections = new Map<string, ParamSection>()
  for (const key of keys) {
    const spec = specByKey.get(key)
    const raw = component.params?.[key]
    const mode = spec?.mode ?? (READ_ONLY_KEYS.has(key) ? 'text' : inferMode(raw))
    const unit = spec?.unit ?? unitFor(key, mode)
    const step = spec?.step ?? inferStep(mode, unit)
    const source = sourceOf(component, key)
    const srcRef = component.paramSources?.[key]
    const linkId = srcRef && srcRef.kind === 'link' ? srcRef.linkId : undefined
    const relationId = srcRef && srcRef.kind === 'rule' ? srcRef.relationId : undefined
    const readOnlyKey = READ_ONLY_KEYS.has(key)
    const editable = !readOnlyKey && (source === 'manual' || source === 'default')

    const field: ParamField = {
      key,
      label: spec?.label ?? fallbackLabel(key),
      unit,
      mode,
      value: raw as ParamValue,
      raw: raw as ParamValue,
      min: spec?.min,
      max: spec?.max,
      step,
      precision: spec?.precision ?? precisionFor(step),
      group: groupFor(spec, key),
      advanced: spec?.advanced ?? ADVANCED_KEYS.has(key),
      source,
      sourceLabel: sourceLabel(source, {
        relationLabel: relationId ? opts.relationLabels?.[relationId] : undefined,
        linkLabel: linkId ? opts.linkLabels?.[linkId] : undefined,
      }),
      editable,
      options: spec?.options,
    }
    if (linkId) field.sourceRef = { linkId }
    if (relationId) field.sourceRef = { relationId }
    const invalid = opts.invalid?.[key]
    if (invalid) field.invalid = invalid
    // `value`/`raw` 保证不是 undefined，便于控件渲染。
    if (field.value === undefined) field.value = mode === 'bool' ? false : mode === 'text' ? '' : 0

    const group = ensureSection(sections, field.group, field.advanced)
    group.fields.push(field)
  }

  const list = [...sections.values()]
  for (const section of list) {
    section.fields.sort((a, b) => Number(a.advanced) - Number(b.advanced) || a.label.localeCompare(b.label, 'zh-Hans-CN'))
  }
  // 「主要尺寸」永远在最前，其余按名称稳定排序。
  list.sort((a, b) => {
    if (a.title === '主要尺寸') return -1
    if (b.title === '主要尺寸') return 1
    return a.title.localeCompare(b.title, 'zh-Hans-CN')
  })
  return list
}

function ensureSection(map: Map<string, ParamSection>, title: string, advanced: boolean): ParamSection {
  const existing = map.get(title)
  if (existing) return existing
  const created: ParamSection = { title, advanced, fields: [] }
  map.set(title, created)
  return created
}

function unitFor(key: string, mode: ParamMode): string | undefined {
  if (mode === 'bool' || mode === 'text' || mode === 'enum') return undefined
  if (/deg$/i.test(key) || /Deg/.test(key)) return 'deg'
  if (/count$/i.test(key) || key === 'bladeCount') return 'ea'
  if (mode === 'vector') return undefined
  return 'mm'
}

/** 位置与朝向：`frame` 属于文档，改它走 `component.set_frame`（不是 set_param）。 */
export function deriveFrameFields(component: ComponentLike): ParamSection {
  const position = component.frame.position
  const rotation = component.frame.rotationDeg
  const scale = component.frame.scale
  const field = (key: string, label: string, axis: string, value: number, unit: string, step: number): ParamField => ({
    key,
    label: `${label} ${axis}`,
    unit,
    mode: 'regenerate',
    value,
    raw: value,
    step,
    precision: unit === 'deg' ? 1 : 0,
    group: '位置与朝向',
    advanced: label === '旋转',
    source: 'manual',
    sourceLabel: '手工',
    editable: true,
  })
  const fields: ParamField[] = [
    field('frame.position.x', '位置', 'X', position[0], 'mm', 1),
    field('frame.position.y', '位置', 'Y', position[1], 'mm', 1),
    field('frame.position.z', '位置', 'Z', position[2], 'mm', 1),
    field('frame.rotationDeg.x', '旋转', 'X', rotation[0], 'deg', 1),
    field('frame.rotationDeg.y', '旋转', 'Y', rotation[1], 'deg', 1),
    field('frame.rotationDeg.z', '旋转', 'Z', rotation[2], 'deg', 1),
  ]
  if (scale) {
    fields.push({
      key: 'frame.scale',
      label: '整体缩放',
      unit: '×',
      mode: 'uniform_scale',
      value: scale[0],
      raw: scale[0],
      min: 0.05,
      max: 20,
      step: 0.01,
      precision: 2,
      group: '位置与朝向',
      advanced: true,
      source: 'manual',
      sourceLabel: '手工',
      editable: true,
    })
  }
  return { title: '位置与朝向', advanced: false, fields }
}

/** 数值输入的本地预校验：只用于即时反馈，**最终判定在命令层**（01 §5.6.5(b)）。 */
export interface ParamInputCheck {
  ok: boolean
  value?: number
  message?: string
}

export function checkNumberInput(field: ParamField, text: string): ParamInputCheck {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: false, message: '请输入数值' }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return { ok: false, message: '请输入数值' }
  if (field.min !== undefined && value < field.min) {
    return { ok: false, message: `不得小于 ${field.min}${field.unit ?? ''}` }
  }
  if (field.max !== undefined && value > field.max) {
    return { ok: false, message: `不得大于 ${field.max}${field.unit ?? ''}` }
  }
  if (field.unit === 'mm' && value <= 0) return { ok: false, message: '必须大于 0' }
  if (field.unit === 'deg' && Math.abs(value) > 3600) return { ok: false, message: '角度超出范围' }
  return { ok: true, value }
}

/** 参数值 → 显示字符串（等宽数字 + 固定小数位，避免面板宽度抖动）。 */
export function formatParamValue(field: ParamField): string {
  const v = field.value
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '—'
    return v.toFixed(field.precision)
  }
  if (typeof v === 'boolean') return v ? '是' : '否'
  if (Array.isArray(v)) return `[${v.map((e) => (typeof e === 'number' ? Math.round(e * 100) / 100 : String(e))).join(', ')}]`
  if (typeof v === 'object' && v !== null) return `${Object.keys(v).length} 项`
  return String(v ?? '')
}

/** 参数面板分组默认展开策略：默认展开 ≤ 2 组（03 S-3），高级组一律收起。 */
export function defaultExpandedGroups(sections: readonly ParamSection[]): string[] {
  const out: string[] = []
  for (const section of sections) {
    if (section.advanced) continue
    if (out.length >= 2) break
    out.push(section.title)
  }
  return out
}
