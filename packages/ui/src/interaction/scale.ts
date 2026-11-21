import type { AxisId } from './transform'
import type { ComponentLike, FrameLike, Vec3 } from '../ports'

export interface SemanticScaleTarget {
  component: ComponentLike
}

export interface SemanticScalePatch {
  componentId: string
  param: string
  value: number | number[] | Record<string, unknown>[]
}

const DEFAULT_NUMERIC_PARAM: Record<string, number> = {
  hubDiameter: 60,
  hubHeight: 40,
  pitch: 114.3,
  discThickness: 8,
  thicknessScale: 1,
}

function scaledNumber(component: ComponentLike, key: string, factor: number, useDefault = false): SemanticScalePatch | null {
  const raw = component.params[key] ?? (useDefault ? DEFAULT_NUMERIC_PARAM[key] : undefined)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return { componentId: component.id, param: key, value: Math.round(raw * factor * 1000) / 1000 }
}

function scaledVector(component: ComponentLike, key: string, factor: number): SemanticScalePatch | null {
  const raw = component.params[key]
  if (!Array.isArray(raw) || raw.length !== 3 || !raw.every(value => typeof value === 'number' && Number.isFinite(value))) return null
  return { componentId: component.id, param: key, value: raw.map(value => Math.round(Number(value) * factor * 1000) / 1000) }
}

function scaleSections(component: ComponentLike, factor: number, axis: AxisId | null): SemanticScalePatch | null {
  const raw = component.params['sections'] as unknown
  if (!Array.isArray(raw) || raw.some(item => typeof item !== 'object' || item === null)) return null
  const sections = (raw as unknown[]).map(item => {
    const section = { ...(item as Record<string, unknown>) }
    if ((axis === null || axis === 'y') && typeof section['stationSpan'] === 'number') section['stationSpan'] = Number(section['stationSpan']) * factor
    if ((axis === null || axis === 'x') && typeof section['chord'] === 'number') section['chord'] = Number(section['chord']) * factor
    if ((axis === null || axis === 'z') && typeof section['thicknessScale'] === 'number') section['thicknessScale'] = Number(section['thicknessScale']) * factor
    const offset = section['leOffset']
    if (Array.isArray(offset) && offset.length === 3) {
      section['leOffset'] = offset.map((value, index) => {
        const selected = axis === null || (axis === 'x' ? index === 0 : axis === 'y' ? index === 1 : index === 2)
        return selected && typeof value === 'number' ? value * factor : value
      })
    }
    return section
  })
  return { componentId: component.id, param: 'sections', value: sections }
}

/** Ctrl 等比（axis=null）或按轴修改语义尺寸。旋转类径向始终共用直径。 */
export function semanticScalePatches(
  targets: readonly SemanticScaleTarget[],
  factorInput: number,
  axis: AxisId | null,
): SemanticScalePatch[] {
  const factor = Math.max(0.05, Math.min(20, factorInput))
  const out: SemanticScalePatch[] = []
  const add = (target: SemanticScaleTarget, key: string, useDefault = false): void => {
    const patch = scaledNumber(target.component, key, factor, useDefault)
    if (patch) out.push(patch)
  }
  for (const target of targets) {
    const component = target.component
    if (component.assetId) continue
    if (component.type === 'body') {
      if (axis === null || axis === 'x') add(target, 'length')
      if (axis === null || axis === 'y') add(target, 'width')
      if (axis === null || axis === 'z') add(target, 'height')
    } else if (component.type === 'arm') {
      if (axis === null || axis === 'x') {
        const root = component.params['root']
        const tip = component.params['tip']
        if (Array.isArray(root) && Array.isArray(tip) && root.length === 3 && tip.length === 3) {
          const nextTip = tip.map((value, index) => Number(root[index] ?? 0) + (Number(value) - Number(root[index] ?? 0)) * factor)
          out.push({ componentId: component.id, param: 'tip', value: nextTip })
        } else {
          add(target, 'length')
        }
      }
      if (axis === null || axis === 'y' || axis === 'z') add(target, 'diameter')
    } else if (component.type === 'rot' || component.type === 'prop') {
      if (axis === null || axis === 'x' || axis === 'y') add(target, 'diameter')
      if (axis === null || axis === 'z') add(target, 'hubHeight', true)
      if (axis === null) {
        add(target, 'hubDiameter', true)
        add(target, 'pitch', true)
        add(target, 'discThickness', true)
      }
    } else if (component.type === 'duct') {
      if (axis === null || axis === 'x' || axis === 'y') add(target, 'innerDiameter')
      if (axis === null || axis === 'z') add(target, 'height')
      if (axis === null) {
        add(target, 'wallThickness')
        add(target, 'lipRadius')
      }
    } else if (component.type === 'wing' || component.type === 'tail') {
      if (component.params['wingMode'] === 'sections') {
        const patch = scaleSections(component, factor, axis)
        if (patch) out.push(patch)
      } else {
        if (axis === null || axis === 'y') add(target, 'span')
        if (axis === null || axis === 'x') {
          add(target, 'rootChord')
          add(target, 'tipChord')
        }
        if (axis === null || axis === 'z') add(target, 'thicknessScale', true)
      }
    }
  }
  return out
}

/** 仅用于没有参数化生成器的导入网格。 */
export function scaleFramesOnAxis(
  targets: readonly { component: ComponentLike }[],
  factorInput: number,
  axis: AxisId | null,
): { componentId: string; frame: FrameLike }[] {
  const factor = Math.max(0.05, Math.min(20, factorInput))
  return targets.map(({ component }) => {
    const current = component.frame.scale ?? [1, 1, 1]
    const next: Vec3 = axis === null
      ? [current[0] * factor, current[1] * factor, current[2] * factor]
      : [...current]
    if (axis !== null) next[axis === 'x' ? 0 : axis === 'y' ? 1 : 2] *= factor
    return { componentId: component.id, frame: { ...component.frame, scale: next.map(value => Math.round(value * 1e6) / 1e6) as Vec3 } }
  })
}
