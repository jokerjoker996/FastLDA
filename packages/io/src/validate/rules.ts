/**
 * 首版检查规则实现（05 §5.6 / §6.2 的子集）。
 *
 * 纪律（每条规则都必须遵守）：
 * - **可判定**：要么给具体数值，要么显式 `skipped`（`measured: null` + 说明）；
 * - **不改文档、不写盘、不联网**：纯函数（05 §5.8.1）；
 * - **不猜**：缺 02 的测量值就降级，`evidenceLevel` 必须如实标注；
 * - 阈值全部是**出厂经验默认值**，报告里会带 provenance 声明（R-09）。
 *
 * 阈值来源（05 §5.6.3）：
 * - 桨盘水平间隔 `thr = 5% × min(D)`；共轴垂直间隔 `10% / 5% × min(D)`；
 * - 桨盘与结构 `thr = max(10 mm, 1% × min(D))`；涵道桨尖间隙比 `1.0% / 0.3%`；
 * - 安装点偏差 `0.1 mm`；安装点出包围盒容差 `max(0.5 mm, 1% × bbox 对角线)`。
 */

import {
  aabbDiagonal,
  aabbGap,
  aabbSize,
  angleBetweenDeg,
  applyAffine,
  distancePointToAabb,
  isPointInsideAabb,
  mergeAabb,
  normalizeVec3,
  sub,
  transformAabb,
  vec3Length,
  type Aabb,
  type Vec3
} from '../math/transform'
import { detectUnitRatio } from '../exchange/unitAxes'
import type { ValidationContext } from '../design/types'
import {
  isBound,
  isRotating,
  discNormal,
  discRadius,
  ductInnerRadius,
  ductInnerRadiusFromMetrics,
  type ComponentView,
  type SpinAxisSource,
  type ValidationModel
} from './context'
import { checkResult, type ValidateResultItem } from './report'

export interface RuleRunOptions {
  level: 'quick' | 'commit' | 'deep'
  context: ValidationContext
}

export interface RuleOutput {
  results: ValidateResultItem[]
}

const MOUNT_TOLERANCE_MM = 0.1

/**
 * 旋翼↔涵道"配对"的空间判据系数：旋翼中心到涵道中心的距离 ≤
 * `max(涵道内半径, 涵道包围盒半径, 桨半径) × 本系数` 才算"这个旋翼在这个涵道里"。
 *
 * **这是语义边界，不是调参旋钮**（工程交付 2026 的可维护性提醒）：
 * - 取 1.5 是为了容忍"旋翼轴与涵道几何中心存在安装偏置"（真实涵道机的桨轴常偏离涵道形心几个百分点），
 *   同时远小于"相邻涵道中心距"（典型 ≥ 1.2×桨径），因此不会把邻位的旋翼误判进来；
 * - 若将来真需要改，必须同时补一条用例说明"多远算不在同一涵道"，否则 CHK-DUCT-01 会静默改变覆盖范围。
 */
const DUCT_PAIR_RANGE_FACTOR = 1.5

// ───────────── 单位（CHK-UNIT-*） ─────────────

export function runUnitRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []

  if (model.unitIssues.length > 0) {
    results.push(
      checkResult({
        ruleId: 'CHK-UNIT-00',
        severity: 'error',
        targetIds: [],
        paramKey: 'units.length',
        message: `文档长度单位不是内部单位 mm（${model.unitIssues.join('，')}）：请按换算系数导入，不要直接改单位字段`,
        measured: { declared: model.unitIssues.join(',') },
        suggestion: '在导入校准里选择源单位，由系统换算成 mm',
        evidenceLevel: 'geometric-verified'
      })
    )
  }

  // 资产单位未声明（CHK-UNIT-01）：`PartAsset.units` 必须是 mm
  for (const view of model.components) {
    if (!view.asset) continue
    const units = (view.asset as { units?: unknown }).units
    if (units !== 'mm') {
      results.push(
        checkResult({
          ruleId: 'CHK-UNIT-01',
          severity: 'error',
          targetIds: [view.id],
          paramKey: 'asset.units',
          message: `资产 ${view.assetId ?? '(未知)'} 的单位未归一为 mm（当前 ${String(units)}）：禁止直接参与装配`,
          measured: { declaredUnits: String(units) },
          suggestion: '先做单位校准（选源单位 + 确认基准尺寸），再绑定到部件',
          evidenceLevel: 'geometric-verified'
        })
      )
    }
  }

  // 疑似单位不符（CHK-UNIT-02）：实测尺寸 / 期望尺寸 落在常见单位阶跃上
  for (const view of model.components) {
    if (!isRotating(view)) continue
    const radius = discRadius(view)
    if (!radius) continue
    // 实测桨径：无论半径来源是 02 的桨尖半径还是 params.diameter，都要换算成"直径"再比
    const declared = radius.radiusMm * 2
    const expected = paramDiameter(view)
    if (expected === undefined) continue
    const suggestion = detectUnitRatio(declared, expected)
    if (suggestion) {
      results.push(
        checkResult({
          ruleId: 'CHK-UNIT-02',
          severity: 'warning',
          targetIds: [view.id],
          paramKey: 'params.diameter',
          message:
            `疑似单位不符：实测桨径 ${round(declared)} mm 与参数直径 ${round(expected)} mm 相差 ${round(suggestion.matchedRatio)} 倍` +
            '（系统**不会**自动换算，需要你确认源单位）',
          measured: {
            measuredDiameterMm: round(declared),
            expectedDiameterMm: round(expected),
            ratio: round(suggestion.ratio),
            suggestedFactor: round(suggestion.factor)
          },
          unit: 'mm',
          suggestion: `若源文件单位与参数不同，请用系数 ${round(suggestion.factor)} 重新校准并确认`,
          evidenceLevel: radius.source === 'tipPathRadius' ? 'geometric-verified' : 'geometric-approximate'
        })
      )
    }
  }

  // 尺度离群（CHK-UNIT-03）：相对判据，随设计尺度自适应
  const boxes: { id: string; box: Aabb }[] = []
  for (const view of model.components) {
    if (!view.bboxMm) continue
    boxes.push({ id: view.id, box: transformAabb(view.world, view.bboxMm) })
  }
  if (boxes.length >= 2) {
    const total = boxes.reduce((acc, item) => mergeAabb(acc, item.box), boxes[0]?.box as Aabb)
    const totalDiagonal = aabbDiagonal(total)
    if (totalDiagonal > 0) {
      for (const item of boxes) {
        const diagonal = aabbDiagonal(item.box)
        if (diagonal > totalDiagonal * 2 || diagonal < totalDiagonal * 1e-3) {
          results.push(
            checkResult({
              ruleId: 'CHK-UNIT-03',
              severity: 'warning',
              targetIds: [item.id],
              paramKey: null,
              message: `部件包围盒对角线 ${round(diagonal)} mm 相对整机 ${round(totalDiagonal)} mm 明显离群，疑似单位不一致`,
              measured: { partDiagonalMm: round(diagonal), designDiagonalMm: round(totalDiagonal) },
              unit: 'mm',
              suggestion: '核对该部件的源文件单位与缩放系数',
              evidenceLevel: 'geometric-approximate'
            })
          )
        }
      }
    }
  }

  return { results }
}

