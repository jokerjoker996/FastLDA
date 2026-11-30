/** 附件语义适配：复用几何/交换解析器，产出诊断与可预览命令。 */

import {
  NACA4_LICENSE, computeAirfoilHash, generateNaca4, parseAirfoilFile, parseNaca4Code, toAirfoilAsset,
} from '@fastlda/geometry'
import { parseGlb, parseObj, parseStl, positionGltfToDesign } from '@fastlda/io'
import {
  parsePlanarFile, planformOutlinePayload, sectionsFromPlanformOutline,
  type CopilotAttachment, type DocumentLike, type UiCommand,
} from '@fastlda/ui'
import { loadCad } from './cad-loader'

export interface IncomingAttachmentLike {
  id: string
  name: string
  extension: string
  kind: string
  bytes: number
  sha256: string
  text?: string
  dataBase64?: string
  note: string
}

interface MeshData { positions: number[]; indices: number[]; normals?: number[] }

function bytesOf(input: IncomingAttachmentLike): Uint8Array {
  if (!input.dataBase64) return new TextEncoder().encode(input.text ?? '')
  const raw = atob(input.dataBase64)
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return bytes
}

function base(input: IncomingAttachmentLike, patch: Partial<CopilotAttachment>): CopilotAttachment {
  return {
    id: input.id, name: input.name, kind: input.kind, bytes: input.bytes, sha256: input.sha256,
    status: 'ready', title: input.name, summary: input.note, metrics: [], warnings: [], context: '', ...patch,
  }
}

function failure(input: IncomingAttachmentLike, error: unknown): CopilotAttachment {
  const message = error instanceof Error ? error.message : String(error)
  return base(input, { status: 'error', title: `${input.name} · 无法解析`, summary: message, warnings: [message], context: `附件 ${input.name} 解析失败：${message}` })
}

function meshCommand(name: string, mesh: MeshData, input: IncomingAttachmentLike, extra: Record<string, unknown> = {}): UiCommand {
  return {
    type: 'component.create',
    payload: {
      type: 'misc', parentId: null, name: name.slice(0, 100),
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: { sourceFormat: input.extension, sourceSha256: input.sha256, unitsAssumed: 'mm', ...extra },
      geometry: { templateId: 'fastlda.misc.mesh', generatorVersion: '1.0.0' },
      mesh: { positions: mesh.positions, indices: mesh.indices, ...(mesh.normals ? { normals: mesh.normals } : {}) },
      tags: ['copilot-import', 'mesh-only'],
    },
  }
}

function meshMetrics(mesh: MeshData): { label: string; value: string }[] {
  const bounds = boundsOf(mesh.positions)
  return [
    { label: '顶点', value: String(mesh.positions.length / 3) },
    { label: '三角形', value: String(mesh.indices.length / 3) },
    ...(bounds ? [{ label: '尺寸 / mm', value: bounds.map(value => Number(value.toFixed(3))).join(' × ') }] : []),
  ]
}

function boundsOf(positions: number[]): [number, number, number] | null {
  if (positions.length < 3) return null
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, positions[index + axis]!)
      max[axis] = Math.max(max[axis]!, positions[index + axis]!)
    }
  }
  return [max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!]
}

function parseStlMesh(bytes: Uint8Array): { mesh: MeshData; format: string; warnings: string[] } {
  const checked = parseStl(bytes)
  if (!checked.ok) throw new Error(checked.issues[0]?.message ?? 'STL 解析失败')
  const positions: number[] = []
  const indices: number[] = []
  if (checked.format === 'binary') {
    for (let tri = 0; tri < checked.triCount; tri += 1) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + 84 + tri * 50 + 12, 36)
      for (let vertex = 0; vertex < 3; vertex += 1) {
        indices.push(indices.length)
        positions.push(view.getFloat32(vertex * 12, true), view.getFloat32(vertex * 12 + 4, true), view.getFloat32(vertex * 12 + 8, true))
      }
    }
  } else {
    const text = new TextDecoder().decode(bytes)
    const pattern = /vertex\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)/g
    for (const match of text.matchAll(pattern)) {
      indices.push(indices.length)
      positions.push(Number(match[1]), Number(match[2]), Number(match[3]))
    }
  }
  return { mesh: { positions, indices }, format: checked.format, warnings: ['STL 不携带可靠单位、装配或特征树；当前按 mm 导入，仅恢复三角网格。'] }
}

