/** 设计树到翼身耦合求解器的几何与旋翼适配。 */
import type { Component, FastLDADocument } from '@fastlda/contracts'
import {
  airfoilGeometryFromAsset, bladeStations, buildWingSurface, composePose, ductProfile, generatePart,
  meshDiagnostics, transformDirection, transformPoint,
  type FramePose, type MeshData,
} from '@fastlda/geometry'
import { buildDesignVlmMesh, liftingSurfacesFromMetadata, resolveRotorAirfoil, rotorPolarInput, sourceBodyDocumentFromMetadata, type DesignAeroInput, type DesignVlmMesh } from './design'
import { solveBem, type BemResult, type BemStation } from './bem'
import { buildCylinderPanels, buildEllipsoidPanels } from './body-geometry'
import { coupledInducedVelocity, solveCoupled, type CoupledResult } from './coupled'
import { solveVortexRingAsCoupled } from './vortex-ring-design'
import { add, cross, dot, magnitude, normalize, scale, sub, type Vec3 } from './math'
import { makeSourceTriangle, type SourcePanelGeometry } from './source'
import { decimateMeshForAero } from './mesh-decimation'
import { createDuctedSlipstream, createUniformSlipstream } from './wake'
import { applyWingPolarCorrections } from './wing-viscous'

function numberParam(component: Component, key: string, fallback: number): number {
  const value = component.params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringParam(component: Component, key: string, fallback: string): string {
  const value = component.params[key]
  return typeof value === 'string' ? value : fallback
}

function vectorParam(component: Component, key: string, fallback: Vec3): Vec3 {
  const value = component.params[key]
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')
    ? [value[0], value[1], value[2]] : fallback
}

export function worldFrame(document: FastLDADocument, component: Component, seen = new Set<string>()): FramePose {
  if (seen.has(component.id)) throw new Error('E_AERO_PARENT_CYCLE')
  const parent = component.parentId ? document.components[component.parentId] : undefined
  if (!parent) return component.frame
  seen.add(component.id)
  return composePose(worldFrame(document, parent, seen), component.frame)
}

function mirrorPoint(point: Vec3, plane: Component['mirrorPlane']): Vec3 {
  if (plane === 'xy') return [point[0], point[1], -point[2]]
  if (plane === 'xz') return [point[0], -point[1], point[2]]
  if (plane === 'yz') return [-point[0], point[1], point[2]]
  return point
}

function refineGeneratedPanels(panels: SourcePanelGeometry[], depth: number): SourcePanelGeometry[] {
  let refined = panels
  for (let level = 0; level < depth; level += 1) {
    refined = refined.flatMap((panel) => {
      const [a, b, c] = panel.vertices
      const ab = scale(add(a, b), 0.5)
      const bc = scale(add(b, c), 0.5)
      const ca = scale(add(c, a), 0.5)
      return [
        makeSourceTriangle(a, ab, ca, undefined, panel.componentId),
        makeSourceTriangle(ab, b, bc, undefined, panel.componentId),
        makeSourceTriangle(ca, bc, c, undefined, panel.componentId),
        makeSourceTriangle(ab, bc, ca, undefined, panel.componentId),
      ]
    })
  }
  return refined
}

function generatedPanels(component: Component, mesh: MeshData, frame: FramePose, warnings?: string[], refinement = 0): SourcePanelGeometry[] {
  const panels: SourcePanelGeometry[] = []
  let skipped = 0
  const point = (index: number): Vec3 => {
    // geometry 网格与 FramePose 均为 mm；先完成装配变换，再统一换算为气动内核的 m。
    // 不能先把局部顶点换成 m 再叠加 mm 位移，否则非零位置会被放大 1000 倍。
    const local = mirrorPoint([
      mesh.positions[index * 3],
      mesh.positions[index * 3 + 1],
      mesh.positions[index * 3 + 2],
    ], component.mirrorPlane)
    return transformPoint(frame, local).map((value) => value / 1000) as Vec3
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i]
    const b = mesh.indices[i + 1]
    const c = mesh.indices[i + 2]
    const pa = point(a)
    const pb = point(b)
    const pc = point(c)
    if (magnitude(cross(sub(pb, pa), sub(pc, pa))) / 2 <= 1e-14) {
      skipped += 1
      continue
    }
    const swap = component.mirrorPlane !== undefined
    panels.push(makeSourceTriangle(pa, swap ? pc : pb, swap ? pb : pc, undefined, component.id))
  }
  if (skipped > 0) warnings?.push(`${component.name}：跳过 ${skipped} 个零面积三角面元。`)
  return refineGeneratedPanels(panels, refinement)
}