// ───────────── 轴向（CHK-AXIS-*） ─────────────

export function runAxisRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []

  for (const view of model.components) {
    if (!isRotating(view)) continue
    const bound = isBound(view)
    const hasDeclaration = view.spinAxis !== undefined && view.spinAxisSource !== 'missing'

    if (!hasDeclaration) {
      results.push(
        checkResult({
          ruleId: 'CHK-AXIS-03',
          severity: bound ? 'error' : 'warning',
          targetIds: [view.id],
          paramKey: 'params.spinAxis',
          message: bound
            ? '旋转类部件已绑定安装但没有转轴声明（shaft/spinAxis）：装配不成立，且**禁止**由网格法向推断'
            : '旋转类部件未绑定且没有转轴声明：允许保存，导出清单会标注“转轴未校准”',
          measured: { bound, declared: false },
          suggestion: '在导入校准里显式指定转轴方向（部件局部系单位向量）',
          evidenceLevel: 'geometric-verified'
        })
      )
      continue
    }

    const axis = view.spinAxis as Vec3
    const length = vec3Length(axis)
    if (!Number.isFinite(length) || Math.abs(length - 1) > 1e-6) {
      results.push(
        checkResult({
          ruleId: 'CHK-AXIS-00',
          severity: 'error',
          targetIds: [view.id],
          paramKey: 'params.spinAxis',
          message: `转轴方向不是单位向量（长度 ${round(length)}）：会让桨盘与间距判定失真`,
          measured: { length: round(length, 9) },
          suggestion: '归一化转轴，或重新做转轴校准',
          evidenceLevel: 'geometric-verified'
        })
      )
    }

    // 数据自洽（CHK-AXIS-01）：只比较**声明值之间**的关系，绝不从网格反推
    const declarations: { source: string; direction: Vec3 }[] = []
    if (view.spinAxis) declarations.push({ source: view.spinAxisSource, direction: view.spinAxis })
    const anchorShaft = view.anchors['shaft']?.direction
    if (anchorShaft) declarations.push({ source: 'anchors.shaft', direction: anchorShaft })
    const assetAxis = view.asset?.spinAxis
    if (assetAxis) declarations.push({ source: 'asset.spinAxis', direction: assetAxis })
    for (let i = 0; i < declarations.length; i += 1) {
      for (let j = i + 1; j < declarations.length; j += 1) {
        const a = declarations[i] as { source: string; direction: Vec3 }
        const b = declarations[j] as { source: string; direction: Vec3 }
        const angle = angleBetweenDeg(a.direction, b.direction)
        if (angle !== null && angle > 1) {
          results.push(
            checkResult({
              ruleId: 'CHK-AXIS-01',
              severity: 'warning',
              targetIds: [view.id],
              paramKey: 'params.spinAxis',
              message: `转轴声明之间不自洽：${a.source} 与 ${b.source} 相差 ${round(angle, 3)}°（>1°）`,
              measured: { angleDeg: round(angle, 3) },
              unit: 'deg',
              suggestion: '统一转轴来源；不要同时保留两个不同方向的声明',
              evidenceLevel: 'geometric-verified'
            })
          )
        }
      }
    }
  }

  // 共轴上下旋翼旋转方向应当相反（CHK-AXIS-02；几何/规则约定，不是气动结论）
  const relations = (model.document as { relations?: Record<string, unknown> }).relations
  if (relations && typeof relations === 'object') {
    for (const [relationId, raw] of Object.entries(relations)) {
      if (!raw || typeof raw !== 'object') continue
      const relation = raw as { kind?: unknown; memberIds?: unknown }
      if (relation.kind !== 'coaxial' || !Array.isArray(relation.memberIds)) continue
      const members = relation.memberIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => model.byId.get(id))
        .filter((view): view is ComponentView => view !== undefined)
      if (members.length < 2) continue
      const rotations = members.map((member) => member.params['rotation'])
      const distinct = new Set(rotations.filter((value) => value !== undefined))
      if (distinct.size <= 1) {
        results.push(
          checkResult({
            ruleId: 'CHK-AXIS-02',
            severity: 'warning',
            targetIds: members.map((member) => member.id),
            paramKey: 'params.rotation',
            message: `共轴布局 ${relationId} 的 ${members.length} 个旋翼旋转方向相同（规则要求上下相反）`,
            measured: { memberCount: members.length, distinctRotationValues: distinct.size },
            suggestion: '把其中一侧的 rotation 改为相反方向',
            evidenceLevel: 'geometric-verified'
          })
        )
      }
    }
  }

  return { results }
}

// ───────────── 安装关系（CHK-MNT-*） ─────────────

