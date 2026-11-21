import { describe, expect, it } from 'vitest'
import type { Component, FastLDADocument, Vec3 } from '@fastlda/contracts'
import { createHarness, createQuadHarness } from './helpers.js'

function quadWorldPosition(document: FastLDADocument, component: Component): Vec3 {
  let position = [...component.frame.position] as Vec3
  let current = component
  let guard = 0
  while (current.parentId && guard < 32) {
    const parent = document.components[current.parentId]
    if (!parent) break
    const angle = parent.frame.rotationDeg[2] * Math.PI / 180
    const x = Math.cos(angle) * position[0] - Math.sin(angle) * position[1]
    const y = Math.sin(angle) * position[0] + Math.cos(angle) * position[1]
    position = [x + parent.frame.position[0], y + parent.frame.position[1], position[2] + parent.frame.position[2]]
    current = parent
    guard += 1
  }
  return position
}

describe('单部件操作', () => {
  it('一个旋翼即可镜像，副本位置与旋向正确，一次撤销回退', () => {
    const harness = createQuadHarness()
    const source = Object.values(harness.document().components).find(component => component.type === 'rot')
    expect(source).toBeDefined()
    if (!source) return
    const result = harness.commit([{ type: 'component.mirror', payload: { componentId: source.id, plane: 'yz', linkPolicy: 'independent' } }])
    expect(result.ok).toBe(true)
    const copy = Object.values(harness.document().components).find(component => component.id !== source.id && component.type === 'rot' && component.name === source.name)
    expect(copy).toBeDefined()
    if (copy) expect(quadWorldPosition(harness.document(), copy)[0]).toBeCloseTo(-quadWorldPosition(harness.document(), source)[0], 6)
    expect(copy?.params['spinDir']).not.toBe(source.params['spinDir'])
    expect(Object.values(harness.document().relations).some(relation => relation.kind === 'mirror' && relation.memberIds.includes(source.id))).toBe(true)
    harness.bus.undo()
    expect(Object.keys(harness.document().components)).toHaveLength(9)
  })

  it('子部件关于 XZ 世界平面镜像到整机另一侧', () => {
    const harness = createQuadHarness()
    const source = Object.values(harness.document().components).find(component => component.type === 'rot')
    if (!source) throw new Error('缺少旋翼')
    const sourceY = quadWorldPosition(harness.document(), source)[1]
    expect(sourceY).toBeGreaterThan(0)
    const result = harness.commit([{ type: 'component.mirror', payload: { componentId: source.id, plane: 'xz', origin: [0, 0, 0], linkPolicy: 'independent' } }])
    expect(result.ok).toBe(true)
    const copyId = result.created?.[`${source.id}:copy`]
    const copy = copyId ? harness.document().components[copyId] : undefined
    expect(copy).toBeDefined()
    if (copy) expect(quadWorldPosition(harness.document(), copy)[1]).toBeCloseTo(-sourceY, 6)
  })

  it('一个机臂可创建四成员环形阵列', () => {
    const harness = createQuadHarness()
    const source = Object.values(harness.document().components).find(component => component.type === 'arm')
    if (!source) throw new Error('缺少机臂')
    const result = harness.commit([{ type: 'component.array', payload: { componentId: source.id, count: 4, axis: 'z', center: [0, 0, 40], radiusMm: 400, rotateMembers: true } }])
    expect(result.ok).toBe(true)
    const relation = Object.values(harness.document().relations).find(item => item.kind === 'array')
    expect(relation?.memberIds).toHaveLength(4)
    // 每个机臂连同自己的旋翼一起复制：3 个副本共新增 6 个部件。
    expect(Object.keys(harness.document().components)).toHaveLength(15)
    harness.bus.undo()
    expect(Object.keys(harness.document().components)).toHaveLength(9)
  })

  it('一个旋翼可创建共轴副本，并交替旋向', () => {
    const harness = createQuadHarness()
    const source = Object.values(harness.document().components).find(component => component.type === 'rot')
    if (!source) throw new Error('缺少旋翼')
    const result = harness.commit([{ type: 'component.coaxial', payload: { componentId: source.id, spacingMm: 120, alternateSpin: true } }])
    expect(result.ok).toBe(true)
    const copyId = result.created?.[`${source.id}:copy`]
    const copy = copyId ? harness.document().components[copyId] : undefined
    expect(copy?.frame.position[2]).toBe(source.frame.position[2] + 120)
    expect(copy?.params['spinDir']).not.toBe(source.params['spinDir'])
    harness.bus.undo()
    expect(Object.keys(harness.document().components)).toHaveLength(9)
  })

  it('机身作为通用单部件镜像，不隐式复制整个子树', () => {
    const harness = createQuadHarness()
    const body = Object.values(harness.document().components).find(component => component.type === 'body')
    if (!body) throw new Error('缺少机身')
    const result = harness.commit([{ type: 'component.mirror', payload: { componentId: body.id, plane: 'xy', origin: [0, 0, 0], linkPolicy: 'independent' } }])
    expect(result.ok).toBe(true)
    const copyId = result.created?.[`${body.id}:copy`]
    const copy = copyId ? harness.document().components[copyId] : undefined
    expect(copy?.type).toBe('body')
    expect(copy?.mirrorPlane).toBe('xy')
    expect(copy?.frame.position[2]).toBeCloseTo(-body.frame.position[2], 6)
    expect(Object.keys(harness.document().components)).toHaveLength(10)
  })

  it('机翼也保存局部几何镜像，而非旋翼专用逻辑', () => {
    const harness = createHarness()
    harness.commit([{ type: 'doc.init_from_template', payload: { templateId: 'fixed_wing_v1' } }])
    const wing = Object.values(harness.document().components).find(component => component.type === 'wing')
    if (!wing) throw new Error('缺少机翼')
    const result = harness.commit([{ type: 'component.mirror', payload: { componentId: wing.id, plane: 'xz', origin: [0, 0, 0], linkPolicy: 'independent' } }])
    expect(result.ok).toBe(true)
    const copyId = result.created?.[`${wing.id}:copy`]
    expect(copyId ? harness.document().components[copyId]?.type : undefined).toBe('wing')
    expect(copyId ? harness.document().components[copyId]?.mirrorPlane : undefined).toBe('xz')
  })
})
