/**
 * 装配校验用例（05 §5.6 / §6.2 / §8 的 AC 系列）。
 *
 * 每个用例都断言**具体数值**（`measured`），不接受"有报错就算过"：
 * 05 §1.1 要求检查结果"可判定"，只给一句"模型有问题"的检查等于没做。
 */

import { describe, expect, it } from 'vitest'
import {
  CHECK_RULES,
  REGISTRY_CAPACITY,
  normalizeHelpAnchor,
  registryEntries,
  validateDesign,
  formatReportSummary,
  type ValidateReport
} from '../src/index'
import { createQuadFixture } from './fixtures/quad'

const NOW = 1_700_000_000_000

function runValidate(
  fixture: ReturnType<typeof createQuadFixture>,
  options: {
    level?: 'quick' | 'commit' | 'deep'
    currentRevision?: number
    shareable?: boolean
    assetHashes?: Record<string, string>
  } = {}
): ValidateReport {
  const result = validateDesign(
    { document: fixture.document, revision: fixture.document.revision },
    {
      context: {
        currentRevision: options.currentRevision ?? fixture.document.revision,
        metrics: fixture.metrics,
        ...(options.shareable === undefined ? {} : { shareable: options.shareable }),
        ...(options.assetHashes === undefined ? {} : { assetHashes: options.assetHashes })
      },
      ...(options.level === undefined ? {} : { level: options.level }),
      generatedAt: new Date(NOW).toISOString(),
      startedAtMs: NOW,
      finishedAtMs: NOW + 12
    }
  )
  return result.report
}

function findResults(report: ValidateReport, ruleId: string) {
  return report.results.filter((item) => item.ruleId === ruleId)
}

describe('规则登记表（容量固定 51 条）', () => {
  it('37 规则 + 3 预留 + 11 错误码 = 51，且 helpAnchor 全部是完整式', () => {
    const entries = registryEntries()
    expect(entries).toHaveLength(REGISTRY_CAPACITY)
    expect(CHECK_RULES).toHaveLength(37)
    expect(entries.filter((entry) => entry.kind === 'rule')).toHaveLength(37)
    expect(entries.filter((entry) => entry.kind === 'reserved-rule')).toHaveLength(3)
    expect(entries.filter((entry) => entry.kind === 'error-code')).toHaveLength(11)
    for (const entry of entries) {
      expect(entry.helpAnchor.startsWith('help/')).toBe(true)
    }
  })

  it('短式与完整式解析到同一节点（死链门禁的双写法要求）', () => {
    expect(normalizeHelpAnchor('checks/disc-gap')).toBe('help/checks/disc-gap')
    expect(normalizeHelpAnchor('help/checks/disc-gap')).toBe('help/checks/disc-gap')
  })

  it('暂缓规则不进结果（implemented=false）', () => {
    const deferred = registryEntries().filter((entry) => entry.kind === 'rule' && !entry.implemented)
    const ids = deferred.map((entry) => entry.id).sort()
    expect(ids).toEqual(['CHK-DUCT-02', 'CHK-GND-02', 'CHK-OVL-01', 'CHK-SYM-00'])
  })
})

describe('干净设计', () => {
  const fixture = createQuadFixture()
  const report = runValidate(fixture)

  it('报告结构完整（schema / snapshot / summary / timing / provenance）', () => {
    expect(report.schema).toBe('fastlda.validate-report/v1')
    expect(report.snapshot.revision).toBe(fixture.document.revision)
    expect(report.timing?.totalMs).toBe(12)
    expect(report.provenance?.note).toContain('不是适航')
    expect(formatReportSummary(report)).toContain('错误')
  })

  it('没有桨盘间距/穿插/安装偏差错误', () => {
    expect(findResults(report, 'CHK-DISC-01')).toHaveLength(0)
    expect(findResults(report, 'CHK-DISC-02')).toHaveLength(0)
    expect(findResults(report, 'CHK-MNT-00')).toHaveLength(0)
    expect(report.results.filter((item) => item.ruleId === 'CHK-OVL-00' && item.severity === 'error')).toHaveLength(0)
  })

  it('每条结果都带 helpAnchor / targetIds / evidenceLevel（界面能定位）', () => {
    for (const item of report.results) {
      expect(item.helpAnchor.startsWith('help/')).toBe(true)
      expect(Array.isArray(item.targetIds)).toBe(true)
      expect([
        'geometric-verified',
        'geometric-approximate',
        'degraded',
        'skipped'
      ]).toContain(item.evidenceLevel)
      expect(item.paramKey === null || typeof item.paramKey === 'string').toBe(true)
    }
  })
})