export function runMountRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []

  for (const id of model.missingParents) {
    const view = model.byId.get(id)
    results.push(
      checkResult({
        ruleId: 'CHK-MNT-01',
        severity: 'error',
        targetIds: [id],
        paramKey: 'parentId',
        message: `父级 ${view?.parentId ?? '(空)'} 不存在：安装关系断链，几何位置无从解释`,
        measured: { declared: true },
        suggestion: '删除该部件的安装声明，或恢复父级部件',
        evidenceLevel: 'geometric-verified'
      })
    )
  }

  for (const view of model.components) {
    const mount = view.mount
    if (!mount) continue
    if (mount.mode !== 'anchored') continue
    const parent = view.parentId ? model.byId.get(view.parentId) : undefined
    if (!parent) {
      results.push(
        checkResult({
          ruleId: 'CHK-MNT-01',
          severity: 'error',
          targetIds: [view.id],
          paramKey: 'mount.mode',
          message: '声明为已安装（anchored）但没有有效的父级部件',
          measured: { declared: true },
          suggestion: '先指定父级部件，或把安装模式改为自由',
          evidenceLevel: 'geometric-verified'
        })
      )
      continue
    }

    const parentAnchorKey = mount.parentAnchor ?? 'mount'
    const ownAnchorKey = mount.ownAnchor ?? 'mount'
    const parentAnchor = parent.anchors[parentAnchorKey]
    const ownAnchor = view.anchors[ownAnchorKey]

    if (!parentAnchor || !ownAnchor) {
      results.push(
        checkResult({
          ruleId: 'CHK-MNT-00',
          severity: 'warning',
          targetIds: [view.id, parent.id],
          paramKey: 'mount.parentAnchor',
          message: `安装声明缺少锚点数据（父级锚点 ${parentAnchorKey}：${parentAnchor ? '有' : '无'}；自身锚点 ${ownAnchorKey}：${ownAnchor ? '有' : '无'}），无法核对安装偏差`,
          measured: null,
          suggestion: '补齐资产锚点后重新校验',
          evidenceLevel: 'skipped'
        })
      )
      continue
    }

    const childAnchorWorld = applyAffine(view.world, ownAnchor.position)
    const parentAnchorWorld = applyAffine(parent.world, parentAnchor.position)
    const delta = sub(childAnchorWorld, parentAnchorWorld)
    const distance = vec3Length(delta)
    const tolerance = mount.toleranceMm ?? MOUNT_TOLERANCE_MM
    if (distance > tolerance) {
      results.push(
        checkResult({
          ruleId: 'CHK-MNT-00',
          severity: 'warning',
          targetIds: [view.id, parent.id],
          paramKey: 'frame.position',
          message: `安装偏差 ${round(distance, 4)} mm 超过容差 ${tolerance} mm：子部件安装点与父级锚点不重合`,
          measured: { offsetMm: round(distance, 4), toleranceMm: tolerance },
          unit: 'mm',
          suggestion: '把子部件 frame.position 调整到父级锚点处（一次拖动即一个事务）',
          evidenceLevel: 'geometric-verified'
        })
      )
    }
  }

  return { results }
}

// ───────────── 包围盒与渲染原点（CHK-BBOX / CHK-ORIGIN） ─────────────

