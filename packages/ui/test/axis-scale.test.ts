import { describe, expect, it } from 'vitest'
import { scaleFramesOnAxis, semanticScalePatches } from '../src/interaction/scale'
import type { ComponentLike, ParamValue } from '../src/ports'

function component(type: string, params: Record<string, ParamValue>, assetId?: string): ComponentLike {
  return {
    id: `${type}_test`, type, name: type, parentId: null, order: 0,
    frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
    params, paramSources: {}, ...(assetId ? { assetId } : {}),
  }
}

describe('按轴与等比缩放', () => {
  it('机身普通拖动只改目标轴，Ctrl 同时改长宽高', () => {
    const target = { component: component('body', { length: 200, width: 80, height: 60 }) }
    expect(semanticScalePatches([target], 1.5, 'y').map(patch => [patch.param, patch.value])).toEqual([['width', 120]])
    expect(semanticScalePatches([target], 1.5, null).map(patch => [patch.param, patch.value])).toEqual([
      ['length', 300], ['width', 120], ['height', 90],
    ])
  })

  it('圆柱机臂沿轴向改变两端点，径向改变直径', () => {
    const target = { component: component('arm', { root: [10, 0, 0], tip: [110, 0, 0], diameter: 20 }) }
    expect(semanticScalePatches([target], 1.5, 'x')).toEqual([
      { componentId: 'arm_test', param: 'tip', value: [160, 0, 0] },
    ])
    expect(semanticScalePatches([target], 1.5, 'z')[0]?.value).toBe(30)
  })

  it('旋翼任一径向只修改共同直径，轴向只改桨毂高度', () => {
    const target = { component: component('rot', { diameter: 300, hubHeight: 40 }) }
    expect(semanticScalePatches([target], 2, 'x').map(patch => patch.param)).toEqual(['diameter'])
    expect(semanticScalePatches([target], 2, 'z').map(patch => [patch.param, patch.value])).toEqual([['hubHeight', 80]])
  })

  it('翼面弦向同时调整根梢弦长，展向只调整展长', () => {
    const target = { component: component('wing', { span: 1000, rootChord: 300, tipChord: 180 }) }
    expect(semanticScalePatches([target], 0.5, 'x').map(patch => [patch.param, patch.value])).toEqual([
      ['rootChord', 150], ['tipChord', 90],
    ])
    expect(semanticScalePatches([target], 0.5, 'y').map(patch => patch.param)).toEqual(['span'])
  })

  it('导入网格仅缩放目标轴，Ctrl 时三轴等比', () => {
    const target = { component: component('misc', {}, 'asset_test') }
    expect(scaleFramesOnAxis([target], 1.25, 'y')[0]?.frame.scale).toEqual([1, 1.25, 1])
    expect(scaleFramesOnAxis([target], 1.25, null)[0]?.frame.scale).toEqual([1.25, 1.25, 1.25])
  })
})
