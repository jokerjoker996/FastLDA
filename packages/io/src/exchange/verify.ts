/**
 * 格式级回读校验（05 §5.7 A 第 5 条）：**写盘前**先证明"写出来的东西读得回来、数值对得上"。
 *
 * 这是主进程导出协议的第二步（渲染进程序列化 → **主进程回读校验** → 临时文件 → rename）。
 * 判定点优先级（06 §6.2）：文件系统 + 格式级 + 语义级是权威判据；IPC schema/状态栏只是辅助。
 */

import { aabbDiagonal, type Aabb } from '../math/transform'
import { sha256Digest } from '../util/sha256'
import type { ExchangeFormat } from './sniff'
import { parseGlb } from './glb'
import { parseStl } from './stl'
import { parseObj } from './obj'
import { parseDesign } from '../design/codec'

export interface VerifyIssue {
  code: string
  message: string
  ruleId?: string
}

/** 期望值：由主进程**纯数学**推出（不经过渲染管线），避免"用同一份错算法自证正确"。 */
export interface VerifyExpected {
  /** 设计系包围盒（mm） */
  bboxMm?: Aabb
  /** glTF 系包围盒（米） */
  bboxM?: Aabb
  /** 部件数 = 携带几何的节点数 */
  partCount?: number
  /** 节点名集合必须等于部件编号集合 */
  nodeNames?: readonly string[]
  triCount?: number
}

export interface VerifyOutcome {
  ok: boolean
  /** `design` = 设计文档 JSON（保存前复核用） */
  format: ExchangeFormat | 'design'
  issues: VerifyIssue[]
  sha256: string
  bytes: number
  measured: {
    triCount?: number
    partCount?: number
    nodeNames?: string[]
    bboxMm?: Aabb | null
    bboxM?: Aabb | null
    vertexCount?: number
    faceCount?: number
    documentRevision?: number
  }
}

/** 容差（05 §6.4）：`max(0.01 mm, 1e-6 × 包围盒对角线)`；米制用同一相对量（0.01 mm → 1e-5 m）。 */
export function bboxToleranceFor(box: Aabb | null | undefined, unitScale = 1): number {
  if (!box) return 0.01 * unitScale
  return Math.max(0.01 * unitScale, 1e-6 * aabbDiagonal(box))
}

/** 设计系（mm）容差。 */
export function bboxToleranceMm(box: Aabb | null | undefined): number {
  return bboxToleranceFor(box, 1)
}

function maxAbsDiff(a: Aabb, b: Aabb): number {
  let max = 0
  for (let i = 0; i < 6; i += 1) max = Math.max(max, Math.abs((a[i] as number) - (b[i] as number)))
  return max
}

/**
 * 校验导出字节。
 *
 * @param format 期望格式（由导出作业声明；与实际字节不符即 `E_IO_FORMAT_MISMATCH`）
 * @param bytes 待写盘字节
 * @param expected 期望值（省略则只做格式级校验）
 */