export function runBboxRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []

  for (const view of model.components) {
    const box = view.bboxMm
    if (box) {
      const size = aabbSize(box)
      const invalid =
        size.some((value) => !Number.isFinite(value)) || size.some((value) => value <= 0)
      if (invalid) {
        results.push(
          checkResult({
            ruleId: 'CHK-BBOX-00',
            severity: 'error',
            targetIds: [view.id],
            paramKey: null,
            message: `包围盒无效（某维 ≤ 0 或含非有限数）：${box.map((value) => round(value)).join(', ')}`,
            measured: { sizeX: round(size[0]), sizeY: round(size[1]), sizeZ: round(size[2]) },
            unit: 'mm',
            suggestion: '检查该部件的几何生成参数是否为零或负值',
            evidenceLevel: 'geometric-verified'
          })
        )
      }
    }

    const triCount = view.metrics?.triCount
    if (triCount !== undefined && triCount <= 0) {
      results.push(
        checkResult({
          ruleId: 'CHK-BBOX-01',
          severity: 'error',
          targetIds: [view.id],
          paramKey: null,
          message: '网格为空（三角面数为 0）：无法参与任何几何判定',
          measured: { triCount },
          suggestion: '重新生成或替换该部件的几何',
          evidenceLevel: 'geometric-verified'
        })
      )
    } else {
      // 全退化网格（面积全 ≈ 0）：02 的 degenerateTriangleCount 是唯一可信来源
      const degenerate = view.metrics?.degenerateTriangleCount
      if (
        typeof triCount === 'number' &&
        typeof degenerate === 'number' &&
        triCount > 0 &&
        degenerate >= triCount
      ) {
        results.push(
          checkResult({
            ruleId: 'CHK-BBOX-01',
            severity: 'error',
            targetIds: [view.id],
            paramKey: null,
            message: '网格三角形全部退化（面积为 0）：包围盒与体积都不具备几何意义',
            measured: { triCount, degenerateTriangleCount: degenerate },
            suggestion: '检查生成参数（例如厚度/弦长为 0）或替换资产',
            evidenceLevel: 'geometric-verified'
          })
        )
      }
    }

    // 变换约定自检：几何侧给了世界 AABB 时，我用文档 frame 推出的世界 AABB 必须**包含**它。
    // 这一步专门抓"欧拉角顺序/符号被两处各自解释"这类只在外部工具里才暴露的错误。
    const worldBboxFromGeometry = view.metrics?.bboxWorldAabbMm
    if (box && worldBboxFromGeometry) {
      const ours = transformAabb(view.world, box)
      const tolerance = Math.max(0.01, aabbDiagonal(ours) * 1e-6)
      const contained =
        ours[0] <= worldBboxFromGeometry[0] + tolerance &&
        ours[1] <= worldBboxFromGeometry[1] + tolerance &&
        ours[2] <= worldBboxFromGeometry[2] + tolerance &&
        ours[3] >= worldBboxFromGeometry[3] - tolerance &&
        ours[4] >= worldBboxFromGeometry[4] - tolerance &&
        ours[5] >= worldBboxFromGeometry[5] - tolerance
      if (!contained) {
        results.push(
          checkResult({
            ruleId: 'CHK-BBOX-00',
            severity: 'warning',
            targetIds: [view.id],
            paramKey: 'frame',
            message:
              '按文档 frame 推出的世界包围盒装不下几何侧给出的世界包围盒：两处对旋转/轴向的解释可能不一致（Rz·Ry·Rx？）',
            measured: {
              ourMinX: round(ours[0]),
              ourMinY: round(ours[1]),
              ourMinZ: round(ours[2]),
              geometryMinX: round(worldBboxFromGeometry[0]),
              geometryMinY: round(worldBboxFromGeometry[1]),
              geometryMinZ: round(worldBboxFromGeometry[2])
            },
            unit: 'mm',
            suggestion: '核对 frame.rotationDeg 的应用顺序与符号约定（契约 D3：R = Rz·Ry·Rx）',
            evidenceLevel: 'geometric-verified'
          })
        )
      }
    }

    // 安装点是否落在部件包围盒内（CHK-ORIGIN-00）
    if (box && Object.keys(view.anchors).length > 0) {
      const tolerance = Math.max(0.5, aabbDiagonal(box) * 0.01)
      for (const [anchorKey, anchor] of Object.entries(view.anchors)) {
        if (isPointInsideAabb(anchor.position, box, tolerance)) continue
        const distance = distancePointToAabb(anchor.position, box)
        const anchored = view.mount?.mode === 'anchored'
        results.push(
          checkResult({
            ruleId: 'CHK-ORIGIN-00',
            severity: anchored ? 'error' : 'warning',
            targetIds: [view.id],
            paramKey: 'anchors',
            message: `锚点 ${anchorKey} 在包围盒之外 ${round(distance, 3)} mm${
              anchored ? '（该部件声明了安装关系，必须落在几何上）' : ''
            }`,
            measured: { distanceMm: round(distance, 3), toleranceMm: round(tolerance, 3) },
            unit: 'mm',
            suggestion: '重新校准锚点位置（不要用"看起来对"代替校准）',
            evidenceLevel: 'geometric-verified'
          })
        )
      }
    }
  }

  // 整机包围盒量级（CHK-BBOX-02）
  const worldBoxes: Aabb[] = []
  for (const view of model.components) {
    if (!view.bboxMm) continue
    worldBoxes.push(transformAabb(view.world, view.bboxMm))
  }
  if (worldBoxes.length > 0) {
    const total = worldBoxes.reduce((acc, box) => mergeAabb(acc, box), worldBoxes[0] as Aabb)
    const size = aabbSize(total)
    const maxDim = Math.max(size[0], size[1], size[2])
    if (maxDim > 100_000 || maxDim < 1) {
      results.push(
        checkResult({
          ruleId: 'CHK-BBOX-02',
          severity: 'warning',
          targetIds: [],
          paramKey: null,
          message: `整机包围盒最大尺寸 ${round(maxDim)} mm 超出概念设计合理量级（1 mm – 100 m）`,
          measured: { maxDimensionMm: round(maxDim) },
          unit: 'mm',
          suggestion: '多半是单位问题：核对每个部件的源单位',
          evidenceLevel: 'geometric-verified'
        })
      )
    }
  }

  // 锚点到网格最近点（CHK-ORIGIN-01）：没有网格距离数据时必须**显式跳过**
  const withoutSurfaceData = model.components.filter(
    (view) => Object.keys(view.anchors).length > 0 && view.bboxMm !== undefined
  )
  if (withoutSurfaceData.length > 0) {
    results.push(
      checkResult({
        ruleId: 'CHK-ORIGIN-01',
        severity: 'info',
        targetIds: withoutSurfaceData.slice(0, 20).map((view) => view.id),
        paramKey: 'anchors',
        message:
          '锚点到网格最近点的距离需要 BVH（three-mesh-bvh）数据；本次校验没有拿到网格级距离，结论按“未计算”处理',
        measured: { checkedCount: 0, candidateCount: withoutSurfaceData.length },
        evidenceLevel: 'skipped'
      })
    )
  }

  return { results }
}

// ───────────── 桨盘 / 涵道 / 地面（CHK-DISC / CHK-DUCT / CHK-GND） ─────────────

/** 桨盘视图：只包含"有半径"的旋转类部件（其余不参与桨盘判定）。 */
interface DiscInfo {
  view: ComponentView
  radiusMm: number
  radiusSource: 'tipPathRadius' | 'params.diameter'
  normal: Vec3
  normalSource: SpinAxisSource
  center: Vec3
}

