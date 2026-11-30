/** FastLDA 设计树（mm/deg）到自研气动内核（SI）的纯函数适配。 */
import type { Component, FastLDADocument } from '@fastlda/contracts'
import {
  bladeStations, resolveWingSections, transformDirection, type WingParams,
} from '@fastlda/geometry'
import { solveBem, type BemInput, type BemResult } from './bem'
import { add, dot, normalize, type Vec3 } from './math'
import { solveVlm, type VlmResult, type VlmStation, type VlmSurface } from './vlm'
import { meanCamberLine } from './airfoil-model'
import { bemPolarFromData } from './airfoil-polars'
import { createUniformSlipstream } from './wake'

export interface DesignVlmSurface extends VlmSurface {
  componentId: string
  componentName: string
  role: string
  /** 布尔元数据中的站位已是世界坐标，不再重复应用合并部件 frame。 */
  worldResolved?: boolean
}

export interface DesignVlmMesh {
  surfaces: DesignVlmSurface[]
  duplicateWingIds: string[]
}

export interface AeroComponentMetadata {
  /** 布尔前保留下来的 VLM 平均弦面，包含完整尾缘站位。 */
  liftingSurfaces?: DesignVlmSurface[]
  /** 可选的布尔前实体定义；用于避免将病态布尔拓扑直接用于源面元。 */
  sourceComponents?: Component[]
}

/** 从布尔／导入部件的元数据恢复升力面；没有元数据时绝不从三角网格猜尾缘。 */
export function liftingSurfacesFromMetadata(document: FastLDADocument): DesignVlmSurface[] {
  const surfaces: DesignVlmSurface[] = []
  for (const component of Object.values(document.components)) {
    const metadata = (component as Component & { aeroMeta?: AeroComponentMetadata }).aeroMeta
    for (const surface of metadata?.liftingSurfaces ?? []) {
      if (!Array.isArray(surface.stations) || surface.stations.length < 2) continue
      surfaces.push({
        ...surface,
        componentId: surface.componentId || component.id,
        componentName: surface.componentName || component.name,
        worldResolved: true,
      })
    }
  }
  return surfaces
}

/** 布尔前实体定义存在时优先用于升力求解；返回 null 表示只能直接使用当前网格。 */
export function sourceBodyDocumentFromMetadata(document: FastLDADocument): FastLDADocument | null {
  const components: FastLDADocument['components'] = {}
  for (const component of Object.values(document.components)) {
    const metadata = (component as Component & { aeroMeta?: AeroComponentMetadata }).aeroMeta
    for (const source of metadata?.sourceComponents ?? []) {
      if (source.type === 'body' || source.type === 'arm' || source.type === 'duct') components[source.id] = source
    }
  }
  return Object.keys(components).length > 0
    ? { ...document, components, rootOrder: Object.keys(components) }
    : null
}

