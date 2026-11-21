/**
 * OBJ 读写（05 §1.3：OBJ 导入是"用户部件最低门槛"；导出为可选）。
 *
 * OBJ 也没有单位与层级：本模块只负责结构与包围盒层面的**可解析性**，
 * 单位由导入校准（`AssetCalibration.units`）确认，绝不"猜"。
 */

import { utf8Decode, utf8Encode } from '../util/bytes'
import { aabbFromPoints, aabbSize, type Aabb, type Vec3 } from '../math/transform'
import type { TriMeshInput } from './stl'

export interface ObjParseIssue {
  code: string
  message: string
  ruleId?: string
}

export interface ObjParseResult {
  ok: boolean
  vertexCount: number
  faceCount: number
  /** `v` 行的包围盒（对象空间，单位未知——由校准声明） */
  bbox: Aabb | null
  objectNames: string[]
  issues: ObjParseIssue[]
}

export function parseObj(bytes: Uint8Array): ObjParseResult {
  const text = utf8Decode(bytes)
  if (text.trim().length === 0) {
    return {
      ok: false,
      vertexCount: 0,
      faceCount: 0,
      bbox: null,
      objectNames: [],
      issues: [{ code: 'CHK-FILE-00', message: 'OBJ 文件为空', ruleId: 'CHK-FILE-00' }]
    }
  }

  const points: Vec3[] = []
  const objectNames: string[] = []
  const issues: ObjParseIssue[] = []
  let faceCount = 0

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const spaceAt = line.search(/\s/)
    const keyword = spaceAt < 0 ? line : line.slice(0, spaceAt)
    const rest = spaceAt < 0 ? '' : line.slice(spaceAt + 1).trim()

    if (keyword === 'v') {
      const parts = rest.split(/\s+/)
      const point: Vec3 = [Number(parts[0]), Number(parts[1]), Number(parts[2])]
      if (point.some((value) => !Number.isFinite(value))) {
        issues.push({
          code: 'CHK-BBOX-00',
          message: `OBJ 顶点行非法：${line.slice(0, 64)}`,
          ruleId: 'CHK-BBOX-00'
        })
        continue
      }
      points.push(point)
    } else if (keyword === 'o' || keyword === 'g') {
      if (rest.length > 0) objectNames.push(rest)
    } else if (keyword === 'f') {
      faceCount += 1
      const parts = rest.split(/\s+/).filter((part) => part.length > 0)
      if (parts.length < 3) {
        issues.push({
          code: 'CHK-MESH-00',
          message: `OBJ 面少于 3 个顶点：${line.slice(0, 64)}`,
          ruleId: 'CHK-MESH-00'
        })
        continue
      }
      for (const part of parts) {
        const indexText = part.split('/')[0] ?? ''
        const index = Number(indexText)
        if (!Number.isInteger(index) || index === 0) {
          issues.push({
            code: 'CHK-MESH-00',
            message: `OBJ 面索引非法：${part}`,
            ruleId: 'CHK-MESH-00'
          })
          continue
        }
        const resolved = index > 0 ? index : points.length + index + 1
        if (resolved < 1 || resolved > points.length) {
          issues.push({
            code: 'CHK-MESH-00',
            message: `OBJ 面索引越界（${index}，当前顶点数 ${points.length}）`,
            ruleId: 'CHK-MESH-00'
          })
        }
      }
    }
  }

  if (points.length === 0) {
    issues.push({ code: 'CHK-MESH-00', message: 'OBJ 没有顶点行（v）', ruleId: 'CHK-MESH-00' })
  }
  if (faceCount === 0) {
    issues.push({ code: 'CHK-MESH-00', message: 'OBJ 没有面行（f）', ruleId: 'CHK-MESH-00' })
  }

  const fatal = issues.some((issue) => issue.code === 'CHK-MESH-00' || issue.code === 'CHK-FILE-00')
  return {
    ok: !fatal,
    vertexCount: points.length,
    faceCount,
    bbox: aabbFromPoints(points),
    objectNames,
    issues
  }
}

export interface ObjWriteResult {
  bytes: Uint8Array
  vertexCount: number
  faceCount: number
  bbox: Aabb | null
}

/** 写最小 OBJ（顶点 + 三角面；不含 mtl）。 */
export function writeObj(mesh: TriMeshInput, objectName = 'FastLDA'): ObjWriteResult {
  const positions = mesh.positions
  if (positions.length % 3 !== 0) throw new Error('E_IO_BAD_REQUEST: OBJ 顶点数组长度必须是 3 的整数倍')
  const vertexCount = positions.length / 3
  const indices = mesh.indices
  const triCount = indices ? indices.length / 3 : vertexCount / 3
  if (!Number.isInteger(triCount) || triCount <= 0) {
    throw new Error('E_IO_BAD_REQUEST: OBJ 至少需要一个三角形')
  }

  const lines: string[] = ['# FastLDA OBJ export (unit declared by manifest; axis=z-up)', `o ${objectName}`]
  const points: Vec3[] = []
  for (let i = 0; i < positions.length; i += 3) {
    const point: Vec3 = [positions[i] as number, positions[i + 1] as number, positions[i + 2] as number]
    points.push(point)
    lines.push(`v ${formatNumber(point[0])} ${formatNumber(point[1])} ${formatNumber(point[2])}`)
  }
  for (let tri = 0; tri < triCount; tri += 1) {
    const ia = indices ? (indices[tri * 3] as number) : tri * 3
    const ib = indices ? (indices[tri * 3 + 1] as number) : tri * 3 + 1
    const ic = indices ? (indices[tri * 3 + 2] as number) : tri * 3 + 2
    for (const index of [ia, ib, ic]) {
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
        throw new Error(`E_IO_BAD_REQUEST: OBJ 索引越界（${index}，顶点数 ${vertexCount}）`)
      }
    }
    lines.push(`f ${ia + 1} ${ib + 1} ${ic + 1}`)
  }
  lines.push('')

  return {
    bytes: utf8Encode(lines.join('\n')),
    vertexCount,
    faceCount: triCount,
    bbox: aabbFromPoints(points)
  }
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6)
}

export function objBboxSize(result: ObjParseResult): Vec3 | null {
  return result.bbox ? aabbSize(result.bbox) : null
}