export function runDiscRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []
  // 用 `flatMap` 而不是 `map + 类型谓词过滤`：
  // 谓词写法要求"谓词类型可赋值给参数类型"，一旦字段类型收窄就报 TS2677，
  // 且过滤失败会让下游全是 "possibly null"。flatMap 直接把空结果摊平，类型自然收敛。
  const discs: DiscInfo[] = model.components
    .filter((view) => isRotating(view))
    .flatMap((view): DiscInfo[] => {
      const radius = discRadius(view)
      if (!radius) return []
      const { normal, source } = discNormal(view)
      return [
        {
          view,
          radiusMm: radius.radiusMm,
          radiusSource: radius.source,
          normal,
          normalSource: source,
          center: applyAffine(view.world, [0, 0, 0])
        }
      ]
    })

  const evidenceOf = (item: Pick<DiscInfo, 'radiusSource' | 'normalSource'>): 'geometric-verified' | 'geometric-approximate' =>
    item.radiusSource === 'tipPathRadius' && item.normalSource !== 'default-z'
      ? 'geometric-verified'
      : 'geometric-approximate'

  for (let i = 0; i < discs.length; i += 1) {
    for (let j = i + 1; j < discs.length; j += 1) {
      const a = discs[i] as DiscInfo
      const b = discs[j] as DiscInfo
      if (isAncestor(model, a.view.id, b.view.id) || isAncestor(model, b.view.id, a.view.id)) continue

      const angle = angleBetweenDeg(a.normal, b.normal) ?? 0
      const delta = sub(b.center, a.center)
      const axial = dotLocal(delta, a.normal)
      const planar: Vec3 = [
        delta[0] - axial * a.normal[0],
        delta[1] - axial * a.normal[1],
        delta[2] - axial * a.normal[2]
      ]
      const planarDistance = vec3Length(planar)
      const minDiameter = Math.min(a.radiusMm, b.radiusMm) * 2

      if (angle < 5 && planarDistance < 1 && Math.abs(axial) > 1e-6) {
        // 共轴上下桨盘：垂直间隙（CHK-DISC-02）
        const gap = Math.abs(axial)
        const thresholdHigh = 0.1 * minDiameter
        const thresholdLow = 0.05 * minDiameter
        const severity = gap < thresholdLow ? 'error' : gap < thresholdHigh ? 'warning' : null
        if (severity) {
          results.push(
            checkResult({
              ruleId: 'CHK-DISC-02',
              severity,
              targetIds: [a.view.id, b.view.id],
              paramKey: 'params.diameter',
              message: `共轴桨盘垂直间隙 ${round(gap)} mm 小于建议值 ${round(thresholdHigh)} mm（${round(
                (gap / minDiameter) * 100,
                2
              )}% 桨径）`,
              measured: {
                verticalGapMm: round(gap),
                thresholdMm: round(thresholdHigh),
                ratioPercent: round((gap / minDiameter) * 100, 2)
              },
              unit: 'mm',
              suggestion: '增大共轴间距参数（spacingMm）或减小桨径',
              evidenceLevel: evidenceOf(a)
            })
          )
        }
        continue
      }

      // 非共轴：水平间隙（CHK-DISC-01）
      const gap = planarDistance - a.radiusMm - b.radiusMm
      const threshold = 0.05 * minDiameter
      const severity = gap < 0 ? 'error' : gap < threshold ? 'warning' : null
      if (severity) {
        results.push(
          checkResult({
            ruleId: 'CHK-DISC-01',
            severity,
            targetIds: [a.view.id, b.view.id],
            paramKey: 'params.diameter',
            message:
              gap < 0
                ? `相邻桨盘重叠 ${round(-gap)} mm（中心距 ${round(planarDistance)} mm，半径和 ${round(
                    a.radiusMm + b.radiusMm
                  )} mm）`
                : `相邻桨盘水平间隙 ${round(gap)} mm 小于建议值 ${round(threshold)} mm`,
            measured: {
              centerDistanceMm: round(planarDistance),
              sumRadiusMm: round(a.radiusMm + b.radiusMm),
              gapMm: round(gap),
              thresholdMm: round(threshold)
            },
            unit: 'mm',
            suggestion: gap < 0 ? '增大阵列半径或减小桨径' : '保持间隙余量，或确认这是有意设计',
            evidenceLevel: evidenceOf(a)
          })
        )
      }
    }
  }

  // 桨盘与结构件最小距离（CHK-DISC-03）：只在 commit/deep 级做（quick 级只查桨盘互检）
  if (options.level !== 'quick') {
    for (const disc of discs) {
      for (const view of model.components) {
        if (!view.bboxMm) continue
        if (view.id === disc.view.id) continue
        if (isRotating(view)) continue
        if (isAncestor(model, disc.view.id, view.id) || isAncestor(model, view.id, disc.view.id)) continue
        // 自己的涵道不算"结构件干涉"（间隙由 CHK-DUCT-01 判定）
        if (view.type === 'duct' && findDuctFor(model, disc.view)?.id === view.id) continue
        const worldBox = transformAabb(view.world, view.bboxMm)
        const minDiameter = disc.radiusMm * 2
        const threshold = Math.max(10, 0.01 * minDiameter)
        let closest = Infinity
        for (let k = 0; k < 16; k += 1) {
          const theta = (k / 16) * Math.PI * 2
          // 在桨盘平面内取样点：需要一个与法向正交的基
          const basisU = normalizeVec3(perpendicular(disc.normal)) ?? ([1, 0, 0] as Vec3)
          const basisV = crossLocal(disc.normal, basisU)
          const point: Vec3 = [
            disc.center[0] + disc.radiusMm * (Math.cos(theta) * basisU[0] + Math.sin(theta) * basisV[0]),
            disc.center[1] + disc.radiusMm * (Math.cos(theta) * basisU[1] + Math.sin(theta) * basisV[1]),
            disc.center[2] + disc.radiusMm * (Math.cos(theta) * basisU[2] + Math.sin(theta) * basisV[2])
          ]
          closest = Math.min(closest, distancePointToAabb(point, worldBox))
        }
        if (closest < threshold) {
          results.push(
            checkResult({
              ruleId: 'CHK-DISC-03',
              severity: closest <= 0 ? 'error' : 'warning',
              targetIds: [disc.view.id, view.id],
              paramKey: 'frame.position',
              message:
                closest <= 0
                  ? `桨盘与 ${view.name} 相交（取样判定）`
                  : `桨盘与 ${view.name} 的最小距离 ${round(closest)} mm 小于建议值 ${round(threshold)} mm`,
              measured: { clearanceMm: round(closest), thresholdMm: round(threshold) },
              unit: 'mm',
              suggestion: '调整机臂长度/桨径，或确认结构干涉可接受',
              evidenceLevel: 'geometric-approximate'
            })
          )
        }
      }
    }
  }

  // 涵道桨尖间隙（CHK-DUCT-01）
  for (const disc of discs) {
    const duct = findDuctFor(model, disc.view)
    if (!duct) continue
    const innerRadius = ductInnerRadius(duct)
    if (innerRadius === null) {
      results.push(
        checkResult({
          ruleId: 'CHK-DUCT-01',
          severity: 'info',
          targetIds: [disc.view.id, duct.id],
          paramKey: 'params.innerDiameter',
          message:
            '几何侧未提供涵道内半径（`innerRadiusMm` 为 null）且参数里也没有内径：无法计算桨尖间隙比，按“未计算”处理（不猜测）',
          measured: null,
          evidenceLevel: 'skipped'
        })
      )
      continue
    }
    const ratio = (innerRadius - disc.radiusMm) / disc.radiusMm
    const percent = ratio * 100
    const severity = percent <= 0.3 ? 'error' : percent < 1.0 ? 'warning' : null
    if (severity) {
      results.push(
        checkResult({
          ruleId: 'CHK-DUCT-01',
          severity,
          targetIds: [disc.view.id, duct.id],
          paramKey: 'params.innerDiameter',
          message: `涵道桨尖间隙比 ${round(percent, 3)}% ${
            percent <= 0 ? '（桨尖已接触/穿透涵道内壁）' : '小于建议值 1.0%'
          }`,
          measured: {
            innerRadiusMm: round(innerRadius),
            rotorRadiusMm: round(disc.radiusMm),
            gapRatioPercent: round(percent, 3)
          },
          unit: '%',
          suggestion: '增大涵道内径或减小桨径（桨尖间隙过小会带来噪声与碰磨风险）',
          // 内半径来自 02 的 `innerRadiusMm` 时是可信测量；退回参数/推算时降级标注
          evidenceLevel: ductInnerRadiusFromMetrics(duct) ? 'geometric-verified' : 'geometric-approximate'
        })
      )
    }
  }

  return { results }
}