function parseObjMesh(bytes: Uint8Array): { mesh: MeshData; names: string[]; warnings: string[] } {
  const checked = parseObj(bytes)
  if (!checked.ok) throw new Error(checked.issues[0]?.message ?? 'OBJ 解析失败')
  const text = new TextDecoder().decode(bytes)
  const positions: number[] = []
  const indices: number[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('v ')) {
      const values = line.slice(2).trim().split(/\s+/).slice(0, 3).map(Number)
      positions.push(...values)
    } else if (line.startsWith('f ')) {
      const face = line.slice(2).trim().split(/\s+/).map(part => {
        const value = Number(part.split('/')[0])
        return value > 0 ? value - 1 : positions.length / 3 + value
      })
      for (let index = 1; index + 1 < face.length; index += 1) indices.push(face[0]!, face[index]!, face[index + 1]!)
    }
  }
  return { mesh: { positions, indices }, names: checked.objectNames, warnings: ['OBJ 无权威单位与参数化语义；当前按 mm 导入，多边形已做扇形三角化。'] }
}

function componentReader(bytes: Uint8Array): { bytes: Uint8Array; view: DataView } {
  return { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) }
}

type Mat4 = number[]
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = Array<number>(16).fill(0)
  for (let column = 0; column < 4; column += 1) for (let row = 0; row < 4; row += 1) for (let k = 0; k < 4; k += 1) out[column * 4 + row]! += a[k * 4 + row]! * b[column * 4 + k]!
  return out
}
function nodeMatrix(node: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): Mat4 {
  if (node.matrix?.length === 16) return [...node.matrix]
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = node.scale ?? [1, 1, 1]
  const [tx, ty, tz] = node.translation ?? [0, 0, 0]
  return [
    (1 - 2 * y * y - 2 * z * z) * sx, (2 * x * y + 2 * z * w) * sx, (2 * x * z - 2 * y * w) * sx, 0,
    (2 * x * y - 2 * z * w) * sy, (1 - 2 * x * x - 2 * z * z) * sy, (2 * y * z + 2 * x * w) * sy, 0,
    (2 * x * z + 2 * y * w) * sz, (2 * y * z - 2 * x * w) * sz, (1 - 2 * x * x - 2 * y * y) * sz, 0,
    tx, ty, tz, 1,
  ]
}
function transformPoint(matrix: Mat4, point: [number, number, number]): [number, number, number] {
  return [
    matrix[0]! * point[0] + matrix[4]! * point[1] + matrix[8]! * point[2] + matrix[12]!,
    matrix[1]! * point[0] + matrix[5]! * point[1] + matrix[9]! * point[2] + matrix[13]!,
    matrix[2]! * point[0] + matrix[6]! * point[1] + matrix[10]! * point[2] + matrix[14]!,
  ]
}

