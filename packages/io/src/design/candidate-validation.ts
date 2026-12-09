/** 候选文档的核心、几何与需求干跑；不修改正式文档，不写文件。 */

import { loadDesignDocument, worldPositionOf, worldTransformOf } from '@fastlda/core'
import { applyMat3 } from '../math/transform'
import {
  airfoilGeometryFromAsset,
  generatePart,
  isClosedManifold,
  measureBodies,
  type GeneratedPart,
  type GeometryIssue,
} from '@fastlda/geometry'
import type { FastLDADocument } from './types'
import { validateDesignDocument } from './validate-document'
import { canonicalJson } from '../util/canonical-json'
import { sha256Digest } from '../util/sha256'

export type CandidateValidationMode = 'strict' | 'interactive'

export const CANDIDATE_ACCEPTANCE_CHECK_GUIDE = '支持的 check：component_count、component_exists、param_equals、param_range、position_equals、bbox_size、assembly_bbox_size、symmetry、rotor_clearance、airfoil_ref；单部件包络用 bbox_size，整机包络用 assembly_bbox_size，目标值统一用 equals，不要使用 bounds 或 param'
export type CandidateCheckStatus = 'pass' | 'failed' | 'skipped'

export interface CandidateIssue {
  code: string
  severity: 'error' | 'warning'
  path: string
  message: string
  refs?: Record<string, unknown>
  expected?: unknown
  actual?: unknown
  repairHint?: string
}

export interface CandidateCheckResult {
  check: string
  status: CandidateCheckStatus
  path: string
  message: string
  expected?: unknown
  actual?: unknown
  /** 整机尺寸失败时的部件级世界范围，供定位和有界修复使用。 */
  details?: { min: number[]; max: number[]; parts: Record<string, unknown>[] }
  ref?: string
  componentId?: string
}

export interface CandidateMeasurement {
  templateId: string
  triCount: number
  watertight: boolean
  bboxAabbMm: readonly number[]
  tipPathRadiusMm: number | null
}

export interface DesignCandidateValidationOptions {
  acceptance?: unknown[]
  idMap?: Record<string, string>
  validationMode?: CandidateValidationMode
  timeoutMs?: number
  signal?: { readonly aborted?: boolean }
  now?: () => number
}