export function runGroundRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []
  const groundZ = options.context.groundZMm ?? 0
  let lowest = Infinity
  let lowestId: string | null = null
  for (const view of model.components) {
    if (!view.bboxMm) continue
    const worldBox = transformAabb(view.world, view.bboxMm)
    if (worldBox[2] < lowest) {
      lowest = worldBox[2]
      lowestId = view.id
    }
  }
  if (lowestId === null || !Number.isFinite(lowest)) {
    results.push(
      checkResult({
        ruleId: 'CHK-GND-01',
        severity: 'info',
        targetIds: [],
        message: '没有部件包围盒数据，无法判定最低点与地面的关系（按“未计算”处理）',
        measured: null,
        evidenceLevel: 'skipped'
      })
    )
    return { results }
  }
  const penetration = groundZ - lowest
  if (penetration > 1) {
    results.push(
      checkResult({
        ruleId: 'CHK-GND-01',
        severity: 'error',
        targetIds: [lowestId],
        paramKey: 'frame.position',
        message: `最低点在地面以下 ${round(penetration)} mm（地面 Z=${round(groundZ)} mm）`,
        measured: { lowestZMm: round(lowest), groundZMm: round(groundZ), penetrationMm: round(penetration) },
        unit: 'mm',
        suggestion: '抬高该部件（一次拖动 = 一个事务），或调整起落架高度',
        evidenceLevel: 'geometric-verified'
      })
    )
  } else if (penetration > 0.5) {
    results.push(
      checkResult({
        ruleId: 'CHK-GND-01',
        severity: 'warning',
        targetIds: [lowestId],
        paramKey: 'frame.position',
        message: `最低点与地面贴合（低于地面 ${round(penetration, 3)} mm）：概念设计中通常视为起落架接触`,
        measured: { lowestZMm: round(lowest), groundZMm: round(groundZ) },
        unit: 'mm',
        evidenceLevel: 'geometric-verified'
      })
    )
  }
  return { results }
}

// ───────────── 穿插与网格（CHK-OVL / CHK-MESH） ─────────────