function glbMeshes(bytes: Uint8Array): { meshes: { name: string; mesh: MeshData }[]; warnings: string[] } {
  const parsed = parseGlb(bytes)
  if (!parsed.ok) throw new Error(parsed.issues[0]?.message ?? 'GLB 解析失败')
  if (!parsed.bin) throw new Error('GLB 没有内嵌 BIN 数据；外部 .bin 引用请一起打包为 GLB')
  const json = parsed.json
  const bin = componentReader(parsed.bin)
  const readAccessor = (index: number): number[] => {
    const accessor = json.accessors?.[index]
    if (!accessor) throw new Error(`GLB accessor ${index} 不存在`)
    const view = accessor.bufferView === undefined ? null : json.bufferViews?.[accessor.bufferView]
    if (!view) throw new Error('GLB 暂不支持无 bufferView 的 accessor')
    const components = accessor.type === 'SCALAR' ? 1 : accessor.type === 'VEC2' ? 2 : accessor.type === 'VEC3' ? 3 : accessor.type === 'VEC4' || accessor.type === 'MAT4' ? 4 : 0
    if (!components) throw new Error(`不支持的 GLB accessor 类型 ${accessor.type}`)
    const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
    const output: number[] = []
    for (let item = 0; item < accessor.count; item += 1) for (let component = 0; component < components; component += 1) {
      const offset = start + (item * components + component) * (accessor.componentType === 5126 ? 4 : accessor.componentType === 5125 ? 4 : 2)
      if (accessor.componentType === 5126) output.push(bin.view.getFloat32(offset, true))
      else if (accessor.componentType === 5125) output.push(bin.view.getUint32(offset, true))
      else if (accessor.componentType === 5123) output.push(bin.view.getUint16(offset, true))
      else if (accessor.componentType === 5121) output.push(bin.bytes[offset]!)
      else throw new Error(`不支持的 GLB componentType ${accessor.componentType}`)
    }
    return output
  }
  const meshes: { name: string; mesh: MeshData }[] = []
  const visited = new Set<number>()
  const visit = (nodeIndex: number, parent: Mat4): void => {
    if (visited.has(nodeIndex)) return
    visited.add(nodeIndex)
    const node = json.nodes[nodeIndex]
    if (!node) return
    const world = multiply(parent, nodeMatrix(node))
    const source = node.mesh === undefined ? null : json.meshes?.[node.mesh]
    if (source) {
      const positions: number[] = []
      const indices: number[] = []
      for (const primitive of source.primitives) {
        if (primitive.mode !== undefined && primitive.mode !== 4) continue
        const positionAccessor = primitive.attributes['POSITION']
        if (positionAccessor === undefined) continue
        const vertices = readAccessor(positionAccessor)
        const baseIndex = positions.length / 3
        for (let index = 0; index + 2 < vertices.length; index += 3) {
          const gltfPoint = transformPoint(world, [vertices[index]!, vertices[index + 1]!, vertices[index + 2]!])
          positions.push(...positionGltfToDesign(gltfPoint))
        }
        const sourceIndices = primitive.indices === undefined ? vertices.slice(0, vertices.length / 3).map((_v, index) => index) : readAccessor(primitive.indices)
        for (const index of sourceIndices) indices.push(baseIndex + index)
      }
      if (positions.length && indices.length) meshes.push({ name: node.name || source.name || `GLB 节点 ${nodeIndex}`, mesh: { positions, indices } })
    }
    for (const child of node.children ?? []) visit(child, world)
  }
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes.map((_node, index) => index)
  for (const root of roots) visit(root, IDENTITY)
  if (!meshes.length) throw new Error('GLB 中未找到支持的三角网格；当前不支持实例扩展和交错的自定义 accessor')
  return { meshes, warnings: ['GLB 已按 glTF 米 / Y-up 转为设计 mm / Z-up，并应用节点变换；材质、动画和原始 CAD 特征不进入网格部件。'] }
}

async function analyzeAirfoil(input: IncomingAttachmentLike, document: DocumentLike): Promise<CopilotAttachment> {
  const parsed = parseAirfoilFile(input.text ?? new TextDecoder().decode(bytesOf(input)), { filename: input.name })
  if (!parsed.ok || !parsed.geometry || !parsed.origin) throw new Error(parsed.error?.message ?? '翼型解析失败')
  const geometry = parsed.geometry
  const id = `af_${computeAirfoilHash(geometry).replace(/[^A-Za-z0-9]/g, '').slice(-16)}`
  const source = parsed.origin.format === 'lednicer' || parsed.origin.format === 'vsp' ? parsed.origin.format : 'selig'
  const asset = toAirfoilAsset(geometry, {
    id, name: input.name.replace(/\.[^.]+$/, ''), source,
    license: { name: '用户提供；再分发许可待确认' }, sourceUri: input.name,
  })
  const wing = Object.values(document.components).find(component => component.type === 'wing')
  const existing = document.airfoils?.[id]
  const command: UiCommand = {
    type: existing ? 'airfoil.replace' : 'airfoil.register',
    payload: existing ? { airfoilId: id, airfoil: asset, ...(wing ? { componentId: wing.id } : {}) } : { airfoil: asset, ...(wing ? { componentId: wing.id } : {}) },
  }
  const warnings = parsed.issues.map(issue => issue.message)
  const metrics = geometry.metrics
  const context = [
    `附件 ${input.name} 已解析为 ${parsed.origin.format} 翼型。`,
    `上表面 ${metrics.upperPointCount} 点，下表面 ${metrics.lowerPointCount} 点；最大厚度 ${(metrics.thicknessRatio * 100).toFixed(2)}% @ ${(metrics.thicknessAt * 100).toFixed(1)}%；最大弯度 ${(metrics.camberRatio * 100).toFixed(2)}%。`,
    `归一化=${parsed.origin.normalized}；目标翼面=${wing?.name ?? '仅入库'}；翼型 id=${id}。`,
    ...warnings,
  ].join('\n')
  return base(input, {
    status: warnings.length ? 'warning' : 'ready', title: `${input.name} · 翼型已识别`,
    summary: `${parsed.origin.format.toUpperCase()} · ${metrics.upperPointCount + metrics.lowerPointCount} 点${wing ? ` · 默认用于 ${wing.name}` : ' · 仅加入翼型库'}`,
    metrics: [
      { label: '最大厚度', value: `${(metrics.thicknessRatio * 100).toFixed(2)}%` },
      { label: '最大弯度', value: `${(metrics.camberRatio * 100).toFixed(2)}%` },
      { label: '点序', value: parsed.origin.rawOrder ?? '已规范化' },
    ],
    warnings, commands: [command], actionLabel: existing ? '预览替换并使用' : wing ? '预览入库并使用' : '预览加入翼型库',
    previewPoints: [...geometry.upper, ...[...geometry.lower].reverse()], context,
  })
}