export function verifyExportBytes(
  format: ExchangeFormat | 'design',
  bytes: Uint8Array,
  expected: VerifyExpected = {}
): VerifyOutcome {
  const issues: VerifyIssue[] = []
  const sha256 = sha256Digest(bytes)
  const base: VerifyOutcome = {
    ok: false,
    format,
    issues,
    sha256,
    bytes: bytes.byteLength,
    measured: {}
  }

  if (bytes.byteLength === 0) {
    issues.push({ code: 'CHK-FILE-00', message: '导出内容为 0 字节', ruleId: 'CHK-FILE-00' })
    return base
  }

  if (format === 'glb') {
    const parsed = parseGlb(bytes)
    if (!parsed.ok) {
      issues.push(...parsed.issues.map((issue) => ({ ...issue })))
      return base
    }
    const summary = parsed.summary
    const measured = {
      triCount: summary.triCount,
      // 多段网格会挂成 `<部件编号>#<n>` 子节点，部件数只数"真正的部件节点"
      partCount: summary.nodeNames.filter((name) => name.length > 0 && !name.includes('#')).length,
      nodeNames: summary.nodeNames.filter((name) => name.length > 0 && !name.includes('#')),
      bboxM: summary.bboxM,
      bboxMm: summary.bboxMm
    }
    issues.push(...parsed.issues.map((issue) => ({ ...issue })))

    if (expected.bboxM && summary.bboxM) {
      // 米制容差：0.01 mm = 1e-5 m，相对项同为 1e-6 × 对角线
      const tolerance = bboxToleranceFor(expected.bboxM, 0.001)
      const diff = maxAbsDiff(expected.bboxM, summary.bboxM)
      if (diff > tolerance) {
        issues.push({
          code: 'E_IO_READBACK_FAILED',
          message: `GLB 回读包围盒与期望值不符（最大偏差 ${diff.toExponential(3)} m，容差 ${tolerance.toExponential(3)} m）`
        })
      }
    }
    if (expected.bboxMm && summary.bboxMm) {
      const tolerance = bboxToleranceMm(expected.bboxMm)
      const diff = maxAbsDiff(expected.bboxMm, summary.bboxMm)
      if (diff > tolerance) {
        issues.push({
          code: 'E_IO_READBACK_FAILED',
          message: `GLB 回读包围盒（换算回 mm）与期望值不符（最大偏差 ${diff.toFixed(3)} mm，容差 ${tolerance.toFixed(3)} mm）`
        })
      }
    }
    if (expected.partCount !== undefined && expected.partCount !== measured.partCount) {
      issues.push({
        code: 'E_IO_READBACK_FAILED',
        message: `GLB 节点数与部件数不一致：期望 ${expected.partCount}，实际 ${measured.partCount}`
      })
    }
    if (expected.nodeNames && expected.nodeNames.length > 0) {
      const expectedSet = new Set(expected.nodeNames)
      const actualSet = new Set(measured.nodeNames)
      const missing = [...expectedSet].filter((name) => !actualSet.has(name))
      const extra = [...actualSet].filter((name) => !expectedSet.has(name))
      if (missing.length > 0 || extra.length > 0) {
        issues.push({
          code: 'E_IO_READBACK_FAILED',
          message: `GLB 节点名集合与部件编号集合不一致（缺 ${missing.slice(0, 5).join(', ') || '无'}；多 ${
            extra.slice(0, 5).join(', ') || '无'
          }）`
        })
      }
    }
    if (expected.triCount !== undefined && summary.triCount !== expected.triCount) {
      issues.push({
        code: 'E_IO_READBACK_FAILED',
        message: `GLB 三角面数不符：期望 ${expected.triCount}，实际 ${summary.triCount}`
      })
    }
    return { ...base, ok: issues.length === 0, measured }
  }

  if (format === 'stl') {
    const parsed = parseStl(bytes)
    if (!parsed.ok) {
      issues.push(...parsed.issues.map((issue) => ({ ...issue })))
      return base
    }
    const measured = { triCount: parsed.triCount, bboxMm: parsed.bboxMm }
    if (expected.triCount !== undefined && parsed.triCount !== expected.triCount) {
      issues.push({
        code: 'E_IO_READBACK_FAILED',
        message: `STL 三角面数不符：期望 ${expected.triCount}，实际 ${parsed.triCount}`
      })
    }
    if (expected.bboxMm && parsed.bboxMm) {
      const tolerance = bboxToleranceMm(expected.bboxMm)
      const diff = maxAbsDiff(expected.bboxMm, parsed.bboxMm)
      if (diff > tolerance) {
        issues.push({
          code: 'E_IO_READBACK_FAILED',
          message: `STL 回读包围盒与期望值不符（最大偏差 ${diff.toFixed(3)} mm，容差 ${tolerance.toFixed(3)} mm）`
        })
      }
    }
    return { ...base, ok: issues.length === 0, measured }
  }

  if (format === 'obj') {
    const parsed = parseObj(bytes)
    if (!parsed.ok) {
      issues.push(...parsed.issues.map((issue) => ({ ...issue })))
      return base
    }
    const measured = {
      vertexCount: parsed.vertexCount,
      faceCount: parsed.faceCount,
      bboxMm: parsed.bbox
    }
    if (expected.triCount !== undefined && parsed.faceCount !== expected.triCount) {
      issues.push({
        code: 'E_IO_READBACK_FAILED',
        message: `OBJ 面数不符：期望 ${expected.triCount}，实际 ${parsed.faceCount}`
      })
    }
    if (expected.bboxMm && parsed.bbox) {
      const tolerance = bboxToleranceMm(expected.bboxMm)
      const diff = maxAbsDiff(expected.bboxMm, parsed.bbox)
      if (diff > tolerance) {
        issues.push({
          code: 'E_IO_READBACK_FAILED',
          message: `OBJ 回读包围盒与期望值不符（最大偏差 ${diff.toFixed(3)} mm）`
        })
      }
    }
    return { ...base, ok: issues.length === 0, measured }
  }

  if (format === 'design') {
    const parsed = parseDesign(bytes)
    if (!parsed.ok) {
      issues.push({ code: parsed.error.code, message: parsed.error.message })
      return base
    }
    return {
      ...base,
      ok: issues.length === 0,
      measured: { documentRevision: (parsed.value.document as { revision?: number }).revision }
    }
  }

  // step / zip / unknown：本领域不在此处做深度回读（STEP 导入预览另行处理）
  if (format === 'step') {
    issues.push({
      code: 'E_CHANNEL_NOT_IMPLEMENTED',
      message: 'STEP 不在首版导出范围（见 05 §1.3）；如需导入预览请使用 occt-import-js 可选组件'
    })
    return base
  }

  issues.push({ code: 'E_IO_FORMAT_MISMATCH', message: `不支持的导出格式：${format}` })
  return base
}