export function runOverlapRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []
  const items = model.components.filter((view) => view.bboxMm !== undefined)
  const worldBoxes = new Map<string, Aabb>()
  for (const view of items) worldBoxes.set(view.id, transformAabb(view.world, view.bboxMm as Aabb))

  let pairCount = 0
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i] as ComponentView
      const b = items[j] as ComponentView
      if (isAncestor(model, a.id, b.id) || isAncestor(model, b.id, a.id)) continue
      // 涵道与其内部旋翼是"有意嵌套"，穿插由 CHK-DUCT 系列判定（05 §5.6.3），这里不重复报
      if (isOwnDuctPair(model, a, b)) continue
      const boxA = worldBoxes.get(a.id) as Aabb
      const boxB = worldBoxes.get(b.id) as Aabb
      pairCount += 1
      const gap = aabbGap(boxA, boxB)
      const discA = discRadius(a)
      const discB = discRadius(b)
      const referenceDiameter =
        discA && discB ? Math.min(discA.radiusMm, discB.radiusMm) * 2 : Math.max(1, Math.min(aabbDiagonal(boxA), aabbDiagonal(boxB)))
      const margin = Math.max(5, 0.01 * referenceDiameter)
      if (gap.gap > margin) continue

      const evidenceLevel = overlapEvidence(a, b)
      if (gap.gap < 0) {
        results.push(
          checkResult({
            ruleId: 'CHK-OVL-00',
            severity: 'error',
            targetIds: [a.id, b.id],
            paramKey: 'frame.position',
            message: `${a.name} 与 ${b.name} 的包围盒相交（重叠深度约 ${round(-gap.gap)} mm）：${
              evidenceLevel === 'geometric-verified'
                ? '需要精确穿插检查'
                : '网格数据不足，仅做宽相位判定'
            }`,
            measured: {
              penetrationMm: round(-gap.gap),
              gapXMm: round(gap.gaps[0]),
              gapYMm: round(gap.gaps[1]),
              gapZMm: round(gap.gaps[2])
            },
            unit: 'mm',
            suggestion: '把这两个部件分开，或确认这是有意的嵌套（例如电机嵌入机臂）',
            evidenceLevel
          })
        )
      } else {
        results.push(
          checkResult({
            ruleId: 'CHK-OVL-00',
            severity: 'warning',
            targetIds: [a.id, b.id],
            paramKey: 'frame.position',
            message: `${a.name} 与 ${b.name} 的包围盒间隙 ${round(gap.gap, 3)} mm 小于安全余量 ${round(margin)} mm`,
            measured: { gapMm: round(gap.gap, 3), marginMm: round(margin) },
            unit: 'mm',
            evidenceLevel
          })
        )
      }
    }
  }

  for (const view of model.components) {
    const metrics = view.metrics
    if (metrics?.watertight === false) {
      results.push(
        checkResult({
          ruleId: 'CHK-MESH-01',
          severity: 'warning',
          targetIds: [view.id],
          paramKey: null,
          message: '网格非 watertight：穿插体积比不可算，穿插结论已降级为包围盒判定',
          measured: {
            watertight: false,
            triCount: metrics.triCount ?? null,
            nonManifoldEdgeCount: metrics.nonManifoldEdgeCount ?? null,
            boundaryEdgeCount: metrics.boundaryEdgeCount ?? null,
            degenerateTriangleCount: metrics.degenerateTriangleCount ?? null,
            genus: metrics.genus ?? null,
            volumeQuality: metrics.volumeQuality ?? null
          },
          suggestion: '修复网格，或接受"仅宽相位"的检查强度',
          evidenceLevel: 'degraded'
        })
      )
    } else if (
      typeof metrics?.nonManifoldEdgeCount === 'number' &&
      metrics.nonManifoldEdgeCount > 0 &&
      metrics.watertight !== true
    ) {
      // 02 给了非流形边数但没断言 watertight：按"未验证闭合"处理，显式降级而不是默认通过
      results.push(
        checkResult({
          ruleId: 'CHK-MESH-01',
          severity: 'warning',
          targetIds: [view.id],
          paramKey: null,
          message: `网格有 ${metrics.nonManifoldEdgeCount} 条非流形边，且未声明 watertight：穿插结论只能降级`,
          measured: { nonManifoldEdgeCount: metrics.nonManifoldEdgeCount, watertight: null },
          evidenceLevel: 'degraded'
        })
      )
    }
    // 绕序不一致（02 `inconsistentWindingCount`）：法向/体积判定不可靠，但**不影响**包围盒，
    // 因此只降级提示，不阻断导出（05 §5.6.5 把网格有效性归到 CHK-MESH-01）。
    if (
      typeof metrics?.inconsistentWindingCount === 'number' &&
      metrics.inconsistentWindingCount > 0
    ) {
      results.push(
        checkResult({
          ruleId: 'CHK-MESH-01',
          severity: 'warning',
          targetIds: [view.id],
          paramKey: null,
          message: `网格有 ${metrics.inconsistentWindingCount} 个三角形绕序不一致：法向与体积判定可能不可靠（包围盒不受影响）`,
          measured: {
            inconsistentWindingCount: metrics.inconsistentWindingCount,
            boundaryEdgeCount: metrics.boundaryEdgeCount ?? null,
            genus: metrics.genus ?? null
          },
          suggestion: '统一绕序（重算法向）后重跑检查，或接受"仅包围盒"的判定强度',
          evidenceLevel: 'degraded'
        })
      )
    }

    if (metrics?.volumeQuality === 'unavailable' && metrics.triCount !== undefined && metrics.triCount > 0) {
      // 片体（如 canopy）没有体积：这是**已知限制**，不是错误，但必须在报告里可见
      results.push(
        checkResult({
          ruleId: 'CHK-MESH-01',
          severity: 'info',
          targetIds: [view.id],
          paramKey: null,
          message: '该部件是片体（volumeQuality=unavailable）：不参与体积比，仅做包围盒/相交判定',
          measured: { volumeQuality: 'unavailable', volumeMm3: metrics.volumeMm3 ?? null },
          evidenceLevel: 'degraded'
        })
      )
    }
    if (metrics?.triCount !== undefined && metrics.triCount > 0 && view.bboxMm === undefined) {
      results.push(
        checkResult({
          ruleId: 'CHK-MESH-00',
          severity: 'warning',
          targetIds: [view.id],
          paramKey: null,
          message: '网格存在但缺少包围盒数据，几何检查已跳过该部件',
          measured: { triCount: metrics.triCount },
          evidenceLevel: 'skipped'
        })
      )
    }
  }

  if (pairCount === 0) {
    results.push(
      checkResult({
        ruleId: 'CHK-OVL-00',
        severity: 'info',
        targetIds: [],
        message: '没有可用于穿插判定的包围盒数据（几何测量未传入），本次不做穿插检查',
        measured: { pairCount: 0 },
        evidenceLevel: 'skipped'
      })
    )
  }

  return { results }
}

// ───────────── 版本与许可（CHK-VER / CHK-LIC） ─────────────

