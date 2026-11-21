/**
 * 端到端几何闭环用例（本领域内的最小闭环，供总控集成时当"冒烟"用）：
 *
 *   翼型（NACA4）→ 入库对象 → 翼面模板参数 → 多截面放样网格 → 几何量 → 校验 → OpenVSP 脚本
 *
 * 同时验证"常规固定翼布局"里每个翼面都能走通这条链路（AC-01 的几何侧）。
 * 不做渲染、不写文件、不执行外部进程（06 §6.2 测试红线）。
 */

import { describe, expect, it } from 'vitest'
import { generateNaca4 } from '../../src/airfoil/naca4'
import { airfoilGeometryFromAsset, toAirfoilAsset } from '../../src/airfoil/serialize'
import { validateAirfoilAsset } from '../../src/airfoil/validate'
import { buildWingSurface } from '../../src/wing/geometry'
import { computeWingMetrics } from '../../src/wing/metrics'
import { createWingTemplate } from '../../src/wing/presets'
import { validateWingParams } from '../../src/wing/validate'
import { buildVspPython } from '../../src/wing/exportVsp'
import { compositeLayoutPreset, summarizeCompositeLayout, wingComponents } from '../../src/fixedwing/layout'
import { validateCompositeLayout } from '../../src/fixedwing/validate'

const AIRFOIL_ID = 'afoil_naca2412'
const AIRFOIL_GEOMETRY = generateNaca4('2412')
const AIRFOIL_ASSET = toAirfoilAsset(AIRFOIL_GEOMETRY, {
  id: AIRFOIL_ID,
  source: 'naca4',
  license: { name: 'public-formula', attribution: 'NACA 4-digit closed form' },
})
const AIRFOIL_LOOKUP = { [AIRFOIL_ID]: airfoilGeometryFromAsset(AIRFOIL_ASSET) }

describe('翼型 → 翼面 → 网格 → 几何量 → 校验 → 导出脚本', () => {
  it('翼型入库对象自检通过（许可/来源/哈希/坐标）', () => {
    expect(validateAirfoilAsset(AIRFOIL_ASSET)).toEqual([])
    expect(AIRFOIL_ASSET.source).toBe('naca4')
    expect(AIRFOIL_ASSET.contentHash.startsWith('fnv1a64:')).toBe(true)
  })

  it('AC-01 式主翼：梯形 0.64、后掠 3°、上反 4°、NACA 2412', () => {
    const params = createWingTemplate('main_wing', {
      airfoilId: AIRFOIL_ID,
      span: 4900,
      rootChord: 1250,
      tipChord: 800,
      sweepDeg: 3,
      dihedralDeg: 4,
      twistDeg: -2,
      incidenceDeg: 1.5,
    })

    // ① 校验（含翼型引用与许可）
    const issues = validateWingParams(params, { airfoils: { [AIRFOIL_ID]: AIRFOIL_ASSET } })
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])

    // ② 放样
    const surface = buildWingSurface({
      params,
      airfoils: AIRFOIL_LOOKUP,
      style: { chordwisePoints: 31, capRoot: 'flat', capTip: 'flat' },
    })
    expect(surface.sectionCount).toBe(2)
    expect(surface.ringSize).toBe(2 * 31 - 2)
    expect(surface.triangleCount).toBeGreaterThan(0)
    expect(surface.positions.length).toBe(surface.normals.length)
    expect(Number.isFinite(surface.bbox.max[1])).toBe(true)

    // ③ 几何量（镜像后总展长 = 2 × 半展长）
    const metrics = computeWingMetrics(params, { mirrored: true })
    expect(metrics.spanGeometric).toBeCloseTo(9800, 6)
    expect(metrics.planformAreaGeometric).toBeCloseTo(2 * ((1250 + 800) / 2) * 4900, 3)
    expect(metrics.aspectRatioGeometric).toBeGreaterThan(0)
    expect(metrics.sweepQuarterChordDeg).toBeCloseTo(3, 6)
    expect(metrics.dihedralCumulativeDeg).toBeCloseTo(4, 6)
    expect(metrics.tipTwistDeg).toBeCloseTo(-2, 6)
    expect(metrics.incidenceDeg).toBeCloseTo(1.5, 6)

    // ④ OpenVSP 脚本（不执行）
    const script = buildVspPython(
      {
        name: 'MAIN_WING',
        params,
        airfoil: AIRFOIL_LOOKUP[AIRFOIL_ID],
        mirrored: true,
        style: { mirrored: true },
      },
      { openVspVersion: '3.56.0' },
    )
    expect(script).toContain('AddGeom("WING")')
    expect(script).toContain('"total_span_m": 9.8')
    expect(script).toContain('FACTOR_MM_TO_M = 0.001')
  })

  it('常规固定翼布局的每个翼面都能走通同一条链路（AC-01 几何侧）', () => {
    const layout = compositeLayoutPreset('conventional', { airfoilId: AIRFOIL_ID })
    expect(validateCompositeLayout(layout).filter((issue) => issue.severity === 'error')).toEqual([])

    const summary = summarizeCompositeLayout(layout)
    expect(summary.wingCount).toBe(3)
    expect(summary.totalWingAreaGeometric).toBeGreaterThan(0)

    for (const wing of wingComponents(layout)) {
      const params = wing.wingParams!
      const issues = validateWingParams(params, { airfoils: { [AIRFOIL_ID]: AIRFOIL_ASSET } })
      expect({ key: wing.key, errors: issues.filter((issue) => issue.severity === 'error') }).toEqual({
        key: wing.key,
        errors: [],
      })
      const surface = buildWingSurface({
        params,
        airfoils: AIRFOIL_LOOKUP,
        frame: { position: wing.frame.position, rotationDeg: wing.frame.rotationDeg },
        style: { chordwisePoints: 21, capRoot: 'flat', capTip: 'flat' },
      })
      expect(surface.indices.length % 3).toBe(0)
      expect(surface.positions.length / 3).toBeGreaterThan(0)
      // 垂尾：展向轴已转到 +Z，包围盒在 z 方向应明显大于 y 方向
      if (wing.role === 'v_tail') {
        const height = surface.bbox.max[2] - surface.bbox.min[2]
        const width = surface.bbox.max[1] - surface.bbox.min[1]
        expect(height).toBeGreaterThan(width)
      }
    }
  })

  it('倾转机翼布局：机翼与其下螺旋桨成员都能解析出站位（AC-04 几何侧）', () => {
    const layout = compositeLayoutPreset('tilt_wing', { airfoilId: AIRFOIL_ID })
    const tiltRelation = layout.relations.find((relation) => relation.kind === 'tilt')
    expect(tiltRelation).toBeDefined()
    const memberKeys = tiltRelation!.memberKeys
    // 成员都在草稿里存在（父级链完整）
    for (const key of memberKeys) {
      expect(layout.components.some((component) => component.key === key)).toBe(true)
    }
    const props = layout.components.filter((component) => component.type === 'prop')
    expect(props.length).toBe(4)
    for (const prop of props) {
      expect(prop.mount?.wingKey).toBe('wing_main')
      expect(prop.frame.position[1]).toBeGreaterThan(0)
    }
  })
})
