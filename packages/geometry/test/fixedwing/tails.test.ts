/**
 * 尾翼配置用例（07 §6.5）。
 *
 * 关键口径：没有独立"尾翼几何"——平尾/垂尾/V 尾都是 `type:'wing'` + `role`，
 * 垂尾靠 `frame.rotationDeg=[90,0,0]`，双垂尾靠两片部件，V 尾靠上反 + 镜像。
 */

import { describe, expect, it } from 'vitest'
import {
  TAIL_CONFIGURATIONS,
  tailConfigurationDrafts,
  tailConfigurationLayout,
} from '../../src/fixedwing/tails'
import { validateCompositeLayout } from '../../src/fixedwing/validate'

const AIRFOIL_ID = 'afoil_test'

describe('全部尾翼配置', () => {
  it('都能通过布局校验（无阻断错误）', () => {
    for (const id of TAIL_CONFIGURATIONS) {
      const layout = tailConfigurationLayout(id, { airfoilId: AIRFOIL_ID })
      const errors = validateCompositeLayout(layout).filter((issue) => issue.severity === 'error')
      expect({ id, errors }).toEqual({ id, errors: [] })
    }
  })

  it('部件 key 唯一、父级指向机身', () => {
    for (const id of TAIL_CONFIGURATIONS) {
      const layout = tailConfigurationLayout(id, { airfoilId: AIRFOIL_ID })
      const keys = layout.components.map((component) => component.key)
      expect(new Set(keys).size).toBe(keys.length)
      for (const component of layout.components) {
        if (component.parentKey !== null) expect(component.parentKey).toBe('body_main')
      }
    }
  })
})

describe('常规尾翼', () => {
  it('一片平尾 + 一片垂尾；垂尾展向轴转到 +Z', () => {
    const result = tailConfigurationDrafts('conventional', { airfoilId: AIRFOIL_ID })
    expect(result.components).toHaveLength(2)
    const horizontal = result.components.find((component) => component.role === 'h_tail')!
    const vertical = result.components.find((component) => component.role === 'v_tail')!
    expect(horizontal.frame.rotationDeg).toEqual([0, 0, 0])
    expect(vertical.frame.rotationDeg).toEqual([90, 0, 0])
    expect(vertical.wingStyle?.airfoilInvert).toBe(true)
  })

  it('平尾由 YZ 镜像关系生成（不展开副本）', () => {
    const result = tailConfigurationDrafts('conventional', { airfoilId: AIRFOIL_ID })
    const mirrors = result.relations.filter((relation) => relation.kind === 'mirror')
    expect(mirrors.map((relation) => relation.memberKeys[0])).toEqual(['tail_h'])
    expect(mirrors[0].rule.plane).toBe('yz')
  })

  it('mirrored:false 时不生成镜像关系', () => {
    const result = tailConfigurationDrafts('conventional', { airfoilId: AIRFOIL_ID, mirrored: false })
    expect(result.relations).toHaveLength(0)
  })
})

describe('T 尾与双垂尾', () => {
  it('T 尾：平尾抬到垂尾梢部（z 差 = 垂尾高度）', () => {
    const result = tailConfigurationDrafts('t_tail', { airfoilId: AIRFOIL_ID, finSpanMm: 1500 })
    const horizontal = result.components.find((component) => component.role === 'h_tail')!
    const vertical = result.components.find((component) => component.role === 'v_tail')!
    expect(horizontal.frame.position[2]).toBeCloseTo(vertical.frame.position[2] + 1500, 6)
  })

  it('双垂尾：两片垂尾左右分开，均竖直安装', () => {
    const result = tailConfigurationDrafts('twin_fin', { airfoilId: AIRFOIL_ID })
    const fins = result.components.filter((component) => component.role === 'v_tail')
    expect(fins).toHaveLength(2)
    expect(fins.every((fin) => fin.frame.rotationDeg[0] === 90)).toBe(true)
    const ys = fins.map((fin) => fin.frame.position[1])
    expect(Math.sign(ys[0])).toBe(-Math.sign(ys[1]))
    expect(result.components.some((component) => component.role === 'h_tail')).toBe(true)
  })
})

describe('V 尾与无尾', () => {
  it('V 尾：一片上反翼面 + 镜像，不新增类型', () => {
    const result = tailConfigurationDrafts('v_tail', { airfoilId: AIRFOIL_ID, vTailDihedralDeg: 38 })
    expect(result.components).toHaveLength(1)
    const surface = result.components[0]
    expect(surface.type).toBe('wing')
    expect(surface.role).toBe('h_tail')
    expect(surface.wingParams?.wingMode).toBe('template')
    if (surface.wingParams?.wingMode === 'template') {
      expect(surface.wingParams.dihedralDeg).toBeCloseTo(38, 9)
    }
    expect(result.relations.map((relation) => relation.memberKeys[0])).toEqual(['tail_v'])
  })

  it('无尾（飞翼）：不生成尾翼部件，仍有说明', () => {
    const result = tailConfigurationDrafts('tailless', { airfoilId: AIRFOIL_ID })
    expect(result.components).toHaveLength(0)
    expect(result.relations).toHaveLength(0)
    expect(result.notes.join('')).toContain('无尾')
    const layout = tailConfigurationLayout('tailless', { airfoilId: AIRFOIL_ID })
    expect(layout.components).toHaveLength(1) // 只剩机身占位
    expect(layout.components[0].type).toBe('body')
  })

  it('垂尾高度可覆盖（finSpanMm 映射到 wing 半展长）', () => {
    const result = tailConfigurationDrafts('conventional', {
      airfoilId: AIRFOIL_ID,
      finSpanMm: 1600,
    })
    const vertical = result.components.find((component) => component.role === 'v_tail')!
    if (vertical.wingParams?.wingMode !== 'template') throw new Error('垂尾应为模板模式')
    expect(vertical.wingParams.span).toBeCloseTo(1600, 6)
  })

  it('未知配置抛错', () => {
    expect(() => tailConfigurationDrafts('nope' as never)).toThrow()
  })
})
