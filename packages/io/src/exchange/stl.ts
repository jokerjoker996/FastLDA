/**
 * STL 读写（05 §4.2 第 2 条：**分部件多文件 + 旁车清单**，不默认合并）。
 *
 * STL 的语义缺口是格式本身决定的（无单位、无层级、无颜色），只能靠
 * `fastlda.export-manifest/v1` 旁车补回（见 `exchange/manifest.ts`）。因此这里：
 * - 写出：二进制 STL，坐标保持**设计系 mm + Z-up**（STL 无单位；由清单声明 unit=mm）；
 * - 读入：既认二进制也认 ASCII，并**先做结构校验**（CHK-FILE-01 计数与文件大小不符 = 坏文件）。
 */

import { asciiBytes, concatBytes, readUint32LE, utf8Decode, writeUint32LE } from '../util/bytes'
import { aabbFromPoints, aabbSize, type Aabb, type Vec3 } from '../math/transform'

export interface TriMeshInput {
  /** 设计系 mm、Z-up */
  positions: ArrayLike<number>
  indices?: ArrayLike<number>
}

export interface StlWriteResult {
  bytes: Uint8Array
  triCount: number
  bboxMm: Aabb | null
  /** 供清单/断言使用的三角形数（与头部计数一致） */
  headerTriCount: number
}

/**
 * 写二进制 STL。
 * 头部 80 字节刻意写入**可读来源说明**（不含机器名/用户名/绝对路径，避免泄露环境信息）。
 */
export function writeBinaryStl(mesh: TriMeshInput, headerText = 'FastLDA STL export (unit=mm, axis=z-up)'): StlWriteResult {
  const positions = mesh.positions
  if (positions.length % 3 !== 0) {
    throw new Error('E_IO_BAD_REQUEST: STL 顶点数组长度必须是 3 的整数倍')
  }
  const vertexCount = positions.length / 3
  const indices = mesh.indices
  const triCount = indices ? indices.length / 3 : vertexCount / 3
  if (!Number.isInteger(triCount) || triCount <= 0) {
    throw new Error('E_IO_BAD_REQUEST: STL 需要至少一个三角形，且索引数必须是 3 的倍数')
  }

  const bytes = new Uint8Array(84 + triCount * 50)
  const head = asciiBytes(headerText.slice(0, 79).padEnd(80, ' '))
  bytes.set(head.subarray(0, 80), 0)
  writeUint32LE(bytes, 80, triCount)

  let cursor = 84
  const points: Vec3[] = []
  for (let tri = 0; tri < triCount; tri += 1) {
    const ia = indices ? (indices[tri * 3] as number) : tri * 3
    const ib = indices ? (indices[tri * 3 + 1] as number) : tri * 3 + 1
    const ic = indices ? (indices[tri * 3 + 2] as number) : tri * 3 + 2
    for (const index of [ia, ib, ic]) {
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
        throw new Error(`E_IO_BAD_REQUEST: STL 索引越界（${index}，顶点数 ${vertexCount}）`)
      }
    }
    const a: Vec3 = [positions[ia * 3] as number, positions[ia * 3 + 1] as number, positions[ia * 3 + 2] as number]
    const b: Vec3 = [positions[ib * 3] as number, positions[ib * 3 + 1] as number, positions[ib * 3 + 2] as number]
    const c: Vec3 = [positions[ic * 3] as number, positions[ic * 3 + 1] as number, positions[ic * 3 + 2] as number]
    points.push(a, b, c)

    const normal = triangleNormal(a, b, c)
    writeFloat32(bytes, cursor, normal[0])
    writeFloat32(bytes, cursor + 4, normal[1])
    writeFloat32(bytes, cursor + 8, normal[2])
    writeFloat32(bytes, cursor + 12, a[0])
    writeFloat32(bytes, cursor + 16, a[1])
    writeFloat32(bytes, cursor + 20, a[2])
    writeFloat32(bytes, cursor + 24, b[0])
    writeFloat32(bytes, cursor + 28, b[1])
    writeFloat32(bytes, cursor + 32, b[2])
    writeFloat32(bytes, cursor + 36, c[0])
    writeFloat32(bytes, cursor + 40, c[1])
    writeFloat32(bytes, cursor + 44, c[2])
    // 属性字节数（uint16）＝ 0
    bytes[cursor + 48] = 0
    bytes[cursor + 49] = 0
    cursor += 50
  }

  return { bytes, triCount, bboxMm: aabbFromPoints(points), headerTriCount: triCount }
}