async function analyzePlanar(input: IncomingAttachmentLike, document: DocumentLike): Promise<CopilotAttachment> {
  const contours = parsePlanarFile(input.text ?? new TextDecoder().decode(bytesOf(input)), input.name)
  const area = (points: readonly [number, number][]): number => Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length]!
    return sum + point[0] * next[1] - next[0] * point[1]
  }, 0)) / 2
  const candidates = contours.filter(contour => contour.points.length >= 3 && (contour.closed || area(contour.points) > 1e-8))
  const contour = candidates.sort((a, b) => area(b.points) - area(a.points))[0]
  if (!contour) throw new Error('没有可用于翼面草案的闭合轮廓')
  const sections = sectionsFromPlanformOutline(contour.points, 8)
  let airfoilId = Object.keys(document.airfoils ?? {})[0]
  const commands: UiCommand[] = []
  if (!airfoilId) {
    const params = parseNaca4Code('0012')
    airfoilId = `af_${'0'.repeat(22)}0012`
    commands.push({ type: 'airfoil.register', payload: { airfoil: toAirfoilAsset(generateNaca4(params), {
      id: airfoilId, name: 'NACA 0012', source: 'naca4', license: NACA4_LICENSE, sourceUri: 'naca4:0012',
      generator: { kind: 'naca4', m: params.m, p: params.p, t: params.t },
    }) } })
  }
  commands.push({ type: 'component.create', payload: {
    type: 'wing', role: 'main_wing', parentId: null, name: `${input.name.replace(/\.[^.]+$/, '')} · 翼面草案`,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params: {
      wingMode: 'sections', airfoilId,
      sections: sections.map((section, index) => ({
        sid: `import_${index + 1}`, stationSpan: section.stationSpan, chord: section.chord,
        leOffset: [section.leX, section.stationSpan, 0], twistDeg: 0, airfoilId,
      })),
      planformOutline: planformOutlinePayload(contour.points), incidenceDeg: 0,
    },
    geometry: { templateId: 'std.wing.tapered', generatorVersion: '1' }, tags: ['copilot-import', 'planform'],
  } })
  const warnings = [`从 ${contours.length} 个轮廓中选择面积最大的闭合候选；原文件单位按 mm 解释。`, '这是由平面轮廓重建的截面草案，不代表原 CAD 的完整特征历史。']
  return base(input, {
    status: 'warning', title: `${input.name} · 平面轮廓已识别`,
    summary: `${contours.length} 个轮廓 · 生成 ${sections.length} 个展向截面`,
    metrics: [{ label: '轮廓点', value: String(contour.points.length) }, { label: '展向站位', value: String(sections.length) }, { label: '默认翼型', value: airfoilId }],
    warnings, commands, actionLabel: '预览翼面草案', previewPoints: contour.points,
    context: `附件 ${input.name} 解析为 ${contours.length} 个平面轮廓；最大轮廓 ${contour.points.length} 点；可生成 ${sections.length} 截面翼面草案。单位假设为 mm，使用翼型 ${airfoilId}。`,
  })
}