export interface DesignBodyMesh {
  panels: SourcePanelGeometry[]
  warnings: string[]
}

export type AeroMeshQuality = 'low' | 'medium' | 'high'

export interface DesignBodyMeshOptions {
  meshQuality?: AeroMeshQuality
  bodyAxialPanels?: number
  bodyRadialPanels?: number
  armAxialPanels?: number
  armRadialPanels?: number
  generatedMeshLod?: 'preview' | 'final'
  generatedMeshRefinement?: number
  /** 非升力绕流默认包含厚翼；涡环升力模式关闭以避免翼面重复建模。 */
  includeWingPanels?: boolean
}

const BODY_MESH_QUALITY = {
  low: { bodyAxial: 4, bodyRadial: 10, armAxial: 2, armRadial: 10, lod: 'preview', refinement: 0 },
  medium: { bodyAxial: 6, bodyRadial: 16, armAxial: 3, armRadial: 12, lod: 'preview', refinement: 1 },
  high: { bodyAxial: 8, bodyRadial: 20, armAxial: 4, armRadial: 16, lod: 'final', refinement: 0 },
} as const

export function buildDesignBodyMesh(
  document: FastLDADocument,
  options: DesignBodyMeshOptions = {},
): DesignBodyMesh {
  const preset = BODY_MESH_QUALITY[options.meshQuality ?? 'low']
  const generatedLod = options.generatedMeshLod ?? preset.lod
  const generatedRefinement = Math.max(0, Math.min(2, Math.round(options.generatedMeshRefinement ?? preset.refinement)))
  const panels: SourcePanelGeometry[] = []
  const warnings: string[] = []
  let degenerateCount = 0
  const onDegenerate = (): void => { degenerateCount += 1 }
  for (const component of Object.values(document.components)) {
    const frame = worldFrame(document, component)
    // 直接面元生成器已经使用 m，因此其装配位移也必须先由 mm 换成 m。
    const directFrame = {
      position: frame.position.map((value) => value / 1000) as Vec3,
      rotationDeg: frame.rotationDeg,
    }
    if ((component.type === 'body' || component.type === 'arm' || component.type === 'duct') && component.mesh) {
      panels.push(...generatedPanels(component, component.mesh, frame, warnings, generatedRefinement))
      warnings.push(`${component.name}：按部件持久网格生成源面元，不再使用原参数化外形。`)
      continue
    }
    if (component.type === 'body') {
      const shape = stringParam(component, 'shape', 'ellipsoid')
      if (shape !== 'sections') {
        panels.push(...buildEllipsoidPanels({
          length: numberParam(component, 'length', 700) / 1000,
          width: numberParam(component, 'width', 120) / 1000,
          height: numberParam(component, 'height', 120) / 1000,
          axialSegments: options.bodyAxialPanels ?? preset.bodyAxial,
          radialSegments: options.bodyRadialPanels ?? preset.bodyRadial,
          frame: directFrame, componentId: component.id, onDegenerate,
        }))
      } else {
        const generated = generatePart({
          templateId: component.geometry?.templateId ?? 'fastlda.body', params: component.params, lod: generatedLod,
        })
        panels.push(...generatedPanels(component, generated.mesh, frame, warnings, generatedRefinement))
        warnings.push(`${component.name}：截面机身使用现有闭合绕序生成源面元；复杂凹体需额外检查法线。`)
      }
    } else if (component.type === 'arm') {
      const section = stringParam(component, 'section', 'round')
      if (section === 'round') {
        const root = mirrorPoint(vectorParam(component, 'root', [0, 0, 0]).map((v) => v / 1000) as Vec3, component.mirrorPlane)
        const tip = mirrorPoint(vectorParam(component, 'tip', [400, 0, 0]).map((v) => v / 1000) as Vec3, component.mirrorPlane)
        const radius = numberParam(component, 'diameter', 25) / 2000
        const taper = Math.min(1, Math.max(0.1, numberParam(component, 'taper', 0.8)))
        panels.push(...buildCylinderPanels({
          start: root, end: tip, radiusStart: radius, radiusEnd: radius * taper,
          axialSegments: options.armAxialPanels ?? preset.armAxial,
          radialSegments: options.armRadialPanels ?? preset.armRadial,
          frame: directFrame, componentId: component.id, onDegenerate,
        }))
      } else {
        const generated = generatePart({
          templateId: component.geometry?.templateId ?? 'fastlda.arm', params: component.params, lod: generatedLod,
        })
        panels.push(...generatedPanels(component, generated.mesh, frame, warnings, generatedRefinement))
        warnings.push(`${component.name}：非圆截面机臂使用现有网格；未包含专用黏性阻力模型。`)
      }
    } else if (component.type === 'duct') {
      const generated = generatePart({
        templateId: component.geometry?.templateId ?? 'fastlda.duct', params: component.params, lod: generatedLod,
      })
      panels.push(...generatedPanels(component, generated.mesh, frame, warnings, generatedRefinement))
      warnings.push(`${component.name}：涵道按空心环壁进入源面元；不包含尖隙泄漏涡和黏性扩压修正。`)
    }
  }
  if (degenerateCount > 0) warnings.push(`直接几何生成阶段共跳过 ${degenerateCount} 个近零面积面元。`)
  return { panels, warnings }
}