export interface DesignCandidateValidationResult {
  ok: boolean
  documentId: string
  revision: number
  contentHash: string
  componentCount: number
  structureStatus: 'pass' | 'failed'
  geometryStatus: 'pass' | 'failed' | 'cancelled' | 'skipped'
  requirementsStatus: 'pass' | 'failed' | 'skipped'
  issues: CandidateIssue[]
  checks: CandidateCheckResult[]
  measurements: Record<string, CandidateMeasurement>
  timingsMs: { geometry: number; acceptance: number }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function same(a: unknown, b: unknown): boolean { return canonicalJson(a) === canonicalJson(b) }
function numericArray(value: unknown): value is number[] { return Array.isArray(value) && value.every(item => typeof item === 'number' && Number.isFinite(item)) }
function legacyTemplate(type: string, current: string | undefined): string | null {
  if (current && !current.startsWith('std.')) return current
  const known = new Set(['std.body.capsule', 'std.arm.tube', 'std.rotor.paddle', 'std.duct.ring'])
  if (current && !known.has(current)) return current
  if (type === 'body') return 'fastlda.body'
  if (type === 'arm') return 'fastlda.arm'
  if (type === 'rot' || type === 'prop') return 'fastlda.rot.prop'
  if (type === 'duct') return 'fastlda.duct'
  return current ?? null
}

function persistentMeshPart(component: FastLDADocument['components'][string]): GeneratedPart {
  const mesh = { positions: [...component.mesh!.positions], indices: [...component.mesh!.indices] }
  const measure = measureBodies([{ name: 'derived', mesh, closed: isClosedManifold(mesh) }], { anchors: {} })
  return {
    templateId: component.geometry?.templateId ?? 'persistent.mesh',
    generatorVersion: component.geometry?.generatorVersion ?? 'unversioned',
    params: component.params as GeneratedPart['params'],
    mesh: { ...mesh, groups: [{ name: 'derived', start: 0, count: mesh.indices.length }] },
    anchors: {}, bboxAabbMm: measure.bboxAabbMm,
    tipPathRadius: null, innerRadiusMm: null,
    metrics: {
      vertexCount: measure.vertexCount, triCount: measure.triCount, watertight: measure.watertight,
      nonManifoldEdgeCount: measure.nonManifoldEdgeCount, degenerateTriangleCount: measure.degenerateTriangleCount,
      volumeMm3: measure.volumeMm3, volumeQuality: measure.volumeQuality,
      hullVolumeMm3: measure.hullVolumeMm3, composite: measure.composite, bodyCount: measure.bodyCount,
    },
    derived: {
      boundaryEdgeCount: measure.boundaryEdgeCount, nonManifoldEdgeCount: measure.nonManifoldEdgeCount,
      inconsistentWindingCount: measure.inconsistentWindingCount,
      degenerateTriangleCount: measure.degenerateTriangleCount, bodyCount: measure.bodyCount,
    },
    notes: ['持久网格按实际拓扑测量'], issues: [], originPolicy: 'world', spinAxis: null,
  }
}

function issueFromGeometry(issue: GeometryIssue, componentId: string, ref: string | undefined, templateId: string, strict: boolean): CandidateIssue {
  const correction = issue.severity !== 'error' && /^(PARAM_|SECTION_|CUSTOM_LOOP_|AIRFOIL_)/.test(issue.code)
  return {
    code: issue.code,
    severity: strict && correction ? 'error' : issue.severity === 'error' ? 'error' : 'warning',
    path: `components.${componentId}.${issue.locator || 'geometry'}`,
    message: issue.detail,
    refs: { componentId, ...(ref ? { ref } : {}), templateId },
    repairHint: correction ? strict ? '严格模式不允许自动修正；请修改原始参数后重新生成' : '交互模式已修正，请核对原值和实际生成值' : '修正模板或参数后重新执行几何干跑',
  }
}

/** 对不可变候选执行核心与几何检查；每一步都可用 AbortSignal 取消。 */
export function validateDesignCandidate(
  input: FastLDADocument,
  options: DesignCandidateValidationOptions = {},
): DesignCandidateValidationResult {
  const document = JSON.parse(JSON.stringify(input)) as FastLDADocument
  const issues: CandidateIssue[] = []
  const checks: CandidateCheckResult[] = []
  const measurements: Record<string, CandidateMeasurement> = {}
  const generated = new Map<string, GeneratedPart>()
  const now = options.now ?? Date.now
  const started = now()
  const deadline = started + (options.timeoutMs ?? 30_000)
  const reverseIds = new Map(Object.entries(options.idMap ?? {}).map(([ref, id]) => [id, ref]))
  const structural = validateDesignDocument(document)
  if (!structural.ok) {
    for (const issue of structural.issues.filter(issue => issue.severity === 'error')) issues.push({
      code: issue.code, severity: 'error', path: issue.path, message: issue.message,
      repairHint: '修正交换文档结构后重新编译；不要在保存时绕过校验',
    })
    return {
      ok: false, documentId: document.documentId, revision: document.revision,
      contentHash: sha256Digest(canonicalJson(document)), componentCount: Object.keys(document.components).length,
      structureStatus: 'failed', geometryStatus: 'skipped', requirementsStatus: 'skipped', issues, checks, measurements,
      timingsMs: { geometry: 0, acceptance: 0 },
    }
  }
  const loaded = loadDesignDocument(document)
  if (!loaded.ok) {
    issues.push({
      code: loaded.error?.code ?? 'E_SCHEMA', severity: 'error', path: 'document',
      message: loaded.error?.message ?? '核心结构或不变量检查失败',
      refs: loaded.error?.refs as Record<string, unknown> | undefined,
      repairHint: '先修正核心结构与不变量，再执行几何或需求检查',
    })
    return {
      ok: false, documentId: document.documentId, revision: document.revision,
      contentHash: sha256Digest(canonicalJson(document)), componentCount: Object.keys(document.components).length,
      structureStatus: 'failed', geometryStatus: 'skipped', requirementsStatus: 'skipped', issues, checks, measurements,
      timingsMs: { geometry: 0, acceptance: 0 },
    }
  }
  for (const warning of loaded.warnings) issues.push({ code: warning.code, severity: 'warning', path: 'document', message: warning.message })

  let geometryStatus: DesignCandidateValidationResult['geometryStatus'] = 'pass'
  for (const component of Object.values(document.components)) {
    if (options.signal?.aborted) {
      geometryStatus = 'cancelled'
      issues.push({ code: 'E_CANCELLED', severity: 'error', path: `components.${component.id}`, message: '候选几何干跑已取消，正式设计未修改' })
      break
    }
    if (now() > deadline) {
      geometryStatus = 'cancelled'
      issues.push({ code: 'E_TIMEOUT', severity: 'error', path: `components.${component.id}`, message: '几何干跑超时，正式设计未修改' })
      break
    }
    if (component.mesh) {
      const part = persistentMeshPart(component)
      generated.set(component.id, part)
      measurements[component.id] = {
        templateId: part.templateId, triCount: part.metrics.triCount, watertight: part.metrics.watertight,
        bboxAabbMm: part.bboxAabbMm, tipPathRadiusMm: null,
      }
      if (part.templateId === 'fastlda.operation.fuse_fillet' && !part.metrics.watertight) {
        geometryStatus = 'failed'
        issues.push({
          code: 'E_FAIRING_NOT_WATERTIGHT', severity: 'error', path: `components.${component.id}.mesh`,
          message: `融合结果不是闭合流形（边界边 ${part.derived.boundaryEdgeCount}、非流形边 ${part.derived.nonManifoldEdgeCount}）`,
          refs: { componentId: component.id }, repairHint: '检查源部件、接合边和圆角半径，重新生成候选',
        })
      }
      continue
    }
    const templateId = legacyTemplate(component.type, component.geometry?.templateId)
    if (!templateId) {
      issues.push({ code: 'E_GEOMETRY_BUILD_FAILED', severity: 'error', path: `components.${component.id}.geometry`, message: '部件没有可用参数化模板；定制网格必须走独立受控资产流程', refs: { componentId: component.id, ref: reverseIds.get(component.id) }, repairHint: '选择当前模板注册表中的 templateId' })
      geometryStatus = 'failed'
      continue
    }
    try {
      const airfoils = Object.fromEntries(Object.values(document.airfoils ?? {}).map(asset => [asset.id, airfoilGeometryFromAsset(asset as never)]))
      const part = generatePart({ templateId, params: component.params, airfoils })
      generated.set(component.id, part)
      measurements[component.id] = {
        templateId, triCount: part.metrics.triCount, watertight: part.metrics.watertight,
        bboxAabbMm: part.bboxAabbMm, tipPathRadiusMm: part.tipPathRadius,
      }
      for (const item of part.issues as GeometryIssue[]) {
        const converted = issueFromGeometry(item, component.id, reverseIds.get(component.id), templateId, options.validationMode !== 'interactive')
        issues.push(converted)
        if (converted.severity === 'error') geometryStatus = 'failed'
      }
    } catch (error) {
      geometryStatus = 'failed'
      const message = error instanceof Error ? error.message : String(error)
      issues.push({
        code: error instanceof Error && 'code' in error ? String(error.code) : 'E_GEOMETRY_BUILD_FAILED',
        severity: 'error', path: `components.${component.id}.params`, message,
        refs: { componentId: component.id, ref: reverseIds.get(component.id), templateId },
        repairHint: '根据错误定位修正参数；不要生成替代网格掩盖失败',
      })
    }
  }
  const geometryEnded = now()

  function resolveRef(ref: unknown, path: string): string | null {
    if (typeof ref !== 'string' || !ref) return null
    const id = options.idMap?.[ref] ?? ref
    if (!document.components[id]) {
      checks.push({ check: 'reference', status: 'failed', path, message: `未知部件引用 ${ref}`, expected: '已声明 ref', actual: ref, ref })
      return null
    }
    return id
  }
  function numberParam(id: string, param: unknown): unknown {
    return typeof param === 'string' ? document.components[id]?.params[param] : undefined
  }
  function assemblyAabb(): { box: number[]; parts: Record<string, unknown>[] } | null {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    const parts: Record<string, unknown>[] = []
    for (const [componentId, part] of generated) {
      const world = worldTransformOf(document, componentId)
      if (!world) continue
      const partBox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
      for (let index = 0; index < 8; index += 1) {
        const local = [
          index & 1 ? part.bboxAabbMm[3] : part.bboxAabbMm[0],
          index & 2 ? part.bboxAabbMm[4] : part.bboxAabbMm[1],
          index & 4 ? part.bboxAabbMm[5] : part.bboxAabbMm[2],
        ].map(value => value * world.scale) as [number, number, number]
        const rotated = applyMat3(world.rotation, local)
        const point = [rotated[0] + world.position[0], rotated[1] + world.position[1], rotated[2] + world.position[2]]
        for (let axis = 0; axis < 3; axis += 1) {
          box[axis] = Math.min(box[axis]!, point[axis]!)
          box[axis + 3] = Math.max(box[axis + 3]!, point[axis]!)
          partBox[axis] = Math.min(partBox[axis]!, point[axis]!)
          partBox[axis + 3] = Math.max(partBox[axis + 3]!, point[axis]!)
        }
      }
      parts.push({
        ...(reverseIds.get(componentId) ? { ref: reverseIds.get(componentId) } : {}), componentId,
        type: document.components[componentId]?.type, min: partBox.slice(0, 3), max: partBox.slice(3, 6),
      })
    }
    return parts.length > 0 ? { box, parts } : null
  }

  const acceptance = options.acceptance ?? []
  acceptance.forEach((raw, index) => {
    const path = `acceptance[${index}]`
    const rule = record(raw)
    if (!rule || typeof rule.check !== 'string') {
      checks.push({ check: 'unknown', status: 'failed', path, message: '验收条件必须是包含 check 的对象', actual: raw })
      return
    }
    const check = rule.check
    const fail = (message: string, expected?: unknown, actual?: unknown, componentId?: string, details?: CandidateCheckResult['details']): void => {
      checks.push({ check, status: 'failed', path, message, expected, actual, ...(componentId ? { componentId } : {}), ...(details ? { details } : {}) })
    }
    if (check === 'component_count') {
      const actual = Object.values(document.components).filter(component => typeof rule.type !== 'string' || component.type === rule.type).length
      const expected = rule.equals ?? rule.value
      if (typeof expected !== 'number') fail('component_count 需要数值 equals（兼容 value）', 'number', expected)
      else if (actual !== expected) fail('部件数量不符合需求', expected, actual)
      else checks.push({ check, status: 'pass', path, message: '部件数量符合需求', expected, actual })
      return
    }
    if (check === 'component_exists') {
      const id = resolveRef(rule.ref, path)
      if (id) checks.push({ check, status: 'pass', path, message: '部件引用存在', ref: rule.ref as string, componentId: id })
      return
    }
    if (check === 'param_equals' || check === 'param_range') {
      const id = resolveRef(rule.ref, path)
      if (!id) return
      const actual = numberParam(id, rule.param)
      if (actual === undefined) { fail(`参数 ${String(rule.param)} 不存在`, rule.equals ?? { min: rule.min, max: rule.max }, actual, id); return }
      if (check === 'param_equals') {
        const expected = rule.equals ?? rule.value
        if (!same(actual, expected)) fail('参数实际值不符合需求', expected, actual, id)
        else checks.push({ check, status: 'pass', path, message: '参数值符合需求', expected, actual, ref: rule.ref as string, componentId: id })
        return
      }
      if (typeof actual !== 'number' || (typeof rule.min === 'number' && actual < rule.min) || (typeof rule.max === 'number' && actual > rule.max)) fail('参数超出需求范围', { min: rule.min, max: rule.max }, actual, id)
      else checks.push({ check, status: 'pass', path, message: '参数范围符合需求', expected: { min: rule.min, max: rule.max }, actual, ref: rule.ref as string, componentId: id })
      return
    }
    if (check === 'position_equals') {
      const id = resolveRef(rule.ref, path)
      if (!id) return
      const expected = rule.equals ?? rule.value
      const actual = worldPositionOf(document, id)
      const tolerance = typeof rule.tolerance === 'number' ? rule.tolerance : 1e-6
      if (!numericArray(expected) || expected.length !== 3 || !actual) { fail('position_equals 需要 [x,y,z] 与可计算世界位置', expected, actual, id); return }
      if (!expected.every((value, axis) => Math.abs(value - actual[axis]!) <= tolerance)) fail('世界位置不符合需求', expected, actual, id)
      else checks.push({ check, status: 'pass', path, message: '世界位置符合需求', expected, actual, ref: rule.ref as string, componentId: id })
      return
    }
    if (check === 'bbox_size') {
      const id = resolveRef(rule.ref, path)
      if (!id) return
      const part = generated.get(id)
      const expected = rule.equals ?? rule.value
      if (!part || !numericArray(expected) || expected.length !== 3) { fail('缺少部件几何测量或三维尺寸目标', expected, part?.bboxAabbMm, id); return }
      const box = part.bboxAabbMm
      const actual = [box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!]
      const tolerance = typeof rule.tolerance === 'number' ? rule.tolerance : 1e-6
      if (!expected.every((value, axis) => Math.abs(value - actual[axis]!) <= tolerance)) fail('几何包围盒尺寸不符合需求', expected, actual, id)
      else checks.push({ check, status: 'pass', path, message: '包围盒尺寸符合需求', expected, actual, ref: rule.ref as string, componentId: id })
      return
    }
    if (check === 'assembly_bbox_size') {
      const expected = rule.equals ?? rule.value
      const assembly = assemblyAabb()
      if (!assembly || !numericArray(expected) || expected.length !== 3) { fail('缺少整机世界包围盒或三维尺寸目标', expected, assembly?.box); return }
      const { box } = assembly
      const actual = [box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!]
      const tolerance = typeof rule.tolerance === 'number' ? rule.tolerance : 1e-6
      if (!expected.every((value, axis) => Math.abs(value - actual[axis]!) <= tolerance)) fail('整机包围盒尺寸不符合需求', expected, actual, undefined, {
        min: box.slice(0, 3), max: box.slice(3, 6), parts: assembly.parts,
      })
      else checks.push({ check, status: 'pass', path, message: '整机包围盒尺寸符合需求', expected, actual })
      return
    }
    if (check === 'symmetry') {
      const left = resolveRef(rule.ref, path)
      const right = resolveRef(rule.otherRef, path)
      if (!left || !right) return
      const a = worldPositionOf(document, left); const b = worldPositionOf(document, right)
      const plane = rule.plane
      if (!a || !b || (plane !== 'xy' && plane !== 'xz' && plane !== 'yz')) { fail('symmetry 需要两个 ref 和 plane=xy/xz/yz', plane, { a, b }); return }
      const axis = plane === 'xy' ? 2 : plane === 'xz' ? 1 : 0
      const actual = a.map((value, index) => index === axis ? value + b[index]! : value - b[index]!)
      if (!actual.every(value => Math.abs(value) <= 1e-6)) fail('部件不关于指定平面对称', `plane=${plane}`, actual)
      else checks.push({ check, status: 'pass', path, message: '对称关系符合需求', expected: `plane=${plane}`, actual: { a, b } })
      return
    }
    if (check === 'rotor_clearance') {
      const rotors = Object.values(document.components).filter(component => component.type === 'rot' || component.type === 'prop')
      if (rotors.length < 2) { checks.push({ check, status: 'skipped', path, message: '少于两个旋翼，无桨盘间距可计算', actual: rotors.length }); return }
      const minGap = typeof rule.minGap === 'number' ? rule.minGap : typeof rule.min === 'number' ? rule.min : 0
      let smallest = Number.POSITIVE_INFINITY
      let failedPair: string | null = null
      for (let a = 0; a < rotors.length; a += 1) for (let b = a + 1; b < rotors.length; b += 1) {
        const first = rotors[a]!; const second = rotors[b]!
        const pa = worldPositionOf(document, first.id); const pb = worldPositionOf(document, second.id)
        const ra = generated.get(first.id)?.tipPathRadius; const rb = generated.get(second.id)?.tipPathRadius
        if (!pa || !pb || ra == null || rb == null) continue
        const distance = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2])
        const gap = distance - ra - rb
        smallest = Math.min(smallest, gap)
        if (gap < minGap) failedPair = `${first.id} / ${second.id}`
      }
      if (!Number.isFinite(smallest)) { checks.push({ check, status: 'skipped', path, message: '缺少旋翼世界位置或实际桨盘半径，未判定通过', actual: null }); return }
      if (failedPair) fail('旋翼桨盘间隙不满足需求', { minGap }, { gap: smallest, pair: failedPair })
      else checks.push({ check, status: 'pass', path, message: '桨盘间隙满足需求', expected: { minGap }, actual: { gap: smallest } })
      return
    }
    if (check === 'airfoil_ref') {
      const id = resolveRef(rule.ref, path)
      if (!id) return
      const actual = document.components[id]?.params.airfoilId
      const exists = typeof actual === 'string' && actual.length > 0 && document.airfoils[actual] !== undefined
      if (!exists || (typeof rule.equals === 'string' && actual !== rule.equals)) fail('翼型引用不存在或与需求不一致', rule.equals ?? '当前文档已注册翼型', actual, id)
      else checks.push({ check, status: 'pass', path, message: '翼型引用有效', expected: rule.equals ?? actual, actual, ref: rule.ref as string, componentId: id })
      return
    }
    fail(`不支持的验收检查 ${check}；没有证据时不默认通过。${CANDIDATE_ACCEPTANCE_CHECK_GUIDE}`, '受支持的检查名称', check)
  })
  const acceptanceEnded = now()
  const requirementsStatus = acceptance.length === 0 ? 'skipped' : checks.some(check => check.status === 'failed') ? 'failed' : checks.some(check => check.status === 'skipped') ? 'skipped' : 'pass'
  const ok = !issues.some(issue => issue.severity === 'error') && requirementsStatus !== 'failed' && geometryStatus !== 'failed' && geometryStatus !== 'cancelled'
  return {
    ok, documentId: document.documentId, revision: document.revision,
    contentHash: sha256Digest(canonicalJson(document)), componentCount: Object.keys(document.components).length,
    structureStatus: 'pass', geometryStatus, requirementsStatus, issues, checks, measurements,
    timingsMs: { geometry: Math.max(0, geometryEnded - started), acceptance: Math.max(0, acceptanceEnded - geometryEnded) },
  }
}