async function analyzeMesh(input: IncomingAttachmentLike): Promise<CopilotAttachment> {
  const bytes = bytesOf(input)
  if (input.extension === 'stl') {
    const parsed = parseStlMesh(bytes)
    return base(input, { title: `${input.name} · STL 网格`, summary: `${parsed.format.toUpperCase()} · 可逆向为网格部件`, metrics: meshMetrics(parsed.mesh), warnings: parsed.warnings, commands: [meshCommand(input.name.replace(/\.[^.]+$/, ''), parsed.mesh, input)], actionLabel: '预览网格导入', context: `${input.name}: STL ${parsed.format}，${parsed.mesh.indices.length / 3} 三角形；单位假设 mm。` })
  }
  if (input.extension === 'obj') {
    const parsed = parseObjMesh(bytes)
    return base(input, { title: `${input.name} · OBJ 网格`, summary: `${parsed.names.length} 个对象/组 · 可逆向为网格部件`, metrics: meshMetrics(parsed.mesh), warnings: parsed.warnings, commands: [meshCommand(input.name.replace(/\.[^.]+$/, ''), parsed.mesh, input)], actionLabel: '预览网格导入', context: `${input.name}: OBJ，${parsed.mesh.positions.length / 3} 顶点，${parsed.mesh.indices.length / 3} 三角形；单位假设 mm。` })
  }
  const parsed = glbMeshes(bytes)
  const commands = parsed.meshes.slice(0, 128).map(item => meshCommand(item.name, item.mesh, input, { sourceNode: item.name }))
  const total = parsed.meshes.reduce((sum, item) => sum + item.mesh.indices.length / 3, 0)
  return base(input, { status: 'warning', title: `${input.name} · GLB 场景`, summary: `${parsed.meshes.length} 个网格节点 · 单位与节点变换已处理`, metrics: [{ label: '节点网格', value: String(parsed.meshes.length) }, { label: '总三角形', value: String(total) }], warnings: parsed.warnings, commands, actionLabel: '预览场景网格导入', context: `${input.name}: GLB，${parsed.meshes.length} 网格节点，共 ${total} 三角形；已从米/Y-up 转为 mm/Z-up。` })
}

async function analyzeStep(input: IncomingAttachmentLike): Promise<CopilotAttachment> {
  const bytes = bytesOf(input)
  const cad = await loadCad()
  const shape = cad.unwrap(await cad.importSTEP(new Blob([bytes.slice().buffer as ArrayBuffer])))
  const meshed = cad.mesh(shape, {})
  const mesh = { positions: Array.from(meshed.vertices), indices: Array.from(meshed.triangles), normals: Array.from(meshed.normals) }
  if (!mesh.indices.length) throw new Error('STEP 已读取，但没有生成可用三角网格')
  return base(input, {
    status: 'warning', title: `${input.name} · STEP 已读取`, summary: 'OCCT 内核读取成功 · 可生成网格级逆向草案', metrics: meshMetrics(mesh),
    warnings: ['STEP 的几何拓扑已由 OCCT 读取；当前导入为三角网格，不恢复原始参数化特征、材料或装配约束。'],
    commands: [meshCommand(input.name.replace(/\.[^.]+$/, ''), mesh, input, { reverseEngineering: 'occt-tessellation' })], actionLabel: '预览 STEP 网格导入',
    context: `${input.name}: STEP 由 OCCT 成功读取并离散为 ${mesh.indices.length / 3} 三角形；只做网格级逆向。`,
  })
}

export async function analyzeAttachments(inputs: IncomingAttachmentLike[], document: DocumentLike): Promise<CopilotAttachment[]> {
  const output: CopilotAttachment[] = []
  for (const input of inputs) {
    try {
      if (input.kind === 'airfoil') output.push(await analyzeAirfoil(input, document))
      else if (input.kind === 'planar') output.push(await analyzePlanar(input, document))
      else if (input.kind === 'mesh') output.push(await analyzeMesh(input))
      else if (input.kind === 'cad') output.push(await analyzeStep(input))
      else {
        const text = input.text ?? ''
        output.push(base(input, {
          status: input.kind === 'unknown' ? 'warning' : 'ready', title: `${input.name} · 资料已载入`,
          summary: input.kind === 'project' ? '项目/JSON 资料已读取；不会在未确认时替换当前设计。' : input.note,
          metrics: [{ label: '大小', value: `${(input.bytes / 1024).toFixed(1)} KB` }],
          warnings: input.kind === 'project' ? ['项目文件只作为上下文；请使用正常“打开项目”流程执行完整校验。'] : [],
          context: `附件 ${input.name}（${input.kind}，SHA-256 ${input.sha256}）\n${text.slice(0, 20_000)}`,
        }))
      }
    } catch (error) { output.push(failure(input, error)) }
  }
  return output
}