/** 全三维非升力绕流：所有非旋翼部件统一进入三角源面元，包括布尔合并网格和厚翼。 */
export function buildFull3dBodyMesh(
  document: FastLDADocument,
  options: DesignBodyMeshOptions = {},
): DesignBodyMesh {
  const quality = options.meshQuality ?? 'low'
  const triangleBudget = quality === 'high' ? 3500 : quality === 'medium' ? 1500 : 600
  const components = { ...document.components }
  const decimationWarnings: string[] = []
  for (const component of Object.values(document.components)) {
    if (!component.mesh || component.mesh.indices.length / 3 <= triangleBudget) continue
    const decimated = decimateMeshForAero(component.mesh, triangleBudget)
    components[component.id] = { ...component, mesh: decimated.mesh }
    decimationWarnings.push(...decimated.warnings.map((warning) => `${component.name}：${warning}`))
  }
  const preparedDocument = { ...document, components }
  const base = buildDesignBodyMesh(preparedDocument, { ...options, generatedMeshRefinement: 0 })
  const panels = [...base.panels]
  const warnings = [...decimationWarnings, ...base.warnings]
  // 全三维精度由减密预算和翼面采样共同控制，不再对面元重复做四倍细分。
  const refinement = 0
  const includeWingPanels = options.includeWingPanels ?? true
  const wingStyle = quality === 'high'
    ? { spanwiseSubdivisions: 12, chordwisePoints: 41 }
    : quality === 'medium' ? { spanwiseSubdivisions: 8, chordwisePoints: 25 } : { spanwiseSubdivisions: 4, chordwisePoints: 17 }
  for (const component of Object.values(preparedDocument.components)) {
    if (!includeWingPanels && component.type === 'wing') continue
    if (component.type === 'rot' || component.type === 'prop' || component.type === 'body' || component.type === 'arm' || component.type === 'duct') continue
    let mesh: MeshData | undefined
    if (component.mesh) {
      mesh = component.mesh
    } else if (component.type === 'wing' && !component.assetId) {
      const airfoils = Object.fromEntries(Object.values(document.airfoils ?? {}).map((asset) => [
        asset.id, airfoilGeometryFromAsset(asset as never),
      ]))
      const surface = buildWingSurface({
        params: component.params as never, airfoils,
        style: { ...wingStyle, smoothInterpolation: component.params['interpolation'] !== 'linear' },
      })
      mesh = { positions: surface.positions, indices: surface.indices }
    }
    if (!mesh) {
      if (component.type === 'wing') warnings.push(`${component.name}：没有可用于全三维面元的表面网格，已跳过。`)
      continue
    }
    if (mesh.indices.length / 3 > triangleBudget) {
      const decimated = decimateMeshForAero(mesh, triangleBudget)
      mesh = decimated.mesh
      warnings.push(...decimated.warnings.map((warning) => `${component.name}：${warning}`))
    }
    const diagnostics = meshDiagnostics(mesh)
    if (diagnostics.boundaryEdgeCount > 0 || diagnostics.nonManifoldEdgeCount > 0 || diagnostics.inconsistentWindingCount > 0) {
      warnings.push(
        `${component.name}：网格拓扑需检查（边界边 ${diagnostics.boundaryEdgeCount}，非流形边 ${diagnostics.nonManifoldEdgeCount}，绕序不一致 ${diagnostics.inconsistentWindingCount}）；结果按实验绕流解释。`,
      )
    }
    panels.push(...generatedPanels(component, mesh, worldFrame(preparedDocument, component), warnings, refinement))
  }
  return { panels, warnings }
}

