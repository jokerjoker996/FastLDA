/**
 * 复合布局装配与校验用例（07 §6.5 / AC-05 / AC-07 / AC-08）。
 *
 * 覆盖常规固定翼（M01）、分布式动力（M02/M07）、升巡分离（M03）、倾转机翼（M10）、
 * 全倾转旋翼（M08）、鸭式三翼面（M15）、盒式翼（M14）、飞翼、双垂尾、T 尾。
 */

import { describe, expect, it } from 'vitest'
import {
  COMPOSITE_LAYOUT_PRESETS,
  compositeLayoutPreset,
  findComponent,
  propulsorComponents,
  summarizeCompositeLayout,
  wingComponents,
} from '../../src/fixedwing/layout'
import { validateCompositeLayout, validateTiltRule, hasCompositeErrors } from '../../src/fixedwing/validate'
import { DEFAULT_TILT_RULE } from '../../src/fixedwing/types'
import type { TiltRuleDraft } from '../../src/fixedwing/types'

const AIRFOIL_ID = 'afoil_test'

function layout(id: Parameters<typeof compositeLayoutPreset>[0]) {
  return compositeLayoutPreset(id, { airfoilId: AIRFOIL_ID })
}

describe('全部复合布局预设', () => {
  it('都能通过布局校验（无阻断错误）', () => {
    for (const id of COMPOSITE_LAYOUT_PRESETS) {
      const issues = validateCompositeLayout(layout(id))
      expect({ id, errors: issues.filter((issue) => issue.severity === 'error') }).toEqual({ id, errors: [] })
    }
  })

  it('部件 key 唯一、父级引用完整', () => {
    for (const id of COMPOSITE_LAYOUT_PRESETS) {
      const draft = layout(id)
      const keys = draft.components.map((component) => component.key)
      expect(new Set(keys).size).toBe(keys.length)
      for (const component of draft.components) {
        if (component.parentKey !== null) {
          expect(keys).toContain(component.parentKey)
        }
      }
    }
  })

  it('所有翼面都带 wingParams，且带 role（01 I14）', () => {
    for (const id of COMPOSITE_LAYOUT_PRESETS) {
      for (const wing of wingComponents(layout(id))) {
        expect(wing.wingParams).toBeDefined()
        expect(wing.role).toBeDefined()
      }
    }
  })
})

describe('常规固定翼（M01 式）', () => {
  it('机身 + 主翼 + 平尾 + 垂尾 + 前拉桨', () => {
    const draft = layout('conventional')
    expect(findComponent(draft, 'body_main')?.type).toBe('body')
    expect(findComponent(draft, 'wing_main')?.role).toBe('main_wing')
    expect(findComponent(draft, 'tail_h')?.role).toBe('h_tail')
    expect(findComponent(draft, 'tail_v')?.role).toBe('v_tail')
    expect(findComponent(draft, 'prop_nose')?.type).toBe('prop')
  })

  it('垂尾靠 frame.rotationDeg=[90,0,0] 把展向轴转到 +Z（无独立尾翼几何）', () => {
    const vTail = findComponent(layout('conventional'), 'tail_v')
    expect(vTail?.frame.rotationDeg).toEqual([90, 0, 0])
  })

  it('主翼与平尾由 YZ 镜像关系生成，不展开左右副本（01 D8）', () => {
    const draft = layout('conventional')
    const mirrors = draft.relations.filter((relation) => relation.kind === 'mirror')
    expect(mirrors.map((relation) => relation.memberKeys[0])).toContain('wing_main')
    expect(mirrors.map((relation) => relation.memberKeys[0])).toContain('tail_h')
    expect(mirrors.every((relation) => relation.rule.plane === 'yz')).toBe(true)
    // 不展开副本：只存在一片 wing_main
    expect(draft.components.filter((component) => component.key === 'wing_main')).toHaveLength(1)
  })

  it('几何量汇总为正且有免责声明', () => {
    const summary = summarizeCompositeLayout(layout('conventional'))
    expect(summary.wingCount).toBe(3)
    expect(summary.propellerCount).toBe(1)
    expect(summary.rotorCount).toBe(0)
    expect(summary.totalWingAreaGeometric).toBeGreaterThan(0)
    expect(summary.maxSpanGeometric).toBeGreaterThan(0)
    expect(summary.disclaimer).toContain('不用于气动')
  })
})