/** 多段网格合并写一个 STL（仅"打印模式"使用；默认必须分部件，见 05 §4.2）。 */
export function writeMergedBinaryStl(meshes: readonly TriMeshInput[], headerText?: string): StlWriteResult {
  const positions: number[] = []
  const indices: number[] = []
  for (const mesh of meshes) {
    const base = positions.length / 3
    for (let i = 0; i < mesh.positions.length; i += 1) positions.push(mesh.positions[i] as number)
    const meshIndices = mesh.indices
    if (meshIndices) {
      for (let i = 0; i < meshIndices.length; i += 1) indices.push(base + (meshIndices[i] as number))
    } else {
      const vertexCount = mesh.positions.length / 3
      for (let i = 0; i < vertexCount; i += 1) indices.push(base + i)
    }
  }
  return writeBinaryStl({ positions, indices }, headerText)
}

export interface StlParseIssue {
  code: string
  message: string
  ruleId?: string
}

export interface StlParseResult {
  ok: boolean
  format: 'binary' | 'ascii' | 'unknown'
  triCount: number
  bboxMm: Aabb | null
  /** ASCII STL 的三角形顶点（二进制默认不返回，避免大文件复制内存） */
  issues: StlParseIssue[]
}

/** 二进制 STL 头部 + 计数自洽（CHK-FILE-01）。 */
export function checkBinaryStlSize(bytes: Uint8Array): StlParseIssue[] {
  const issues: StlParseIssue[] = []
  if (bytes.byteLength < 84) {
    issues.push({
      code: 'CHK-FILE-01',
      message: `二进制 STL 至少需要 84 字节，实际 ${bytes.byteLength}`,
      ruleId: 'CHK-FILE-01'
    })
    return issues
  }
  const triCount = readUint32LE(bytes, 80)
  const expected = 84 + triCount * 50
  if (expected !== bytes.byteLength) {
    issues.push({
      code: 'CHK-FILE-01',
      message: `STL 三角形计数与文件大小不符：80+4+50×${triCount} = ${expected}，实际 ${bytes.byteLength}（文件被截断或计数被改）`,
      ruleId: 'CHK-FILE-01'
    })
  }
  return issues
}

export function parseStl(bytes: Uint8Array): StlParseResult {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      format: 'unknown',
      triCount: 0,
      bboxMm: null,
      issues: [{ code: 'CHK-FILE-00', message: 'STL 文件为空', ruleId: 'CHK-FILE-00' }]
    }
  }

  // 二进制 / ASCII 的判定必须先看**结构**再看文本特征：
  // 现实里大量导出器的二进制 STL 80 字节头部正好以 "solid" 开头（沿用旧惯例），
  // 只看文本特征会把它们误判成 ASCII，然后报"没有可解析的三角形"——这是最容易被
  // 误当成"文件坏了"的假阴性。因此：**文件大小与二进制计数自洽时优先按二进制解析**。
  const binaryConsistent = bytes.byteLength >= 84 && 84 + readUint32LE(bytes, 80) * 50 === bytes.byteLength
  const looksAscii = looksLikeAsciiStl(bytes)
  if (looksAscii && !binaryConsistent) return parseAsciiStl(bytes)

  const issues = checkBinaryStlSize(bytes)
  if (issues.length > 0) {
    // 二进制计数不自洽：若文本上确实像 ASCII STL，再退回 ASCII 解析（别把合法 ASCII 判死）
    if (looksAscii) return parseAsciiStl(bytes)
    return { ok: false, format: 'binary', triCount: readUint32LE(bytes, 80), bboxMm: null, issues }
  }

  const triCount = readUint32LE(bytes, 80)
  if (triCount === 0) {
    return {
      ok: false,
      format: 'binary',
      triCount: 0,
      bboxMm: null,
      issues: [{ code: 'CHK-MESH-00', message: 'STL 三角形数为 0', ruleId: 'CHK-MESH-00' }]
    }
  }

  const points: Vec3[] = []
  for (let tri = 0; tri < triCount; tri += 1) {
    const base = 84 + tri * 50 + 12
    const view = new DataView(bytes.buffer, bytes.byteOffset + base, 36)
    for (let vertex = 0; vertex < 3; vertex += 1) {
      points.push([
        view.getFloat32(vertex * 12, true),
        view.getFloat32(vertex * 12 + 4, true),
        view.getFloat32(vertex * 12 + 8, true)
      ])
    }
  }

  const bboxMm = aabbFromPoints(points)
  const nonFinite = points.some((point) => point.some((value) => !Number.isFinite(value)))
  if (nonFinite) {
    return {
      ok: false,
      format: 'binary',
      triCount,
      bboxMm: null,
      issues: [{ code: 'CHK-BBOX-00', message: 'STL 顶点含 NaN/Inf', ruleId: 'CHK-BBOX-00' }]
    }
  }

  return { ok: true, format: 'binary', triCount, bboxMm, issues: [] }
}