export interface DesignDuctModel {
  componentId: string
  center: Vec3
  axis: Vec3
  height: number
  innerRadius: number
}

export function buildDuctModels(document: FastLDADocument): DesignDuctModel[] {
  const models: DesignDuctModel[] = []
  for (const component of Object.values(document.components)) {
    if (component.type !== 'duct') continue
    const frame = worldFrame(document, component)
    const profile = ductProfile({
      innerDiameterMm: numberParam(component, 'innerDiameter', 320),
      heightMm: numberParam(component, 'height', 120),
      wallThicknessMm: numberParam(component, 'wallThickness', 8),
      lipRadiusMm: numberParam(component, 'lipRadius', 4),
      lipType: stringParam(component, 'lipType', 'round') === 'sharp' ? 'sharp' : 'round',
      exitContraction: numberParam(component, 'exitContraction', 0),
    })
    models.push({
      componentId: component.id,
      center: frame.position.map((value) => value / 1000) as Vec3,
      axis: normalize(transformDirection(frame, [0, 0, 1])),
      height: numberParam(component, 'height', 120) / 1000,
      innerRadius: profile.innerRadiusMm / 1000,
    })
  }
  return models
}

export function createRotorWake(
  model: DesignRotorModel,
  thrust: number,
  freestream: Vec3,
  density: number | undefined,
  ducts: readonly DesignDuctModel[],
): ReturnType<typeof createUniformSlipstream> {
  const duct = model.ductId ? ducts.find((item) => item.componentId === model.ductId) : undefined
  if (duct) return createDuctedSlipstream({
    center: model.center, axis: model.axis, radius: model.radius,
    thrust, freestream, density, maxRadius: duct.innerRadius,
  })
  return createUniformSlipstream({ center: model.center, axis: model.axis, radius: model.radius, thrust, freestream, density })
}

export interface DesignRotorModel {
  componentId: string
  name: string
  center: Vec3
  axis: Vec3
  radius: number
  hubRadius: number
  bladeCount: number
  rpm: number
  airfoilId: string
  stations: BemStation[]
  ductId?: string
  /** 涵道最小内壁半径扣除旋翼中心偏移和旋翼半径后的间隙，m。 */
  tipClearance?: number
  result?: BemResult
}

