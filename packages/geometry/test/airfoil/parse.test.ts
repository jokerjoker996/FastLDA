/**
 * 翼型文件解析用例（07 §2.2 的健壮性表逐条落地）。
 * 夹具全部是本文件内联文本，**不依赖网络与本地文件**（06 §6.2 测试红线）。
 */

import { describe, expect, it } from 'vitest'
import {
  looksLikeLednicer,
  parseAirfoilFile,
  parseLednicerPoints,
  parseSeligPoints,
} from '../../src/airfoil/parse'

/** 标准 Selig 点序：后缘 → 前缘 → 后缘。 */
const DIAMOND_UPPER: [number, number][] = [
  [0, 0],
  [0.1, 0.05],
  [0.3, 0.06],
  [0.6, 0.04],
  [1, 0],
]
const DIAMOND_LOWER: [number, number][] = [
  [0, 0],
  [0.1, -0.04],
  [0.3, -0.05],
  [0.6, -0.03],
  [1, 0],
]

/** 组装 Selig 文本（TE→LE→TE）。 */
function seligText(
  upper: [number, number][],
  lower: [number, number][],
  header = 'TEST AIRFOIL',
): string {
  const lines: string[] = [header]
  for (let index = upper.length - 1; index >= 0; index -= 1) {
    lines.push(`${upper[index][0]} ${upper[index][1]}`)
  }
  for (let index = 1; index < lower.length; index += 1) {
    lines.push(`${lower[index][0]} ${lower[index][1]}`)
  }
  return lines.join('\n')
}