function looksLikeAsciiStl(bytes: Uint8Array): boolean {
  const head = utf8Decode(bytes.subarray(0, Math.min(bytes.byteLength, 512))).trimStart().toLowerCase()
  if (!head.startsWith('solid')) return false
  const body = utf8Decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096))).toLowerCase()
  return body.includes('facet') || body.includes('endsolid')
}

function parseAsciiStl(bytes: Uint8Array): StlParseResult {
  const text = utf8Decode(bytes)
  const points: Vec3[] = []
  let triCount = 0
  let vertexBuffer: Vec3[] = []
  const vertexPattern = /vertex\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)/g
  let match: RegExpExecArray | null
  while ((match = vertexPattern.exec(text)) !== null) {
    const point: Vec3 = [Number(match[1]), Number(match[2]), Number(match[3])]
    if (point.some((value) => !Number.isFinite(value))) {
      return {
        ok: false,
        format: 'ascii',
        triCount,
        bboxMm: null,
        issues: [{ code: 'CHK-BBOX-00', message: 'ASCII STL 含非法顶点', ruleId: 'CHK-BBOX-00' }]
      }
    }
    vertexBuffer.push(point)
    points.push(point)
    if (vertexBuffer.length === 3) {
      triCount += 1
      vertexBuffer = []
    }
  }
  if (triCount === 0) {
    return {
      ok: false,
      format: 'ascii',
      triCount: 0,
      bboxMm: null,
      issues: [{ code: 'CHK-MESH-00', message: 'ASCII STL 没有可解析的三角形', ruleId: 'CHK-MESH-00' }]
    }
  }
  if (vertexBuffer.length !== 0) {
    return {
      ok: false,
      format: 'ascii',
      triCount,
      bboxMm: aabbFromPoints(points),
      issues: [
        {
          code: 'CHK-FILE-01',
          message: `ASCII STL 顶点数 ${points.length} 不是 3 的倍数（文件被截断）`,
          ruleId: 'CHK-FILE-01'
        }
      ]
    }
  }
  return { ok: true, format: 'ascii', triCount, bboxMm: aabbFromPoints(points), issues: [] }
}

/** STL 包围盒尺寸（清单里必须同时记录 bbox 与三角形数，回读比对用）。 */
export function stlBboxSizeMm(result: StlParseResult): Vec3 | null {
  return result.bboxMm ? aabbSize(result.bboxMm) : null
}

/** 便捷：把 ASCII 文本包成 bytes（测试与"外部工具给我们 ASCII STL"场景）。 */
export function asciiStlBytes(text: string): Uint8Array {
  return concatBytes([asciiBytes(text)])
}

function triangleNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0]
  const uy = b[1] - a[1]
  const uz = b[2] - a[2]
  const vx = c[0] - a[0]
  const vy = c[1] - a[1]
  const vz = c[2] - a[2]
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const length = Math.hypot(nx, ny, nz)
  if (length <= 1e-12) return [0, 0, 0]
  return [nx / length, ny / length, nz / length]
}

function writeFloat32(target: Uint8Array, offset: number, value: number): void {
  const view = new DataView(target.buffer, target.byteOffset + offset, 4)
  view.setFloat32(0, value, true)
}