describe('AC-19 桨盘重叠', () => {
  it('阵列半径从 1200 改到 760 → CHK-DISC-01 错误且 gap = −40 mm', () => {
    const fixture = createQuadFixture({ armLengthMm: 760 })
    const report = runValidate(fixture)
    const overlaps = findResults(report, 'CHK-DISC-01').filter((item) => item.severity === 'error')
    expect(overlaps).toHaveLength(1)
    const result = overlaps[0]
    expect(result?.targetIds.sort()).toEqual([fixture.ids.rotorA, fixture.ids.rotorB].sort())
    expect(result?.measured?.['gapMm']).toBe(-40)
    expect(result?.measured?.['centerDistanceMm']).toBe(760)
    expect(result?.helpAnchor).toBe('help/checks/disc-gap')
    expect(result?.evidenceLevel).toBe('geometric-verified')
  })
})

describe('AC-20 涵道桨尖间隙', () => {
  it('内径 = 桨径 × 1.002 → 0.2% 错误；× 1.02 → 通过（内半径来自 02 的 innerRadiusMm）', () => {
    const tight = createQuadFixture({ ductInnerDiameterMm: 800 * 1.002 })
    const tightReport = runValidate(tight)
    const tightResult = findResults(tightReport, 'CHK-DUCT-01')[0]
    expect(tightResult?.severity).toBe('error') // 0.2% < 0.3% 下限
    expect(tightResult?.measured?.['gapRatioPercent']).toBeCloseTo(0.2, 3)
    // 内半径来自几何测量 → 证据级别是"已验证"，不是"近似"
    expect(tightResult?.evidenceLevel).toBe('geometric-verified')

    const loose = createQuadFixture({ ductInnerDiameterMm: 800 * 1.02 })
    const looseReport = runValidate(loose)
    expect(findResults(looseReport, 'CHK-DUCT-01')).toHaveLength(0)
  })

  it('几何侧 innerRadiusMm 为 null 时降级为"未计算"，**不许**用参数猜间隙比', () => {
    const fixture = createQuadFixture({ ductInnerRadiusUnknown: true })
    const report = runValidate(fixture)
    const results = findResults(report, 'CHK-DUCT-01')
    expect(results).toHaveLength(1)
    expect(results[0]?.evidenceLevel).toBe('skipped')
    expect(results[0]?.measured).toBeNull()
    expect(results[0]?.message).toContain('未计算')
  })
})

describe('单位检查', () => {
  it('AC-10 英寸模型：疑似 25.4 倍 → CHK-UNIT-02 警告且给建议系数（不自动换算）', () => {
    const fixture = createQuadFixture()
    // 把桨尖半径改成"按英寸解释"的数值：800 mm 的桨在英寸数下只有 800/25.4/2 = 15.75 mm 半径
    const metrics = { ...fixture.metrics }
    const rotorMetrics = metrics[fixture.ids.rotorA]
    if (rotorMetrics) {
      metrics[fixture.ids.rotorA] = {
        ...rotorMetrics,
        tipPathRadiusMm: 800 / 25.4 / 2,
        bboxAabbMm: [-16, -16, 0, 16, 16, 2]
      }
    }
    const result = validateDesign(
      { document: fixture.document, revision: fixture.document.revision },
      {
        context: { currentRevision: fixture.document.revision, metrics },
        generatedAt: new Date(NOW).toISOString()
      }
    )
    const unitIssues = result.report.results.filter((item) => item.ruleId === 'CHK-UNIT-02')
    expect(unitIssues.length).toBeGreaterThan(0)
    expect(unitIssues[0]?.measured?.['suggestedFactor']).toBeCloseTo(25.4, 2)
    expect(unitIssues[0]?.severity).toBe('warning')
  })

  it('资产未归一为 mm → CHK-UNIT-01 错误（禁止参与装配）', () => {
    const fixture = createQuadFixture({ assetUnits: 'm' })
    const report = runValidate(fixture)
    const results = findResults(report, 'CHK-UNIT-01')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.severity).toBe('error')
  })
})

describe('AC-26 转轴来源合规', () => {
  it('缺转轴声明的旋转部件 → CHK-AXIS-03 错误（不从网格反推）', () => {
    const fixture = createQuadFixture({ withSpinAxis: false })
    const report = runValidate(fixture)
    const results = findResults(report, 'CHK-AXIS-03')
    expect(results).toHaveLength(2)
    expect(results.every((item) => item.severity === 'error')).toBe(true)
    expect(results[0]?.message).toContain('禁止')
  })

  it('转轴不是单位向量 → CHK-AXIS-00 错误', () => {
    const fixture = createQuadFixture()
    const metrics = { ...fixture.metrics }
    const rotorMetrics = metrics[fixture.ids.rotorA]
    if (rotorMetrics) metrics[fixture.ids.rotorA] = { ...rotorMetrics, spinAxis: [0, 0, 2] }
    const result = validateDesign(
      { document: fixture.document, revision: fixture.document.revision },
      { context: { metrics }, generatedAt: new Date(NOW).toISOString() }
    )
    const axisIssues = result.report.results.filter((item) => item.ruleId === 'CHK-AXIS-00')
    expect(axisIssues).toHaveLength(1)
    expect(axisIssues[0]?.measured?.['length']).toBe(2)
  })
})