describe('Selig 解析', () => {
  it('按"前缘 = 最小 x"拆出上下表面，并统一为前缘→后缘', () => {
    const parsed = parseSeligPoints(seligText(DIAMOND_UPPER, DIAMOND_LOWER))
    expect(parsed.upper).toHaveLength(5)
    expect(parsed.lower).toHaveLength(5)
    expect(parsed.upper.map((point) => point[0])).toEqual([0, 0.1, 0.3, 0.6, 1])
    expect(parsed.lower.map((point) => point[0])).toEqual([0, 0.1, 0.3, 0.6, 1])
    expect(parsed.upper[2][1]).toBeCloseTo(0.06, 10)
    expect(parsed.lower[2][1]).toBeCloseTo(-0.05, 10)
    expect(parsed.skippedLines).toBe(1) // 名称行
  })

  it('注释行、制表符、CRLF 都能跳过并计数', () => {
    const text = [
      '# 这是一行注释',
      'TEST AIRFOIL',
      '',
      '1.0000\t0.0000',
      '0.6000\t0.0400',
      '# 中间注释',
      '0.3000\t0.0600',
      '0.1000\t0.0500',
      '0.0000\t0.0000',
      '0.1000\t-0.0400',
      '0.3000\t-0.0500',
      '0.6000\t-0.0300',
      '1.0000\t0.0000',
    ].join('\r\n')
    const result = parseAirfoilFile(text, { filename: 'demo.txt' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.origin?.format).toBe('selig')
    expect(result.origin?.skippedLines).toBe(3) // 2 条注释 + 1 行名称
    expect(result.geometry?.upper).toHaveLength(5)
    expect(result.issues.some((issue) => issue.code === 'W_AIRFOIL_SKIPPED_LINES')).toBe(true)
  })

  it('非单位弦坐标自动归一化并记录', () => {
    const upper = DIAMOND_UPPER.map(([x, y]) => [x * 100, y * 100] as [number, number])
    const lower = DIAMOND_LOWER.map(([x, y]) => [x * 100, y * 100] as [number, number])
    const result = parseAirfoilFile(seligText(upper, lower), { filename: 'percent.dat' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.origin?.normalized).toBe(true)
    expect(result.geometry?.upper[2][0]).toBeCloseTo(0.3, 6)
    expect(result.geometry?.upper[2][1]).toBeCloseTo(0.06, 6)
    expect(result.issues.some((issue) => issue.code === 'W_AIRFOIL_NORMALIZED')).toBe(true)
  })

  it('后缘未闭合：按中点闭合 + 记录间隙 + 告警', () => {
    const upper = DIAMOND_UPPER.map(([x, y], index) =>
      index === DIAMOND_UPPER.length - 1 ? ([1, 0.01] as [number, number]) : ([x, y] as [number, number]),
    )
    const lower = DIAMOND_LOWER.map(([x, y], index) =>
      index === DIAMOND_LOWER.length - 1 ? ([1, -0.01] as [number, number]) : ([x, y] as [number, number]),
    )
    const result = parseAirfoilFile(seligText(upper, lower), { filename: 'gap.dat' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.origin?.teClosedBy).toBe('midpoint')
    const geometry = result.geometry!
    expect(geometry.upper[geometry.upper.length - 1][1]).toBeCloseTo(
      geometry.lower[geometry.lower.length - 1][1],
      10,
    )
    expect(result.issues.some((issue) => issue.code === 'W_AIRFOIL_TE_GAP')).toBe(true)
  })

  it('点数不足（< 5）被拒绝并给出原因', () => {
    const text = ['NAME', '1 0', '0.5 0.05', '0 0', '1 0'].join('\n')
    const result = parseAirfoilFile(text, { filename: 'tiny.dat' })
    expect(result.ok).toBe(false)
    expect(result.issues[0].code).toBe('E_AIRFOIL_TOO_FEW_POINTS')
    expect(result.error?.code).toBe('E_AIRFOIL_TOO_FEW_POINTS')
  })

  it('多段翼型/点序大回退被判为 E_AIRFOIL_MULTI_ELEMENT', () => {
    // 前缘在 x=0 处；下表面出现 0.6 → 0.3 的大回退（> 2% 弦长）
    const text = [
      'FLAPPED',
      '1.0 0.0',
      '0.8 0.03',
      '0.5 0.05',
      '0.0 0.0',
      '0.2 -0.05',
      '0.6 -0.03',
      '0.3 -0.06',
      '1.0 0.0',
    ].join('\n')
    const result = parseAirfoilFile(text, { filename: 'flapped.dat' })
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => issue.code === 'E_AIRFOIL_MULTI_ELEMENT')).toBe(true)
  })

  it('空文件与乱码给出 E_AIRFOIL_FORMAT，且不抛异常', () => {
    expect(parseAirfoilFile('').ok).toBe(false)
    expect(parseAirfoilFile('   \n\n').ok).toBe(false)
    const garbage = parseAirfoilFile('hello world\nfoo bar\n', { filename: 'x.dat' })
    expect(garbage.ok).toBe(false)
    expect(garbage.error?.code).toBe('E_AIRFOIL_FORMAT')
  })

  it('名称优先用文件名，不读文件内名称（07 §2.2 健壮性表）', () => {
    const result = parseAirfoilFile(seligText(DIAMOND_UPPER, DIAMOND_LOWER, 'NOISE LINE FROM TOOL'), {
      filename: 'S1223.dat',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.geometry?.name).toBe('S1223')
  })
})

describe('Lednicer 解析', () => {
  const lednicer = [
    'MY LEDNICER',
    '7 7',
    '',
    '0.0 0.0',
    '0.1 0.05',
    '0.3 0.06',
    '0.6 0.04',
    '0.8 0.02',
    '0.9 0.01',
    '1.0 0.0',
    '',
    '0.0 0.0',
    '0.1 -0.04',
    '0.3 -0.05',
    '0.6 -0.03',
    '0.8 -0.02',
    '0.9 -0.01',
    '1.0 0.0',
  ].join('\n')

  it('按计数块读取上下表面', () => {
    const parsed = parseLednicerPoints(lednicer)
    expect(parsed.upper).toHaveLength(7)
    expect(parsed.lower).toHaveLength(7)
    expect(parsed.declaredName).toBe('MY LEDNICER')
  })

  it('Selig 判定失败后自动退化到 Lednicer', () => {
    const result = parseAirfoilFile(lednicer, { filename: 'led.dat' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.origin?.format).toBe('lednicer')
    expect(result.geometry?.upper).toHaveLength(7)
  })

  it('格式判别用结构判据：整数计数行 + 点数足够才算 Lednicer', () => {
    expect(looksLikeLednicer(lednicer)).toBe(true)

    // 百分比坐标的 Selig：第二行是 (100, 0)，不是计数行
    const percentUpper = DIAMOND_UPPER.map(([x, y]) => [x * 100, y * 100] as [number, number])
    const percentLower = DIAMOND_LOWER.map(([x, y]) => [x * 100, y * 100] as [number, number])
    expect(looksLikeLednicer(seligText(percentUpper, percentLower))).toBe(false)

    // 计数行"看起来像"（60 4 都是整数且 ≥ 2.5），但后面的点数撑不住声明 → 仍不是 Lednicer
    const fakeCounters = ['FAKE', '60 4', ...Array.from({ length: 8 }, (_v, i) => `${i} 0`)].join('\n')
    expect(looksLikeLednicer(fakeCounters)).toBe(false)
  })
})

describe('OpenVSP 专有格式解析', () => {
  it('AIRFOIL FILE 头 + 对称标志 + 点数', () => {
    const text = [
      'AIRFOIL FILE',
      'VSP TEST',
      '0 5 5',
      '0.0 0.0',
      '0.1 0.05',
      '0.3 0.06',
      '0.6 0.04',
      '1.0 0.0',
      '0.0 0.0',
      '0.1 -0.04',
      '0.3 -0.05',
      '0.6 -0.03',
      '1.0 0.0',
    ].join('\n')
    const result = parseAirfoilFile(text, { filename: 'vsp.af' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.origin?.format).toBe('vsp')
    expect(result.geometry?.upper).toHaveLength(5)
    expect(result.geometry?.lower).toHaveLength(5)
  })
})