describe('分布式动力增翼与升巡分离', () => {
  it('动力单元用 mount{stationMm, chordFraction} 挂在机翼上，不是裸坐标', () => {
    const draft = layout('distributed_propulsion')
    const props = propulsorComponents(draft)
    expect(props).toHaveLength(4)
    for (const prop of props) {
      expect(prop.mount?.wingKey).toBe('wing_main')
      expect(prop.mount!.stationMm).toBeGreaterThan(0)
      expect(prop.mount!.stationMm).toBeLessThan(5600)
      // frame 由站位求出，落在机翼展向范围内
      expect(prop.frame.position[1]).toBeGreaterThan(0)
      expect(prop.frame.position[1]).toBeLessThan(5600)
    }
  })

  it('升巡分离：升力旋翼无倾转，尾推螺旋桨独立（AC-05）', () => {
    const draft = layout('lift_cruise')
    expect(draft.relations.some((relation) => relation.kind === 'tilt')).toBe(false)
    expect(draft.components.filter((component) => component.type === 'rot')).toHaveLength(2)
    expect(findComponent(draft, 'prop_pusher')?.type).toBe('prop')
    // 所有部件在同一棵树里（父级存在）
    expect(validateCompositeLayout(draft).filter((issue) => issue.severity === 'error')).toEqual([])
  })
})

describe('倾转机翼（M10 式）与全倾转旋翼（M08 式）', () => {
  it('倾转机翼：纯变换父级 + 机翼 + 螺旋桨，一条 tilt 关系（AC-04）', () => {
    const draft = layout('tilt_wing')
    const tilt = findComponent(draft, 'tilt_wing_main')
    expect(tilt?.type).toBe('tilt')
    expect(tilt?.wingParams).toBeUndefined()
    const relation = draft.relations.find((item) => item.kind === 'tilt')
    expect(relation).toBeDefined()
    expect(relation!.memberKeys).toContain('tilt_wing_main')
    expect(relation!.memberKeys).toContain('wing_main')
    expect(relation!.memberKeys).toContain('prop_tilt_1')
    const rule = relation!.rule as unknown as TiltRuleDraft
    expect(rule.tiltAxis).toEqual([0, 1, 0])
    expect(rule.states?.find((state) => state.name === 'cruise')?.deg).toBe(90)
    expect(validateTiltRule(rule)).toEqual([])
  })

  it('倾转机翼：成员全部挂在 tilt 父级链上（父级存在性由校验覆盖）', () => {
    const draft = layout('tilt_wing')
    expect(findComponent(draft, 'wing_main')?.parentKey).toBe('tilt_wing_main')
    expect(findComponent(draft, 'prop_tilt_1')?.parentKey).toBe('wing_main')
    expect(summarizeCompositeLayout(draft).tiltGroupCount).toBe(1)
  })

  it('全倾转旋翼：每个动力单元一条 tilt 关系，各带 tilt 父级', () => {
    const draft = layout('tilt_rotor')
    const relations = draft.relations.filter((relation) => relation.kind === 'tilt')
    expect(relations).toHaveLength(2)
    for (const relation of relations) {
      const rule = relation.rule as unknown as TiltRuleDraft
      expect(validateTiltRule(rule)).toEqual([])
      expect(relation.memberKeys.some((key) => findComponent(draft, key)?.type === 'tilt')).toBe(true)
    }
    expect(summarizeCompositeLayout(draft).rotorCount).toBe(2)
  })

  it('倾转角超出限位时校验失败（E_COMPOSITE_TILT_RANGE）', () => {
    const draft = layout('tilt_wing')
    const relation = draft.relations.find((item) => item.kind === 'tilt')!
    const rule = relation.rule as unknown as TiltRuleDraft
    const invalid: TiltRuleDraft = { ...rule, tiltAngleDeg: 120 }
    expect(validateTiltRule(invalid).some((issue) => issue.code === 'E_COMPOSITE_TILT_RANGE')).toBe(true)
    const badRange = validateTiltRule({ ...rule, minDeg: 90, maxDeg: 0 })
    expect(badRange.some((issue) => issue.code === 'E_COMPOSITE_TILT_RANGE')).toBe(true)
    expect(validateTiltRule({ ...DEFAULT_TILT_RULE, tiltAxis: [0, 0, 0] }).length).toBeGreaterThan(0)
  })
})

