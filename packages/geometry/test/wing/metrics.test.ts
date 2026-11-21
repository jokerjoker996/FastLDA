/**
 * 翼面几何量用例（07 §1.4 / AC-09：只有几何量，命名带 Geometric）。
 */

import { describe, expect, it } from 'vitest'
import { combineWingMetrics, computeWingMetrics, wingMeanAerodynamicChord, wingPlanformAreaHalf } from '../../src/wing/metrics'
import type { WingTemplateParams } from '../../src/wing/types'

const DEG = Math.PI / 180

function template(overrides: Partial<WingTemplateParams> = {}): WingTemplateParams {
  return {
    wingMode: 'template',
    span: 3000,
    rootChord: 800,
    tipChord: 800,
    sweepDeg: 0,
    dihedralDeg: 0,
    twistDeg: 0,
    incidenceDeg: 0,
    airfoilId: 'afoil_test',
    sweepLocation: 0.25,
    ...overrides,
  }
}

describe('平面面积与展长', () => {
  it('矩形翼：单侧面积 = span × chord', () => {
    expect(wingPlanformAreaHalf(template())).toBeCloseTo(3000 * 800, 6)
  })

  it('梯形翼单侧面积 = (c0 + c1)/2 × span', () => {
    expect(wingPlanformAreaHalf(template({ tipChord: 480 }))).toBeCloseTo(
      ((800 + 480) / 2) * 3000,
      6,
    )
  })

  it('镜像后总展长与总面积都加倍（不重复计数副本）', () => {
    const metrics = computeWingMetrics(template({ tipChord: 480 }), { mirrored: true })
    expect(metrics.spanGeometric).toBeCloseTo(6000, 9)
    expect(metrics.planformAreaGeometric).toBeCloseTo(2 * ((800 + 480) / 2) * 3000, 6)
    expect(metrics.halfSpanGeometric).toBeCloseTo(3000, 9)
    expect(metrics.halfPlanformAreaGeometric).toBeCloseTo(((800 + 480) / 2) * 3000, 6)
  })

  it('symmetric 标记等价于 mirrored:true', () => {
    const mirrored = computeWingMetrics(template({ symmetric: true }))
    const flagged = computeWingMetrics(template(), { mirrored: true })
    expect(mirrored.spanGeometric).toBeCloseTo(flagged.spanGeometric, 9)
  })
})

describe('展弦比、平均弦与 MAC', () => {
  it('矩形翼：AR = span/chord、平均弦 = MAC = chord', () => {
    const metrics = computeWingMetrics(template())
    expect(metrics.aspectRatioGeometric).toBeCloseTo(3000 / 800, 9)
    expect(metrics.meanChordGeometric).toBeCloseTo(800, 6)
    expect(metrics.macGeometric).toBeCloseTo(800, 6)
    expect(metrics.macStationGeometric).toBeCloseTo(1500, 6)
    expect(metrics.taperRatioGeometric).toBeCloseTo(1, 9)
  })

  it('梯形翼 MAC 与闭式解一致：(2/3)·c0·(1+λ+λ²)/(1+λ)', () => {
    const lambda = 0.6
    const expectedMac = (2 / 3) * 800 * ((1 + lambda + lambda * lambda) / (1 + lambda))
    const metrics = computeWingMetrics(template({ tipChord: 800 * lambda }), { mirrored: true })
    expect(metrics.macGeometric).toBeCloseTo(expectedMac, 4)
    expect(metrics.aspectRatioGeometric).toBeCloseTo(6000 ** 2 / (2 * ((800 + 480) / 2) * 3000), 6)
    expect(metrics.taperRatioGeometric).toBeCloseTo(lambda, 9)
  })

  it('MAC 站位落在 0–span 之内', () => {
    const mac = wingMeanAerodynamicChord(template({ tipChord: 480 }))
    expect(mac.stationMm).toBeGreaterThan(0)
    expect(mac.stationMm).toBeLessThan(3000)
  })
})

describe('后掠、上反与扭转的几何量', () => {
  it('1/4 弦后掠 25° 被如实报出', () => {
    const metrics = computeWingMetrics(template({ sweepDeg: 25 }))
    expect(metrics.sweepQuarterChordDeg).toBeCloseTo(25, 6)
  })

  it('前掠为负值', () => {
    const metrics = computeWingMetrics(template({ sweepDeg: -20 }))
    expect(metrics.sweepQuarterChordDeg).toBeCloseTo(-20, 6)
  })

  it('累计上反如实报出；展开展长大于投影展长', () => {
    const metrics = computeWingMetrics(template({ dihedralDeg: 5 }))
    expect(metrics.dihedralCumulativeDeg).toBeCloseTo(5, 6)
    expect(metrics.developedSpanGeometric).toBeGreaterThan(metrics.projectedSpanGeometric)
    expect(metrics.developedSpanGeometric).toBeCloseTo(3000 / Math.cos(5 * DEG), 4)
  })

  it('梢部扭转与安装角是两个独立字段（禁止混写）', () => {
    const metrics = computeWingMetrics(template({ twistDeg: -2, incidenceDeg: 1.5 }))
    expect(metrics.tipTwistDeg).toBeCloseTo(-2, 9)
    expect(metrics.incidenceDeg).toBeCloseTo(1.5, 9)
  })
})

describe('命名与边界约束（AC-09）', () => {
  it('几何量字段名带 Geometric 后缀，且带免责声明', () => {
    const metrics = computeWingMetrics(template())
    expect(Object.keys(metrics)).toContain('aspectRatioGeometric')
    expect(Object.keys(metrics)).toContain('macGeometric')
    expect(metrics.disclaimer).toContain('不用于气动')
    expect(metrics.note).toContain('几何量')
    // 不允许出现气动承诺字样
    const serialized = JSON.stringify(metrics)
    for (const forbidden of ['升阻比', '最优', '可飞', '失速']) {
      expect(serialized.includes(forbidden)).toBe(false)
    }
  })

  it('多翼面汇总按面积加权，镜像不重复计数', () => {
    const summary = combineWingMetrics([
      { params: template({ tipChord: 480 }), options: { mirrored: true } },
      { params: template({ span: 1200, rootChord: 420, tipChord: 260 }), options: { mirrored: true } },
    ])
    expect(summary.wingCount).toBe(2)
    expect(summary.maxSpanGeometric).toBeCloseTo(6000, 6)
    expect(summary.totalPlanformAreaGeometric).toBeCloseTo(
      2 * ((800 + 480) / 2) * 3000 + 2 * ((420 + 260) / 2) * 1200,
      6,
    )
    expect(summary.weightedMacGeometric).toBeGreaterThan(0)
  })

  it('空/退化输入不产生 NaN', () => {
    const metrics = computeWingMetrics({
      wingMode: 'sections',
      airfoilId: 'afoil_test',
      incidenceDeg: 0,
      sections: [
        { sid: 'a', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
        { sid: 'b', stationSpan: 0, chord: 800, leOffset: [0, 0, 0], twistDeg: 0 },
      ],
    })
    expect(Number.isFinite(metrics.aspectRatioGeometric)).toBe(true)
    expect(Number.isFinite(metrics.macGeometric)).toBe(true)
  })
})