export function buildDesignRotorModels(document: FastLDADocument, input: DesignAeroInput): {
  models: DesignRotorModel[]
  skippedRotorIds: string[]
  warnings: string[]
} {
  const models: DesignRotorModel[] = []
  const skippedRotorIds: string[] = []
  const warnings: string[] = []
  for (const component of Object.values(document.components)) {
    if (component.type !== 'rot' && component.type !== 'prop') continue
    const rpm = input.rotorRpm?.[component.id]
    if (rpm === undefined) {
      skippedRotorIds.push(component.id)
      continue
    }
    const frame = worldFrame(document, component)
    const shape = stringParam(component, 'bladeShape', 'apc_like')
    const resolvedAirfoil = resolveRotorAirfoil(document, component)
    const airfoilId = resolvedAirfoil.airfoilId
    models.push({
      componentId: component.id,
      name: component.name,
      center: frame.position.map((value) => value / 1000) as Vec3,
      axis: normalize(transformDirection(frame, [0, 0, 1])),
      radius: numberParam(component, 'diameter', 800) / 2000,
      hubRadius: numberParam(component, 'hubDiameter', 60) / 2000,
      bladeCount: Math.round(numberParam(component, 'bladeCount', 2)),
      rpm, airfoilId,
      stations: bladeStations({
        diameterMm: numberParam(component, 'diameter', 800),
        hubDiameterMm: numberParam(component, 'hubDiameter', 60),
        pitchMm: numberParam(component, 'pitch', 114.3),
        bladeShape: shape === 'flat' || shape === 'tapered' ? shape : 'apc_like',
      }).map((station) => ({
        radius: station.radiusMm / 1000,
        chord: station.chordMm / 1000,
        pitchAngleDeg: station.pitchAngleDeg,
      })),
    })
    if (resolvedAirfoil.automatic) warnings.push(`${component.name}：未单独指定翼型，自动使用 ${document.airfoils[airfoilId]?.name ?? airfoilId}。`)
    warnings.push(input.airfoilPolars?.[airfoilId]
      ? `${component.name}：使用 ${document.airfoils[airfoilId]?.name ?? airfoilId} 的 XFOIL 极曲线；桨叶平面形状仍为概念分布。`
      : `${component.name}：当前为概念桨叶分布；真实性能需 APC/实测几何和极曲线。`)
  }
  const ducts = buildDuctModels(document)
  for (const model of models) {
    let best: { duct: DesignDuctModel; clearance: number } | undefined
    for (const duct of ducts) {
      const relative = sub(model.center, duct.center)
      const axial = dot(relative, duct.axis)
      if (Math.abs(dot(model.axis, duct.axis)) < 0.98 || Math.abs(axial) > duct.height / 2) continue
      const radial = Math.hypot(...sub(relative, scale(duct.axis, axial)))
      const clearance = duct.innerRadius - radial - model.radius
      if (clearance >= 0 && (!best || clearance < best.clearance)) best = { duct, clearance }
      else if (clearance < 0) warnings.push(`${model.name} 与 ${duct.componentId} 的几何尖隙为负，按自由旋翼处理并检查干涉。`)
    }
    if (best) {
      model.ductId = best.duct.componentId
      model.tipClearance = best.clearance
    }
  }
  return { models, skippedRotorIds, warnings }
}

export type AeroSolverMode = 'hybrid' | 'panel3d' | 'panel3d-lifting'

export interface DesignCoupledInput extends DesignAeroInput, DesignBodyMeshOptions {
  /** hybrid：VLM＋源面元；panel3d：非升力绕流；panel3d-lifting：涡环＋尾缘刚性尾迹。 */
  solverMode?: AeroSolverMode
}

export interface DesignCoupledResult {
  coupled: CoupledResult
  mesh: DesignVlmMesh
  rotors: Record<string, BemResult>
  rotorModels: DesignRotorModel[]
  skippedRotorIds: string[]
  warnings: string[]
}

function buildSurfacesForMode(document: FastLDADocument, input: DesignCoupledInput): DesignVlmMesh {
  if (input.solverMode === 'panel3d') return { surfaces: [], duplicateWingIds: [] }
  const mesh = buildDesignVlmMesh(document, input)
  for (const surface of mesh.surfaces) {
    if (surface.worldResolved) continue
    const component = document.components[surface.componentId]
    const frame = worldFrame(document, component)
    surface.position = frame.position.map((value) => value / 1000) as Vec3
    surface.rotationDeg = [...frame.rotationDeg]
  }
  mesh.surfaces.push(...liftingSurfacesFromMetadata(document))
  return mesh
}

function buildBodiesForMode(document: FastLDADocument, input: DesignCoupledInput): DesignBodyMesh {
  if (input.solverMode === 'panel3d-lifting') {
    const sourceDocument = sourceBodyDocumentFromMetadata(document)
    if (sourceDocument) return buildDesignBodyMesh(sourceDocument, input)
    return buildFull3dBodyMesh(document, { ...input, includeWingPanels: false })
  }
  return (input.solverMode ?? 'hybrid') === 'panel3d' ? buildFull3dBodyMesh(document, input) : buildDesignBodyMesh(document, input)
}

function modeWarnings(document: FastLDADocument, input: DesignCoupledInput): string[] {
  if (input.solverMode === 'panel3d') {
    return ['全三维源面元用于非升力绕流；未加入尾缘 Kutta、环量和升力尾迹，机翼 CL／诱导阻力不作工程预测。']
  }
  if (input.solverMode === 'panel3d-lifting') {
    const warnings = ['全三维涡环升力模式为实验实现：显式尾缘＋刚性尾迹；翼面 Cp、自由尾迹和实验精度尚未验证。']
    if (sourceBodyDocumentFromMetadata(document)) warnings.push('升力实体网格使用布尔前气动元数据；布尔拓扑仅用于显示与非升力诊断。')
    return warnings
  }
  return Object.values(document.components).some((component) => component.type === 'misc' && component.mesh)
    ? ['布尔/导入网格未进入混合模式；需要全三维绕流或保留部件语义，不能从网格猜旋翼气动参数。']
    : []
}