export function runIntegrityRules(model: ValidationModel, options: RuleRunOptions): RuleOutput {
  const results: ValidateResultItem[] = []
  const snapshotRevision = (model.document as { revision?: unknown }).revision
  const currentRevision = options.context.currentRevision

  if (typeof snapshotRevision !== 'number' || snapshotRevision !== currentRevision) {
    results.push(
      checkResult({
        ruleId: 'CHK-VER-00',
        severity: 'error',
        targetIds: [],
        paramKey: null,
        message: `导出/校验快照版本 ${String(snapshotRevision)} 与当前设计版本 ${currentRevision} 不一致：结果可能已过期`,
        measured: { snapshotRevision: Number(snapshotRevision ?? NaN), currentRevision: currentRevision ?? null },
        evidenceLevel: 'geometric-verified'
      })
    )
  }

  // CHK-VER-01：**必须用同一个哈希器**。core 的 `docHash` 是 fnv1a64 非加密指纹，
  // 与本领域的 sha256 内容哈希不是一回事；没有注入 `docHashOf` 时只能显式"未计算"。
  const hashOf = options.context.docHashOf
  if (!hashOf) {
    // 即使调用方没给 `expectedDocHash`，也要**显式**说明这条为什么没结论：
    // 否则界面的检查清单里会"这条规则永远不出现"，看起来像漏实现（05 §5.2 要求降级可见）。
    results.push(
      checkResult({
        ruleId: 'CHK-VER-01',
        severity: 'info',
        targetIds: [],
        paramKey: null,
        message:
          '未注入 `docHashOf`（core 的 docHash 实现），快照指纹校验未启用（版本绑定仍由 CHK-VER-00 覆盖）：按“未计算”处理',
        measured: { expected: options.context.expectedDocHash ?? null },
        evidenceLevel: 'skipped'
      })
    )
  } else if (options.context.expectedDocHash) {
    const actual = hashOf(model.document)
    if (actual !== options.context.expectedDocHash) {
      results.push(
        checkResult({
          ruleId: 'CHK-VER-01',
          severity: 'error',
          targetIds: [],
          paramKey: null,
          message: '快照的 docHash 与按内容重算的指纹不一致（内部错误或文件被外部改动）',
          measured: { expected: options.context.expectedDocHash, actual },
          evidenceLevel: 'geometric-verified'
        })
      )
    }
  }

  if (options.context.assetHashes) {
    for (const view of model.components) {
      if (!view.assetId || !view.asset) continue
      const declared = (view.asset as { contentHash?: unknown }).contentHash
      const actual = options.context.assetHashes[view.assetId]
      if (typeof declared === 'string' && actual !== undefined && declared !== actual) {
        results.push(
          checkResult({
            ruleId: 'CHK-VER-02',
            severity: 'error',
            targetIds: [view.id],
            paramKey: 'assetId',
            message: `资产 ${view.assetId} 的实际内容哈希与文档记录不一致：模型文件被替换过，需重新校准`,
            measured: { declared, actual },
            evidenceLevel: 'geometric-verified'
          })
        )
      }
    }
  }

  for (const id of model.missingAssets) {
    results.push(
      checkResult({
        ruleId: 'CHK-VER-02',
        severity: 'error',
        targetIds: [],
        paramKey: 'assets',
        message: `文档引用了不存在的资产 ${id}`,
        measured: { assetId: id },
        evidenceLevel: 'geometric-verified'
      })
    )
  }

  // 许可（CHK-LIC-01）
  for (const view of model.components) {
    const license = view.asset?.license as
      | { status?: string; redistributable?: boolean; name?: string; spdx?: string }
      | undefined
    if (!license) continue
    const restricted =
      license.redistributable === false ||
      license.status === 'unknown' ||
      license.status === 'restricted'
    if (!restricted) continue
    const shareable = options.context.shareable === true
    results.push(
      checkResult({
        ruleId: 'CHK-LIC-01',
        severity: shareable ? 'error' : 'warning',
        targetIds: [view.id],
        paramKey: 'assetId',
        message: `资产 ${view.assetId ?? '(未知)'} 的许可不可再分发（status=${String(
          license.status ?? '未标注'
        )}）：${shareable ? '不允许进入"对外分享"项目包' : '可以本地保存，但分享前需处理'}`,
        measured: {
          status: String(license.status ?? ''),
          redistributable: license.redistributable ?? null,
          shareable
        },
        suggestion: '替换为可再分发资产，或改为本地保存（不勾选"对外分享"）',
        evidenceLevel: 'geometric-verified'
      })
    )
  }

  return { results }
}

// ───────────── 小工具 ─────────────

function paramDiameter(view: ComponentView): number | undefined {
  for (const key of ['diameter', 'rotorDiameterMm', 'discDiameter', 'propDiameter']) {
    const value = view.params[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }
  return undefined
}

function overlapEvidence(a: ComponentView, b: ComponentView): 'geometric-verified' | 'degraded' {
  const quality = (view: ComponentView): string => view.metrics?.volumeQuality ?? 'unavailable'
  return quality(a) === 'exact' && quality(b) === 'exact' ? 'geometric-verified' : 'degraded'
}

function isAncestor(model: ValidationModel, ancestorId: string, descendantId: string): boolean {
  let cursor = model.byId.get(descendantId)?.parentId ?? null
  const guard = new Set<string>()
  while (cursor) {
    if (cursor === ancestorId) return true
    if (guard.has(cursor)) return false
    guard.add(cursor)
    cursor = model.byId.get(cursor)?.parentId ?? null
  }
  return false
}

/**
 * 涵道与其内部旋翼是"有意嵌套"：AABB 必然相交，但这不是穿插缺陷。
 * 它们的间隙由 CHK-DUCT-01 单独判定（05 §5.6.3），因此这里跳过，避免同一问题报两遍。
 */
function isOwnDuctPair(model: ValidationModel, a: ComponentView, b: ComponentView): boolean {
  const duct = a.type === 'duct' ? a : b.type === 'duct' ? b : null
  if (!duct) return false
  const other = duct.id === a.id ? b : a
  if (!isRotating(other)) return false
  return findDuctFor(model, other)?.id === duct.id
}

/**
 * 找"这个旋翼所在的涵道"。
 *
 * 只按父子关系配对是**错的**：同一父级下可能有多个涵道/多个旋翼（涵道四旋翼很常见），
 * 那样会把机身另一侧的旋翼也判给同一个涵道，算出跨 1 m 的"桨尖间隙"——
 * 这正是 Vitest 抓到的行为缺陷（两个旋翼共用一个涵道时多报了一条）。
 * 因此父级关系只是**候选**，必须再用**空间包含**确认：旋翼中心必须落在涵道内部。
 */
function findDuctFor(model: ValidationModel, rotor: ComponentView): ComponentView | null {
  const rotorRadius = discRadius(rotor)?.radiusMm ?? 0
  const rotorCenter = applyAffine(rotor.world, [0, 0, 0])

  const candidates: ComponentView[] = []
  const parent = rotor.parentId ? model.byId.get(rotor.parentId) : undefined
  if (parent && parent.type === 'duct') candidates.push(parent)
  for (const view of model.components) {
    if (view.type !== 'duct' || view.id === rotor.id) continue
    if (view.parentId === rotor.parentId || view.parentId === rotor.id || rotor.parentId === view.id) {
      if (!candidates.some((candidate) => candidate.id === view.id)) candidates.push(view)
    }
  }

  for (const duct of candidates) {
    const ductCenter = applyAffine(duct.world, [0, 0, 0])
    const distance = vec3Length(sub(ductCenter, rotorCenter))
    // 涵道"内部范围"：优先用内半径，其次用包围盒半径；再与桨半径取大者，留安装偏置余量
    const ductRadius = ductInnerRadius(duct) ?? (duct.bboxMm ? aabbDiagonal(duct.bboxMm) / 2 : 0)
    const limitMm = Math.max(ductRadius, rotorRadius) * DUCT_PAIR_RANGE_FACTOR
    if (distance <= limitMm) return duct
  }
  return null
}

function perpendicular(normal: Vec3): Vec3 {
  const reference: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  return crossLocal(normal, reference)
}

function crossLocal(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dotLocal(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function round(value: number, digits = 3): number {
  if (!Number.isFinite(value)) return value
  const k = 10 ** digits
  return Math.round(value * k) / k
}