describe('安装关系', () => {
  it('安装点偏移 5 mm → CHK-MNT-00 警告并给出容差', () => {
    const fixture = createQuadFixture({ mounted: true, mountOffsetMm: 5 })
    const report = runValidate(fixture)
    const results = findResults(report, 'CHK-MNT-00')
    expect(results).toHaveLength(1)
    expect(results[0]?.measured?.['offsetMm']).toBeCloseTo(5, 6)
    expect(results[0]?.measured?.['toleranceMm']).toBe(0.1)
    expect(results[0]?.severity).toBe('warning')
  })

  it('安装点重合时不报（避免噪声）', () => {
    const fixture = createQuadFixture({ mounted: true, mountOffsetMm: 0 })
    const report = runValidate(fixture)
    expect(findResults(report, 'CHK-MNT-00')).toHaveLength(0)
  })

  it('父级不存在 → CHK-MNT-01 错误', () => {
    const fixture = createQuadFixture()
    const broken = JSON.parse(JSON.stringify(fixture.document)) as Record<string, unknown>
    const components = broken['components'] as Record<string, Record<string, unknown>>
    ;(components[fixture.ids.motor] as Record<string, unknown>)['parentId'] = 'body_缺失'
    const result = validateDesign(
      { document: broken as never, revision: fixture.document.revision },
      { context: { metrics: fixture.metrics }, generatedAt: new Date(NOW).toISOString() }
    )
    const results = result.report.results.filter((item) => item.ruleId === 'CHK-MNT-01')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.severity).toBe('error')
  })
})

describe('变换约定自检（bboxWorldAabbMm 交叉验证）', () => {
  it('几何侧世界 AABB 能被"按 frame 推出的世界 AABB"包含 → 不报', () => {
    const fixture = createQuadFixture({ withWorldBbox: true })
    const report = runValidate(fixture)
    expect(findResults(report, 'CHK-BBOX-00')).toHaveLength(0)
  })

  it('两处对旋转的解释不一致（把 frame 转 90° 而几何侧世界盒没变）→ CHK-BBOX-00 警告', () => {
    const fixture = createQuadFixture({ withWorldBbox: true })
    const modified = JSON.parse(JSON.stringify(fixture.document)) as Record<string, unknown>
    const components = modified['components'] as Record<string, Record<string, unknown>>
    const body = components[fixture.ids.body] as Record<string, unknown>
    body['frame'] = { position: [0, 0, 0], rotationDeg: [0, 0, 90] }
    const result = validateDesign(
      { document: modified as never, revision: fixture.document.revision },
      { context: { metrics: fixture.metrics }, generatedAt: new Date(NOW).toISOString() }
    )
    const warnings = result.report.results.filter(
      (item) => item.ruleId === 'CHK-BBOX-00' && item.severity === 'warning'
    )
    expect(warnings.length).toBeGreaterThan(0)
    expect(warnings[0]?.message).toContain('旋转')
  })
})

describe('网格有效性（02 的计数字段）', () => {
  it('全退化网格 → CHK-BBOX-01 错误', () => {
    const fixture = createQuadFixture()
    const metrics = { ...fixture.metrics }
    const bodyMetrics = metrics[fixture.ids.body]
    if (bodyMetrics) {
      metrics[fixture.ids.body] = {
        ...bodyMetrics,
        triCount: 12,
        degenerateTriangleCount: 12
      }
    }
    const result = validateDesign(
      { document: fixture.document, revision: fixture.document.revision },
      { context: { metrics }, generatedAt: new Date(NOW).toISOString() }
    )
    const results = result.report.results.filter(
      (item) => item.ruleId === 'CHK-BBOX-01' && item.severity === 'error'
    )
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.measured?.['degenerateTriangleCount']).toBe(12)
  })

  it('非 watertight → CHK-MESH-01 警告并标注降级（含非流形边数细节）', () => {
    const fixture = createQuadFixture()
    const metrics = { ...fixture.metrics }
    const rotorMetrics = metrics[fixture.ids.rotorA]
    if (rotorMetrics) {
      metrics[fixture.ids.rotorA] = {
        ...rotorMetrics,
        watertight: false,
        nonManifoldEdgeCount: 412,
        volumeQuality: 'unavailable',
        volumeMm3: null
      }
    }
    const result = validateDesign(
      { document: fixture.document, revision: fixture.document.revision },
      { context: { metrics }, generatedAt: new Date(NOW).toISOString() }
    )
    const watertight = result.report.results.find(
      (item) => item.ruleId === 'CHK-MESH-01' && item.targetIds.includes(fixture.ids.rotorA)
    )
    expect(watertight?.severity).toBe('warning')
    expect(watertight?.evidenceLevel).toBe('degraded')
    expect(watertight?.measured?.['nonManifoldEdgeCount']).toBe(412)
  })
})