function solveCoupledForMode(
  mesh: DesignVlmMesh,
  body: DesignBodyMesh,
  input: DesignCoupledInput,
  externalVelocity?: (point: Vec3) => Vec3,
  influenceMatrix?: number[][],
): CoupledResult {
  const coupled = input.solverMode === 'panel3d-lifting'
    ? solveVortexRingAsCoupled({
      surfaces: mesh.surfaces, bodies: body.panels, freestream: input.freestream,
      angleOfAttackDeg: input.angleOfAttackDeg, density: input.density,
      momentReference: input.momentReference, externalVelocity,
    })
    : solveCoupled({
      surfaces: mesh.surfaces, bodies: body.panels, freestream: input.freestream,
      angleOfAttackDeg: input.angleOfAttackDeg, density: input.density,
      momentReference: input.momentReference, externalVelocity, influenceMatrix,
    })
  return applyWingPolarCorrections(coupled, input)
}

function coupledNumericalWarnings(coupled: CoupledResult): string[] {
  const extreme = coupled.bodyPanels.some((panel) => Math.abs(panel.cp) > 100)
  return extreme
    ? ['检测到 |Cp|＞100 的病态面元：可能存在部件相交、碎面或近场病态，结果仅作网格诊断，不作为工程载荷结论。']
    : []
}

export function solveDesignCoupled(document: FastLDADocument, input: DesignCoupledInput): DesignCoupledResult {
  const mesh = buildSurfacesForMode(document, input)
  const body = buildBodiesForMode(document, input)
  const rotor = buildDesignRotorModels(document, input)
  const ducts = buildDuctModels(document)
  const alpha = (input.angleOfAttackDeg ?? 0) * Math.PI / 180
  const speed = Math.hypot(...input.freestream)
  const freestream: Vec3 = [input.freestream[0] * Math.cos(alpha), input.freestream[1], input.freestream[2] + speed * Math.sin(alpha)]
  const rotors: Record<string, BemResult> = {}
  const wakes: ReturnType<typeof createUniformSlipstream>[] = []
  for (const model of rotor.models) {
    const result = solveBem({
      radius: model.radius, hubRadius: model.hubRadius, bladeCount: model.bladeCount,
      rpm: model.rpm, stations: model.stations, axialSpeed: -dot(freestream, model.axis), density: input.density,
      kinematicViscosity: input.kinematicViscosity, speedOfSound: input.speedOfSound,
      ...rotorPolarInput(model.airfoilId, input),
    })
    model.result = result
    rotors[model.componentId] = result
    wakes.push(createRotorWake(model, result.thrust, freestream, input.density, ducts))
  }
  const externalVelocity = wakes.length === 0 ? undefined : (point: Vec3): Vec3 =>
    wakes.reduce((velocity, wake) => add(velocity, wake.velocityAt(point)), [0, 0, 0] as Vec3)
  const coupled = solveCoupledForMode(mesh, body, input, externalVelocity)
  const warnings = [...body.warnings, ...rotor.warnings, ...coupled.warnings, ...modeWarnings(document, input), ...coupledNumericalWarnings(coupled)]
  return { coupled, mesh, rotors, rotorModels: rotor.models, skippedRotorIds: rotor.skippedRotorIds, warnings }
}


export interface DesignIterativeInput extends DesignCoupledInput {
  maxIterations?: number
  relaxation?: number
  tolerance?: number
}

export interface DesignIterativeResult extends DesignCoupledResult {
  iterations: number
  converged: boolean
  residualHistory: number[]
}

function diskBasis(axis: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const first = normalize(cross(axis, helper))
  return [first, normalize(cross(axis, first))]
}