function numberParam(component: Component, key: string, fallback: number): number {
  const value = component.params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringParam(component: Component, key: string, fallback: string): string {
  const value = component.params[key]
  return typeof value === 'string' ? value : fallback
}

/** 旋翼可独立选翼型；未设置时按唯一库翼型→主翼→稳定默认顺序解析，并显式提示。 */
export function resolveRotorAirfoil(document: FastLDADocument, component: Component): { airfoilId: string; automatic: boolean } {
  const explicit = stringParam(component, 'airfoilId', '')
  if (explicit) return { airfoilId: explicit, automatic: false }
  const ids = Object.keys(document.airfoils).sort()
  if (ids.length === 0) return { airfoilId: '', automatic: false }
  if (ids.length === 1) return { airfoilId: ids[0], automatic: true }
  const wings = Object.values(document.components).filter(item => item.type === 'wing')
    .sort((a, b) => Number(b.role === 'main_wing') - Number(a.role === 'main_wing'))
  for (const wing of wings) {
    const id = stringParam(wing, 'airfoilId', '')
    if (id && document.airfoils[id]) return { airfoilId: id, automatic: true }
    const sections = wing.params.sections
    if (Array.isArray(sections)) {
      for (const section of sections) {
        if (!section || typeof section !== 'object') continue
        const sectionId = (section as Record<string, unknown>).airfoilId
        if (typeof sectionId === 'string' && document.airfoils[sectionId]) return { airfoilId: sectionId, automatic: true }
      }
    }
  }
  return { airfoilId: ids[0], automatic: true }
}

function designSignature(component: Component): string {
  return JSON.stringify({ frame: component.frame, params: component.params, role: component.role })
}

export function buildDesignVlmMesh(
  document: FastLDADocument,
  options: { spanwisePanels?: number; chordwisePanels?: number; useAirfoilPolars?: boolean; allowMissingAirfoil?: boolean } = {},
): DesignVlmMesh {
  const seen = new Map<string, string>()
  const duplicateWingIds: string[] = []
  const surfaces: DesignVlmSurface[] = []
  const allowMissingAirfoil = options.allowMissingAirfoil ?? options.useAirfoilPolars === false
  for (const component of Object.values(document.components)) {
    if (component.type !== 'wing') continue
    const signature = designSignature(component)
    if (seen.has(signature)) {
      duplicateWingIds.push(component.id)
      continue
    }
    seen.set(signature, component.id)
    const params = component.params as unknown as WingParams
    const resolved = resolveWingSections(params)
    const right: VlmStation[] = resolved.map((section) => {
      const airfoilId = section.airfoilId
      const airfoil = document.airfoils[airfoilId]
      if (!airfoil) {
        if (allowMissingAirfoil) return {
          leadingEdge: section.leadingEdge.map((value) => value / 1000) as Vec3,
          chord: section.chord / 1000,
          twistDeg: section.twistDeg,
        }
        throw new Error(`E_AERO_AIRFOIL_MISSING:${component.name}:${airfoilId || '未指定'}；请先在翼面参数中设置翼型`)
      }
      return {
        leadingEdge: section.leadingEdge.map((value) => value / 1000) as Vec3,
        chord: section.chord / 1000,
        twistDeg: section.twistDeg,
        airfoilId,
        camber: meanCamberLine(airfoil),
      }
    })
    // 老项目可能没有 role：绕 X 约 90° 的翼面按垂尾处理，不能再做左右镜像。
    const role = component.role ?? (Math.abs(component.frame.rotationDeg[0]) >= 85 ? 'v_tail' : 'main_wing')
    const mirrored = role !== 'v_tail' && role !== 'winglet'
    const left = right.slice().reverse().map((station) => ({
      ...station,
      leadingEdge: [station.leadingEdge[0], -station.leadingEdge[1], station.leadingEdge[2]] as Vec3,
    }))
    const stations = mirrored && right[0].leadingEdge[1] === 0
      ? [...left, ...right.slice(1)]
      : mirrored ? [...left, ...right] : right
    surfaces.push({
      stations,
      spanwisePanels: options.spanwisePanels ?? 8,
      chordwisePanels: options.chordwisePanels ?? 4,
      incidenceDeg: numberParam(component, 'incidenceDeg', 0),
      rotationDeg: [...component.frame.rotationDeg],
      position: component.frame.position.map((value) => value / 1000) as Vec3,
      componentId: component.id,
      componentName: component.name,
      role,
    })
  }
  return { surfaces, duplicateWingIds }
}

export interface DesignAeroInput {
  /** 自由流速度 m/s，FastLDA 前飞通常 [-V,0,0]。 */
  freestream: Vec3
  angleOfAttackDeg?: number
  density?: number
  momentReference?: Vec3
  spanwisePanels?: number
  chordwisePanels?: number
  /** 每个旋翼／螺旋桨必须显式给 RPM；不存在的键不猜工况。 */
  rotorRpm?: Record<string, number>
  /** 明确关闭时允许旧项目按无黏平板对照，但不提供翼型性能结论。 */
  useAirfoilPolars?: boolean
  /** 已验证的 XFOIL 极曲线；缺省才保留无黏／测试模式。 */
  airfoilPolars?: Record<string, import('./airfoil-polars').AirfoilPolarData>
  kinematicViscosity?: number
  speedOfSound?: number
}

/** 有极曲线数据库时，旋翼必须找到对应真实翼型；缺数据不得回退默认测试曲线。 */
export function rotorPolarInput(airfoilId: string, input: DesignAeroInput): Pick<BemInput, 'polar' | 'polarId'> {
  if (!input.airfoilPolars) return {}
  const data = input.airfoilPolars[airfoilId]
  if (!data) throw new Error(`E_AERO_ROTOR_AIRFOIL_POLAR:${airfoilId || '未指定翼型'}`)
  return { polar: bemPolarFromData(data), polarId: airfoilId }
}

export interface DesignAeroResult {
  vlm: VlmResult
  mesh: DesignVlmMesh
  rotors: Record<string, BemResult>
  skippedRotorIds: string[]
  warnings: string[]
}

export function solveDesignAero(document: FastLDADocument, input: DesignAeroInput): DesignAeroResult {
  const mesh = buildDesignVlmMesh(document, input)
  const alpha = (input.angleOfAttackDeg ?? 0) * Math.PI / 180
  const speed = Math.hypot(...input.freestream)
  const freestream: Vec3 = [
    input.freestream[0] * Math.cos(alpha), input.freestream[1], input.freestream[2] + speed * Math.sin(alpha),
  ]
  const rotors: Record<string, BemResult> = {}
  const wakes: ReturnType<typeof createUniformSlipstream>[] = []
  const skippedRotorIds: string[] = []
  const warnings: string[] = []
  for (const component of Object.values(document.components)) {
    if (component.type !== 'rot' && component.type !== 'prop') continue
    const rpm = input.rotorRpm?.[component.id]
    if (rpm === undefined) {
      skippedRotorIds.push(component.id)
      continue
    }
    const diameter = numberParam(component, 'diameter', 800) / 1000
    const hubDiameter = numberParam(component, 'hubDiameter', 60) / 1000
    const pitch = numberParam(component, 'pitch', 114.3) / 1000
    const bladeShape = stringParam(component, 'bladeShape', 'apc_like')
    const stations = bladeStations({
      diameterMm: diameter * 1000,
      hubDiameterMm: hubDiameter * 1000,
      pitchMm: pitch * 1000,
      bladeShape: bladeShape === 'flat' || bladeShape === 'tapered' ? bladeShape : 'apc_like',
    }).map((station) => ({
      radius: station.radiusMm / 1000,
      chord: station.chordMm / 1000,
      pitchAngleDeg: station.pitchAngleDeg,
    }))
    const axis = normalize(transformDirection(component.frame, [0, 0, 1]))
    const axialSpeed = -dot(freestream, axis)
    const resolved = resolveRotorAirfoil(document, component)
    const airfoilId = resolved.airfoilId
    if (resolved.automatic) warnings.push(`${component.name}：未单独指定翼型，自动使用 ${document.airfoils[airfoilId]?.name ?? airfoilId}。`)
    const result = solveBem({
      radius: diameter / 2,
      hubRadius: hubDiameter / 2,
      bladeCount: Math.round(numberParam(component, 'bladeCount', 2)),
      rpm, stations, axialSpeed, density: input.density,
      kinematicViscosity: input.kinematicViscosity, speedOfSound: input.speedOfSound,
      ...rotorPolarInput(airfoilId, input),
    })
    rotors[component.id] = result
    wakes.push(createUniformSlipstream({
      center: component.frame.position.map((value) => value / 1000) as Vec3,
      axis, radius: diameter / 2, thrust: result.thrust, freestream, density: input.density,
    }))
    warnings.push(`${component.name}：弦长/桨距来自概念外形分布，尚不是 APC 实测气动模型。`)
  }
  if (Object.values(document.components).some((component) => component.type === 'misc' && component.mesh)) {
    warnings.push('布尔/导入三角网格未进入 VLM/BEM；不能把网格中的旋翼外形当作气动参数。')
  }
  const externalVelocity = wakes.length === 0 ? undefined : (point: Vec3): Vec3 =>
    wakes.reduce((velocity, wake) => add(velocity, wake.velocityAt(point)), [0, 0, 0] as Vec3)
  const vlm = solveVlm({
    surfaces: mesh.surfaces,
    freestream: input.freestream,
    angleOfAttackDeg: input.angleOfAttackDeg,
    density: input.density,
    momentReference: input.momentReference,
    externalVelocity,
  })
  return { vlm, mesh, rotors, skippedRotorIds, warnings: [...warnings, ...vlm.warnings] }
}
