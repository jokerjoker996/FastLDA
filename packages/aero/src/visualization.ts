/** 求解结果到精细显示网格与全机空间采样的适配；显示 LOD 不改变数值面元。 */
import type { Component, FastLDADocument } from '@fastlda/contracts'
import {
  airfoilGeometryFromAsset, buildWingSurface, generatePart, transformPoint,
  type FramePose, type MeshData,
} from '@fastlda/geometry'
import { coupledInducedVelocity, type CoupledResult } from './coupled'
import { worldFrame, type DesignIterativeResult } from './coupled-design'
import { cross, magnitude, sub, type Vec3 } from './math'

export interface AeroDisplayMeshData {
  componentId: string
  componentName: string
  componentType: string
  /** 世界坐标 m。 */
  positions: number[]
  indices: number[]
  /** 每个显示顶点的标量；none 时为空数组。 */
  values: number[]
  scalar: 'cp' | 'sectionCl' | 'none'
}

export interface AeroFieldSampleData {
  position: Vec3
  velocity: Vec3
}

export interface AeroVisualizationData {
  displayMeshes: AeroDisplayMeshData[]
  fieldSamples: AeroFieldSampleData[]
  bounds: { min: Vec3; max: Vec3 }
}

function mirrorPoint(point: Vec3, plane: Component['mirrorPlane']): Vec3 {
  if (plane === 'xy') return [point[0], point[1], -point[2]]
  if (plane === 'xz') return [point[0], -point[1], point[2]]
  if (plane === 'yz') return [-point[0], point[1], point[2]]
  return point
}

function rawDisplayMesh(document: FastLDADocument, component: Component): MeshData | null {
  if (component.mesh) return component.mesh
  if (component.type === 'wing' && !component.assetId) {
    const airfoils = Object.fromEntries(Object.values(document.airfoils ?? {}).map((asset) => [
      asset.id, airfoilGeometryFromAsset(asset as never),
    ]))
    const surface = buildWingSurface({
      params: component.params as never,
      airfoils,
      style: {
        spanwiseSubdivisions: 10,
        smoothInterpolation: component.params['interpolation'] !== 'linear',
        chordwisePoints: 41,
      },
    })
    return { positions: surface.positions, indices: surface.indices }
  }
  const templateId = component.type === 'body' ? 'fastlda.body'
    : component.type === 'arm' ? 'fastlda.arm'
      : component.type === 'rot' || component.type === 'prop' ? 'fastlda.rot.prop'
        : component.type === 'duct' ? 'fastlda.duct' : null
  if (!templateId || component.assetId) return null
  return generatePart({
    templateId: component.geometry?.templateId ?? templateId,
    params: component.params,
    lod: 'final',
  }).mesh
}

interface ScalarSample { point: Vec3; value: number }

/** 逆距离加权只用于显示插值；不会回写或平滑求解器原始输出。 */
function interpolate(samples: readonly ScalarSample[], point: Vec3): number {
  if (samples.length === 0) return 0
  const nearest: { distance: number; value: number }[] = []
  for (const sample of samples) {
    const delta = sub(sample.point, point)
    const distance = delta[0] ** 2 + delta[1] ** 2 + delta[2] ** 2
    if (distance < 1e-16) return sample.value
    const entry = { distance, value: sample.value }
    let insert = nearest.length
    while (insert > 0 && nearest[insert - 1].distance > distance) insert -= 1
    nearest.splice(insert, 0, entry)
    if (nearest.length > 6) nearest.pop()
  }
  let weightSum = 0
  let valueSum = 0
  for (const item of nearest) {
    const weight = 1 / Math.max(item.distance, 1e-12)
    weightSum += weight
    valueSum += item.value * weight
  }
  return valueSum / weightSum
}

function componentSamples(document: FastLDADocument, component: Component, coupled: CoupledResult): {
  bodySamples: { point: Vec3; value: number }[]
  wingSamples: { point: Vec3; value: number }[]
} {
  let bodySamples = coupled.bodyPanels
    .filter((panel) => panel.componentId === component.id)
    .map((panel) => ({ point: panel.centroid, value: panel.cp }))
  let wingSamples = coupled.wingPanels
    .filter((panel) => panel.componentId === component.id)
    .map((panel) => ({ point: panel.boundMidpoint, value: panel.sectionCl }))
  if (component.mirrorPlane) {
    const relations = Object.values(document.relations ?? {}).filter((relation) =>
      relation.kind === 'mirror' && relation.memberIds.includes(component.id))
    for (const relation of relations) {
      for (const sourceId of relation.memberIds) {
        if (sourceId === component.id) continue
        if (bodySamples.length === 0) {
          bodySamples = coupled.bodyPanels
            .filter((panel) => panel.componentId === sourceId)
            .map((panel) => ({ point: mirrorPoint(panel.centroid, component.mirrorPlane), value: panel.cp }))
        }
        if (wingSamples.length === 0) {
          wingSamples = coupled.wingPanels
            .filter((panel) => panel.componentId === sourceId)
            .map((panel) => ({ point: mirrorPoint(panel.boundMidpoint, component.mirrorPlane), value: panel.sectionCl }))
        }
      }
    }
  }
  return { bodySamples, wingSamples }
}