describe('地面与包围盒', () => {
  it('最低点低于地面 10 mm → CHK-GND-01 错误', () => {
    const fixture = createQuadFixture()
    const modified = JSON.parse(JSON.stringify(fixture.document)) as Record<string, unknown>
    const components = modified['components'] as Record<string, Record<string, unknown>>
    const body = components[fixture.ids.body] as Record<string, unknown>
    body['frame'] = { position: [0, 0, -10], rotationDeg: [0, 0, 0] }
    const metrics = { ...fixture.metrics }
    const bodyMetrics = metrics[fixture.ids.body]
    if (bodyMetrics) metrics[fixture.ids.body] = { ...bodyMetrics, bboxAabbMm: [-200, -100, -60, 200, 100, 60] }
    const result = validateDesign(
      { document: modified as never, revision: fixture.document.revision },
      { context: { metrics }, generatedAt: new Date(NOW).toISOString() }
    )
    const results = result.report.results.filter((item) => item.ruleId === 'CHK-GND-01')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.severity).toBe('error')
    expect(Number(results[0]?.measured?.['penetrationMm'])).toBeGreaterThan(0)
  })

  it('没有测量数据时几何规则显式 skipped（不是静默通过）', () => {
    const fixture = createQuadFixture({ withMetrics: false })
    const result = validateDesign(
      { document: fixture.document, revision: fixture.document.revision },
      { context: {}, generatedAt: new Date(NOW).toISOString() }
    )
    const skipped = result.report.results.filter((item) => item.evidenceLevel === 'skipped')
    expect(skipped.length).toBeGreaterThan(0)
    expect(result.report.summary.skipped).toBeGreaterThan(0)
    // 没有任何几何结论被伪造成"已验证"
    const geometryVerified = result.report.results.filter(
      (item) => item.evidenceLevel === 'geometric-verified' && item.ruleId === 'CHK-OVL-00'
    )
    expect(geometryVerified).toHaveLength(0)
  })
})

describe('版本与许可', () => {
  it('AC-22 快照版本过期 → CHK-VER-00 错误', () => {
    const fixture = createQuadFixture()
    const report = runValidate(fixture, { currentRevision: fixture.document.revision + 1 })
    const results = findResults(report, 'CHK-VER-00')
    expect(results).toHaveLength(1)
    expect(results[0]?.severity).toBe('error')
    expect(results[0]?.measured?.['currentRevision']).toBe(fixture.document.revision + 1)
  })

  it('AC-23 资产被替换 → CHK-VER-02 错误', () => {
    const fixture = createQuadFixture()
    const report = runValidate(fixture, {
      assetHashes: { [fixture.ids.asset]: `sha256:${'e'.repeat(64)}` }
    })
    const results = findResults(report, 'CHK-VER-02')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]?.severity).toBe('error')
  })

  it('CHK-LIC-01：不可再分发资产在"对外分享"时升级为错误', () => {
    const fixture = createQuadFixture({ redistributable: false })
    const localReport = runValidate(fixture)
    expect(findResults(localReport, 'CHK-LIC-01').every((item) => item.severity === 'warning')).toBe(true)

    const shareReport = runValidate(fixture, { shareable: true })
    const results = findResults(shareReport, 'CHK-LIC-01')
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((item) => item.severity === 'error')).toBe(true)
  })
})

describe('检查分组（design.validate 的 checks 入参）', () => {
  it('只跑 disc_gap 时不返回单位类规则，但版本类始终保留', () => {
    const fixture = createQuadFixture({ armLengthMm: 760, assetUnits: 'm' })
    const result = validateDesign(
      { document: fixture.document, revision: fixture.document.revision },
      {
        context: { currentRevision: fixture.document.revision + 1, metrics: fixture.metrics },
        checks: ['disc_gap'],
        generatedAt: new Date(NOW).toISOString()
      }
    )
    const ruleIds = new Set(result.report.results.map((item) => item.ruleId))
    expect(ruleIds.has('CHK-DISC-01')).toBe(true)
    expect(ruleIds.has('CHK-UNIT-01')).toBe(false)
    expect(ruleIds.has('CHK-VER-00')).toBe(true)
  })
})