/** 桨盘上周向平均干扰速度；扣除自身滑流，避免与 BEM 自诱导重复。 */
function rotorInterference(
  model: DesignRotorModel,
  previous: CoupledResult | undefined,
  ownWake: ReturnType<typeof createUniformSlipstream> | undefined,
): Vec3 {
  if (!previous) return [0, 0, 0]
  const [e1, e2] = diskBasis(model.axis)
  let average: Vec3 = [0, 0, 0]
  const radius = 0.7 * model.radius
  for (let i = 0; i < 8; i += 1) {
    const angle = i * Math.PI / 4
    const point = add(model.center, add(scale(e1, radius * Math.cos(angle)), scale(e2, radius * Math.sin(angle))))
    let velocity = coupledInducedVelocity(point, previous)
    if (ownWake) velocity = sub(velocity, ownWake.velocityAt(point))
    average = add(average, scale(velocity, 1 / 8))
  }
  return average
}

/** 旋翼 BEM 与翼身联立场的双向松弛迭代。 */
export function solveDesignIterative(document: FastLDADocument, input: DesignIterativeInput): DesignIterativeResult {
  const mesh = buildSurfacesForMode(document, input)
  const body = buildBodiesForMode(document, input)
  const rotor = buildDesignRotorModels(document, input)
  const ducts = buildDuctModels(document)
  const alpha = (input.angleOfAttackDeg ?? 0) * Math.PI / 180
  const speed = Math.hypot(...input.freestream)
  const freestream: Vec3 = [input.freestream[0] * Math.cos(alpha), input.freestream[1], input.freestream[2] + speed * Math.sin(alpha)]
  const maxIterations = Math.max(1, Math.round(input.maxIterations ?? 20))
  const relaxation = Math.min(1, Math.max(0.05, input.relaxation ?? 0.4))
  const tolerance = input.tolerance ?? 1e-3
  const accepted = new Map<string, number>()
  const residualHistory: number[] = []
  const rotors: Record<string, BemResult> = {}
  let coupled: CoupledResult | undefined
  let converged = rotor.models.length === 0
  let iterations = 0

  for (iterations = 1; iterations <= maxIterations; iterations += 1) {
    const previousWakes = new Map<string, ReturnType<typeof createUniformSlipstream>>()
    for (const model of rotor.models) {
      const previousThrust = accepted.get(model.componentId)
      if (previousThrust !== undefined) {
        previousWakes.set(model.componentId, createRotorWake(model, previousThrust, freestream, input.density, ducts))
      }
    }
    const target = new Map<string, number>()
    let residual = 0
    for (const model of rotor.models) {
      const interference = rotorInterference(model, coupled, previousWakes.get(model.componentId))
      const result = solveBem({
        radius: model.radius, hubRadius: model.hubRadius, bladeCount: model.bladeCount,
        rpm: model.rpm, stations: model.stations,
        axialSpeed: -dot(add(freestream, interference), model.axis), density: input.density,
        kinematicViscosity: input.kinematicViscosity, speedOfSound: input.speedOfSound,
        ...rotorPolarInput(model.airfoilId, input),
      })
      model.result = result
      rotors[model.componentId] = result
      target.set(model.componentId, result.thrust)
      const previousThrust = accepted.get(model.componentId) ?? 0
      residual = Math.max(residual, Math.abs(result.thrust - previousThrust) / Math.max(1, Math.abs(result.thrust)))
    }
    for (const model of rotor.models) {
      const previousThrust = accepted.get(model.componentId) ?? 0
      accepted.set(model.componentId, previousThrust + relaxation * (target.get(model.componentId)! - previousThrust))
    }
    residualHistory.push(residual)
    const wakes = rotor.models.map((model) => createRotorWake(model, accepted.get(model.componentId)!, freestream, input.density, ducts))
    const externalVelocity = wakes.length === 0 ? undefined : (point: Vec3): Vec3 =>
      wakes.reduce((velocity, wake) => add(velocity, wake.velocityAt(point)), [0, 0, 0] as Vec3)
    coupled = solveCoupledForMode(mesh, body, input, externalVelocity, coupled?.influenceMatrix)
    if (rotor.models.length === 0 || residual < tolerance) {
      converged = true
      break
    }
  }

  const warnings = [...body.warnings, ...rotor.warnings, ...coupled!.warnings, ...modeWarnings(document, input), ...coupledNumericalWarnings(coupled!)]
  if (!converged) warnings.push(`双向耦合在 ${maxIterations} 次迭代后仍未达到 ${tolerance} 的拉力残差阈值。`)
  return {
    coupled: coupled!, mesh, rotors, rotorModels: rotor.models,
    skippedRotorIds: rotor.skippedRotorIds, warnings,
    iterations, converged, residualHistory,
  }
}