describe('其他复合构型', () => {
  it('鸭式三翼面：role=canard 与主翼共用同一套翼面几何（AC-07）', () => {
    const draft = layout('canard_triplane')
    expect(findComponent(draft, 'wing_canard')?.role).toBe('canard')
    expect(findComponent(draft, 'wing_main')?.role).toBe('main_wing')
    expect(findComponent(draft, 'tail_h')?.role).toBe('h_tail')
    const canard = findComponent(draft, 'wing_canard')!
    const main = findComponent(draft, 'wing_main')!
    expect(canard.wingParams?.wingMode).toBe(main.wingParams?.wingMode)
  })

  it('盒式翼：上下两片独立翼面 + 连接件（借 arm 类型）', () => {
    const draft = layout('box_wing')
    expect(findComponent(draft, 'wing_upper')?.type).toBe('wing')
    expect(findComponent(draft, 'wing_lower')?.type).toBe('wing')
    expect(draft.components.filter((component) => component.type === 'arm').length).toBeGreaterThan(0)
    expect(summarizeCompositeLayout(draft).wingCount).toBe(2)
  })

  it('飞翼：没有尾翼（无 h_tail/v_tail）', () => {
    const draft = layout('flying_wing')
    expect(draft.components.some((component) => component.role === 'h_tail')).toBe(false)
    expect(draft.components.some((component) => component.role === 'v_tail')).toBe(false)
    expect(summarizeCompositeLayout(draft).wingCount).toBe(1)
  })

  it('双垂尾：两片 v_tail，避开中线', () => {
    const draft = layout('twin_fin')
    const fins = draft.components.filter((component) => component.role === 'v_tail')
    expect(fins.length).toBe(2)
    expect(fins.every((fin) => fin.frame.rotationDeg[0] === 90)).toBe(true)
    expect(new Set(fins.map((fin) => fin.frame.position[1])).size).toBe(2)
  })

  it('T 尾：平尾抬到垂尾梢部（z 方向）', () => {
    const draft = layout('t_tail')
    const hTail = findComponent(draft, 'tail_h')!
    const vTail = findComponent(draft, 'tail_v')!
    expect(hTail.frame.position[2]).toBeGreaterThan(vTail.frame.position[2])
  })
})

describe('布局校验的负向用例', () => {
  it('父级缺失 → E_COMPOSITE_PARENT', () => {
    const draft = layout('conventional')
    draft.components[1] = { ...draft.components[1], parentKey: 'missing_parent' }
    expect(validateCompositeLayout(draft).some((issue) => issue.code === 'E_COMPOSITE_PARENT')).toBe(true)
  })

  it('key 重复 → E_COMPOSITE_DUPLICATE_KEY', () => {
    const draft = layout('conventional')
    draft.components.push({ ...draft.components[0] })
    expect(validateCompositeLayout(draft).some((issue) => issue.code === 'E_COMPOSITE_DUPLICATE_KEY')).toBe(true)
  })

  it('mount 指向不存在的翼面 → E_COMPOSITE_MOUNT', () => {
    const draft = layout('lift_cruise')
    const rotor = draft.components.find((component) => component.type === 'rot')!
    rotor.mount = { wingKey: 'no_such_wing', stationMm: 1000, chordFraction: 0.25 }
    expect(validateCompositeLayout(draft).some((issue) => issue.code === 'E_COMPOSITE_MOUNT')).toBe(true)
  })

  it('站位超出翼展 → 告警（不阻断）', () => {
    const draft = layout('distributed_propulsion')
    const prop = draft.components.find((component) => component.type === 'prop')!
    prop.mount = { ...prop.mount!, stationMm: 99999 }
    const issues = validateCompositeLayout(draft)
    expect(issues.some((issue) => issue.code === 'W_COMPOSITE_MOUNT_STATION')).toBe(true)
    expect(hasCompositeErrors(issues)).toBe(false)
  })

  it('非翼面部件带 wingParams → 告警', () => {
    const draft = layout('conventional')
    const body = findComponent(draft, 'body_main')!
    body.wingParams = findComponent(draft, 'wing_main')!.wingParams
    expect(validateCompositeLayout(draft).some((issue) => issue.code === 'W_COMPOSITE_ROLE_ON_NON_WING')).toBe(true)
  })

  it('role 出现在非翼面部件上 → 告警（01 I14）', () => {
    const draft = layout('conventional')
    const body = findComponent(draft, 'body_main')!
    body.role = 'main_wing'
    expect(validateCompositeLayout(draft).some((issue) => issue.code === 'W_COMPOSITE_ROLE_ON_NON_WING')).toBe(true)
  })

  it('垂尾 frame 不是 90° → 告警但不阻断', () => {
    const draft = layout('conventional')
    const vTail = findComponent(draft, 'tail_v')!
    vTail.frame = { position: vTail.frame.position, rotationDeg: [0, 0, 0] }
    const issues = validateCompositeLayout(draft)
    expect(issues.some((issue) => issue.code === 'W_COMPOSITE_VTAIL_FRAME')).toBe(true)
    expect(hasCompositeErrors(issues)).toBe(false)
  })

  it('倾转关系没有 tilt 父级 → 告警', () => {
    const draft = layout('tilt_wing')
    const relation = draft.relations.find((item) => item.kind === 'tilt')!
    relation.memberKeys = ['wing_main', 'prop_tilt_1']
    expect(validateCompositeLayout(draft).some((issue) => issue.code === 'W_COMPOSITE_TILT_NO_PARENT')).toBe(true)
  })
})