function componentMesh(
  document: FastLDADocument,
  component: Component,
  coupled: CoupledResult,
): AeroDisplayMeshData | null {
  const mesh = rawDisplayMesh(document, component)
  if (!mesh || mesh.indices.length < 3) return null
  const frame: FramePose = worldFrame(document, component)
  const geometryMirror = component.type === 'rot' || component.type === 'prop' ? undefined : component.mirrorPlane
  const positions: number[] = []
  for (let index = 0; index < mesh.positions.length; index += 3) {
    const local = mirrorPoint([
      mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2],
    ], geometryMirror)
    const world = transformPoint(frame, local)
    positions.push(world[0] / 1000, world[1] / 1000, world[2] / 1000)
  }
  const indices = [...mesh.indices]
  if (geometryMirror) {
    for (let index = 0; index < indices.length; index += 3) {
      const swap = indices[index + 1]
      indices[index + 1] = indices[index + 2]
      indices[index + 2] = swap
    }
  }
  const { bodySamples, wingSamples } = componentSamples(document, component, coupled)
  const scalar = wingSamples.length > 0 && component.type === 'wing' ? 'sectionCl'
    : bodySamples.length > 0 ? 'cp' : 'none'
  const samples = scalar === 'sectionCl' ? wingSamples : bodySamples
  const values: number[] = []
  if (scalar !== 'none') {
    for (let index = 0; index < positions.length; index += 3) {
      values.push(interpolate(samples, [positions[index], positions[index + 1], positions[index + 2]]))
    }
  }
  return {
    componentId: component.id, componentName: component.name, componentType: component.type,
    positions, indices, values, scalar,
  }
}

function visualizationBounds(meshes: readonly AeroDisplayMeshData[], coupled: CoupledResult): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  const include = (point: Vec3): void => {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis])
      max[axis] = Math.max(max[axis], point[axis])
    }
  }
  for (const mesh of meshes) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      include([mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2]])
    }
  }
  if (meshes.length === 0) {
    for (const panel of coupled.bodyPanels) for (const point of panel.vertices) include(point)
    for (const panel of coupled.wingPanels) {
      include(panel.boundLeft)
      include(panel.boundRight)
    }
  }
  if (!Number.isFinite(min[0])) return { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }
  return { min, max }
}

function buildFieldSamples(coupled: CoupledResult): AeroFieldSampleData[] {
  const panels = coupled.wingPanels
  if (panels.length === 0) return []
  const samples: AeroFieldSampleData[] = []
  // 只显示翼面近场的真实诱导速度；密网格时均匀抽稀，避免箭头覆盖整机。
  const stride = Math.max(1, Math.ceil(panels.length / 48))
  for (let index = 0; index < panels.length; index += stride) {
    const panel = panels[index]
    const span = Math.max(1e-6, magnitude(sub(panel.boundLeft, panel.boundRight)))
    const chord = Math.max(1e-6, panel.area / span)
    const offset = Math.max(0.01, 0.3 * chord, 0.15 * span)
    // 法向随部件姿态旋转，因此垂尾和 V 尾也沿自身两侧采样。
    for (const side of [-1, 1]) {
      const position: Vec3 = [
        panel.boundMidpoint[0] + side * panel.normal[0] * offset,
        panel.boundMidpoint[1] + side * panel.normal[1] * offset,
        panel.boundMidpoint[2] + side * panel.normal[2] * offset,
      ]
      samples.push({ position, velocity: coupledInducedVelocity(position, coupled) })
    }
  }
  return samples
}

export function buildAeroVisualization(document: FastLDADocument, result: DesignIterativeResult): AeroVisualizationData {
  const displayMeshes = Object.values(document.components)
    .map((component) => componentMesh(document, component, result.coupled))
    .filter((mesh): mesh is AeroDisplayMeshData => mesh !== null)
  const bounds = visualizationBounds(displayMeshes, result.coupled)
  return {
    displayMeshes,
    bounds,
    fieldSamples: buildFieldSamples(result.coupled),
  }
}

/** 供显示层诊断非法网格，不参与数值求解。 */
export function displayMeshTriangleNormal(mesh: AeroDisplayMeshData, triangleIndex: number): Vec3 {
  const offset = triangleIndex * 3
  const vertex = (corner: number): Vec3 => {
    const index = mesh.indices[offset + corner] * 3
    return [mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2]]
  }
  const normal = cross(sub(vertex(1), vertex(0)), sub(vertex(2), vertex(0)))
  const length = magnitude(normal)
  return length > 1e-16 ? normal.map((value) => value / length) as Vec3 : [0, 0, 1]
}
