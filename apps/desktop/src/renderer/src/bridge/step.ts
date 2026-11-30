/** 实验 STEP 导出：机身/圆机臂精确建模，翼面截面放样，其余部件走网格转换。 */
import {
  applyIncidenceAndFrame, composePose, computeAirfoilMetrics, resolveSectionAirfoil,
  resolveWingSections, sectionRingPoints,
  type AirfoilGeometry, type WingParams,
} from '@fastlda/geometry'
import { writeBinaryStl } from '@fastlda/io'
import type { ComponentLike, DocumentLike } from '@fastlda/ui'
import { buildExchangeScene } from './exchange'
import { loadCad } from './cad-loader'

type Cad = typeof import('brepjs/quick')
type CadShape = import('brepjs/quick').AnyShape

export interface StepBuildResult {
  bytes: Uint8Array
  exactPartIds: string[]
  meshPartIds: string[]
  warnings: string[]
}

function numberParam(document: DocumentLike, id: string, key: string, fallback: number): number {
  const value = document.components[id]?.params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function vectorParam(document: DocumentLike, id: string, key: string, fallback: [number, number, number]): [number, number, number] {
  const value = document.components[id]?.params[key]
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')
    ? [value[0], value[1], value[2]] : fallback
}

function stringParam(document: DocumentLike, id: string, key: string, fallback: string): string {
  const value = document.components[id]?.params[key]
  return typeof value === 'string' ? value : fallback
}

function worldFrame(document: DocumentLike, component: ComponentLike, seen = new Set<string>()): ReturnType<typeof composePose> {
  if (seen.has(component.id)) throw new Error('E_STEP_PARENT_CYCLE')
  const parent = component.parentId ? document.components[component.parentId] : undefined
  if (!parent) return component.frame
  seen.add(component.id)
  return composePose(worldFrame(document, parent, seen), component.frame)
}

function mirrorLocal(points: [number, number, number][], plane: ComponentLike['mirrorPlane']): [number, number, number][] {
  if (plane === 'xy') return points.map(([x, y, z]) => [x, y, -z])
  if (plane === 'xz') return points.map(([x, y, z]) => [x, -y, z])
  if (plane === 'yz') return points.map(([x, y, z]) => [-x, y, z])
  return points
}

function airfoilTable(document: DocumentLike): Record<string, AirfoilGeometry> {
  const table: Record<string, AirfoilGeometry> = {}
  for (const [id, airfoil] of Object.entries(document.airfoils ?? {})) {
    table[id] = {
      name: airfoil.name,
      upper: airfoil.upperPts,
      lower: airfoil.lowerPts,
      metrics: computeAirfoilMetrics(airfoil.upperPts, airfoil.lowerPts),
    }
  }
  return table
}

function buildWing(cad: Cad, document: DocumentLike, component: ComponentLike): CadShape {
  const params = component.params as unknown as WingParams
  const table = airfoilTable(document)
  const pose = worldFrame(document, component)
  const wires = resolveWingSections(params).map((section) => {
    const airfoil = resolveSectionAirfoil(section, { airfoils: table })
    const local = sectionRingPoints(section, airfoil, { chordwisePoints: 25 })
    const mirrored = mirrorLocal(local, component.mirrorPlane)
    const points = applyIncidenceAndFrame(mirrored, params.incidenceDeg, pose)
    const edges = points.map((point, index) => cad.line(point, points[(index + 1) % points.length]))
    return cad.unwrap(cad.wireLoop(edges))
  })
  return cad.unwrap(cad.loft(wires, { ruled: true }))
}

function placeExact(cad: Cad, shape: CadShape, component: ComponentLike, document: DocumentLike): CadShape {
  const pose = worldFrame(document, component)
  let wrapped = cad.shape(shape)
  if (component.mirrorPlane) {
    const normal: [number, number, number] = component.mirrorPlane === 'yz'
      ? [1, 0, 0] : component.mirrorPlane === 'xz' ? [0, 1, 0] : [0, 0, 1]
    wrapped = wrapped.mirror({ normal, at: [0, 0, 0] })
  }
  return wrapped.rotateX(pose.rotationDeg[0]).rotateY(pose.rotationDeg[1])
    .rotateZ(pose.rotationDeg[2]).translate(pose.position).val
}

export async function buildStepFromDocument(document: DocumentLike): Promise<StepBuildResult> {
  // 按需加载 WASM；不使用 STEP 的用户不支付 CAD 内核初始化成本。
  const cad = await loadCad()
  const scene = buildExchangeScene(document, true)
  const shapes: CadShape[] = []
  const exactPartIds: string[] = []
  const meshPartIds: string[] = []
  const warnings: string[] = []

  for (const node of scene.nodes) {
    const component = document.components[node.name]
    if (!component) continue
    const isEllipsoid = component.type === 'body'
      && stringParam(document, component.id, 'shape', 'ellipsoid') !== 'sections'
    const isRoundArm = component.type === 'arm'
      && stringParam(document, component.id, 'section', 'round') === 'round'
    let exact: CadShape | null = null

    if (component.type === 'wing') {
      exact = buildWing(cad, document, component)
    } else if (isEllipsoid) {
      exact = cad.ellipsoid(
        numberParam(document, component.id, 'length', 700) / 2000,
        numberParam(document, component.id, 'width', 120) / 2000,
        numberParam(document, component.id, 'height', 120) / 2000,
      )
    } else if (isRoundArm) {
      const root = vectorParam(document, component.id, 'root', [0, 0, 0])
      const tip = vectorParam(document, component.id, 'tip', [400, 0, 0])
      const vector: [number, number, number] = [tip[0] - root[0], tip[1] - root[1], tip[2] - root[2]]
      const height = Math.hypot(...vector)
      if (height > 1e-6) {
        const axis = vector.map((value) => value / height) as [number, number, number]
        const radius = numberParam(document, component.id, 'diameter', 25) / 2
        const taper = Math.min(1, Math.max(0.1, numberParam(document, component.id, 'taper', 0.8)))
        exact = Math.abs(taper - 1) < 1e-9
          ? cad.cylinder(radius, height, { axis })
          : cad.cone(radius, radius * taper, height, { axis })
      }
    }

    if (exact) {
      // 翼面已在截面点层完成镜像与世界变换，避免二次变换。
      shapes.push(component.type === 'wing' ? exact : placeExact(cad, exact, component, document))
      exactPartIds.push(component.id)
      continue
    }

    const positions: number[] = []
    const indices: number[] = []
    for (const mesh of node.meshes ?? []) {
      const base = positions.length / 3
      for (let i = 0; i < mesh.positions.length; i += 1) positions.push(mesh.positions[i])
      if (mesh.indices) for (let i = 0; i < mesh.indices.length; i += 1) indices.push(base + mesh.indices[i])
    }
    if (indices.length < 3) continue
    const stl = writeBinaryStl({ positions, indices })
    const buffer = stl.bytes.slice().buffer as ArrayBuffer
    const imported = cad.as3D(cad.unwrap(await cad.importSTL(new Blob([buffer]))))
    shapes.push(imported)
    meshPartIds.push(component.id)
  }

  if (shapes.length === 0) throw new Error('E_NOTHING_TO_EXPORT: 没有可导出的部件')
  if (meshPartIds.length > 0) {
    warnings.push(`网格转换实体 ${meshPartIds.length} 个：布尔/导入网格保留三角面边界，不是精确 CAD 曲面复原。`)
  }
  const exported: unknown = cad.unwrap(cad.exportSTEP(cad.compound(shapes)))
  let bytes: Uint8Array
  if (typeof exported === 'string') bytes = new TextEncoder().encode(exported)
  else if (exported instanceof Blob) bytes = new Uint8Array(await exported.arrayBuffer())
  else throw new Error('E_STEP_SERIALIZE_FAILED: CAD 内核未返回 STEP 文本')
  if (bytes.byteLength === 0) throw new Error('E_STEP_SERIALIZE_FAILED: STEP 内容为空')
  return { bytes, exactPartIds, meshPartIds, warnings }
}
