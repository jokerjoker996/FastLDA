import { describe, expect, it } from 'vitest'
import { makeDocument } from './fixtures/fakeBus'
import { isolateSingleComponentFrames } from '../src/interaction/isolation'
import { composeTransform, transformFromFrame, transformPoint } from '../src/math/vec'
import { worldTransforms } from '../src/scene/sceneModel'

function hierarchy() {
  const document = makeDocument()
  document.components = {
    body: { id: 'body', type: 'body', name: '机身', parentId: null, order: 0, frame: { position: [100, 0, 40], rotationDeg: [0, 0, 0] }, params: {} },
    wing: { id: 'wing', type: 'wing', name: '主翼', parentId: 'body', order: 0, frame: { position: [60, 20, -10], rotationDeg: [0, 0, 10] }, params: {} },
    rotor: { id: 'rotor', type: 'rot', name: '旋翼', parentId: 'wing', order: 0, frame: { position: [0, 100, 20], rotationDeg: [0, 0, 0] }, params: {} },
  }
  document.rootOrder = ['body']
  return document
}

describe('单部件隔离编辑', () => {
  it('移动父部件时，未选子部件及其后代保持世界位置', () => {
    const document = hierarchy()
    const before = worldTransforms(document)
    const wingBefore = transformPoint(before.wing!, [0, 0, 0])
    const rotorBefore = transformPoint(before.rotor!, [0, 0, 0])
    const patches = isolateSingleComponentFrames(document, [{ componentId: 'body', frame: { position: [200, 50, 70] as [number, number, number], rotationDeg: [0, 0, 30] as [number, number, number] } }], 'component')
    expect(patches.map(patch => patch.componentId)).toEqual(['body', 'wing'])
    const newBody = transformFromFrame(patches[0]!.frame)
    const newWing = composeTransform(newBody, transformFromFrame(patches[1]!.frame))
    const newRotor = composeTransform(newWing, transformFromFrame(document.components.rotor!.frame))
    expect(transformPoint(newWing, [0, 0, 0])).toEqual(wingBefore.map(value => expect.closeTo(value, 3)))
    expect(transformPoint(newRotor, [0, 0, 0])).toEqual(rotorBefore.map(value => expect.closeTo(value, 3)))
  })

  it('整组模式只修改选中的父级，子级自然随动', () => {
    const document = hierarchy()
    const primary = { componentId: 'body', frame: { position: [200, 50, 70] as [number, number, number], rotationDeg: [0, 0, 30] as [number, number, number] } }
    expect(isolateSingleComponentFrames(document, [primary], 'assembly')).toEqual([primary])
  })
})
