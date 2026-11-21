/**
 * 旋翼 / 螺旋桨用例（对应 02 §8 的 AC-01 / AC-02 / AC-03 / AC-06 的几何侧）。
 *
 * 断言全部落在"程序可判定"的量上：`tipPathRadius`、包围盒尺寸、`bodyCount`、锚点数值。
 */

import { describe, expect, it } from 'vitest'
import {
  ROTOR_PROP_TEMPLATE_ID,
  ROTOR_DISK_TEMPLATE_ID,
  generatePart,
  validatePart,
  measurePart
} from '../../src/index.js'
import {
  bladeStations,
  buildBladeMesh,
  chordRatioAt,
  pitchAngleDeg,
  thicknessRatioAt
} from '../../src/propeller/index.js'
import { isClosedManifold, meshSignedVolume } from '../../src/shared/mesh.js'

function bboxXSize(bbox: readonly number[]): number {
  return (bbox[3] ?? 0) - (bbox[0] ?? 0)
}

describe('AC-01 旋翼直径再生', () => {
  it('diameter 800 → 1200：包围盒增 400 mm（±0.5%），tipPathRadius=600，锚点不变', () => {
    const small = generatePart(ROTOR_PROP_TEMPLATE_ID, { diameter: 800, display: 'disk' })
    const large = generatePart(ROTOR_PROP_TEMPLATE_ID, { diameter: 1200, display: 'disk' })

    expect(small.tipPathRadius).toBe(400)
    expect(large.tipPathRadius).toBe(600)

    const delta = bboxXSize(large.bboxAabbMm) - bboxXSize(small.bboxAabbMm)
    expect(Math.abs(delta - 400)).toBeLessThan(400 * 0.005)

    // 锚点位置与方向不随直径改变
    expect(large.anchors['mount']?.position).toEqual(small.anchors['mount']?.position)
    expect(large.anchors['shaft']?.direction).toEqual(small.anchors['shaft']?.direction)
    expect(large.anchors['disk']?.position).toEqual(small.anchors['disk']?.position)
  })

  it('桨盘模板闭合：watertight=true 且 volumeQuality=exact', () => {
    const part = generatePart(ROTOR_DISK_TEMPLATE_ID, { diameter: 800 })
    expect(part.metrics.watertight).toBe(true)
    expect(part.metrics.volumeQuality).toBe('exact')
    expect(part.metrics.composite).toBe(false)
    expect(part.metrics.volumeMm3).toBeGreaterThan(0)
  })
})

describe('AC-02 叶片数再生', () => {
  it('bladeCount 2 → 3：body 数 3 → 4，tipPathRadius 与 disk 锚点不变', () => {
    const two = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', bladeCount: 2 })
    const three = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', bladeCount: 3 })

    expect(two.metrics.bodyCount).toBe(3)
    expect(three.metrics.bodyCount).toBe(4)
    expect(three.tipPathRadius).toBe(two.tipPathRadius)
    expect(three.anchors['disk']?.position).toEqual(two.anchors['disk']?.position)
    expect(three.anchors['disk']?.direction).toEqual(two.anchors['disk']?.direction)
    // 复合体：体积是各 body 之和（上界），必须这么声明
    expect(three.metrics.composite).toBe(true)
    expect(three.metrics.volumeQuality).toBe('sum-of-bodies')
  })

  it('二至六叶均按 360/N 分布，越界旧参数收敛到边界', () => {
    const six = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', bladeCount: 6 })
    expect(six.metrics.bodyCount).toBe(7)
    expect(six.derived['bladeCount']).toBe(6)
    expect(generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', bladeCount: 1 }).derived['bladeCount']).toBe(2)
    expect(generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', bladeCount: 8 }).derived['bladeCount']).toBe(6)
  })
})

describe('AC-03 桨盘/桨叶模式切换', () => {
  it('display disk → blades：anchors 完全不变，tipPathRadius 不变', () => {
    const disk = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'disk' })
    const blades = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades' })

    expect(blades.anchors).toEqual(disk.anchors)
    expect(blades.tipPathRadius).toBe(disk.tipPathRadius)
    // 轴向厚度允许变化并记录在 derived 里
    expect(blades.derived['display']).toBe('blades')
    expect(disk.derived['display']).toBe('disk')
  })
})

describe('旋向与转轴不变量', () => {
  it('spinAxis 与 anchors.shaft.direction 逐位相等（05 的 CHK-AXIS-01 前置条件）', () => {
    for (const spinDir of ['cw', 'ccw']) {
      const part = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', spinDir })
      expect(part.spinAxis).toEqual(part.anchors['shaft']?.direction)
      expect(part.spinAxis).toEqual([0, 0, 1])
    }
  })

  it('旋向只镜像桨叶：包围盒与体积量级不变', () => {
    const cw = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', spinDir: 'cw' })
    const ccw = generatePart(ROTOR_PROP_TEMPLATE_ID, { display: 'blades', spinDir: 'ccw' })
    expect(bboxXSize(cw.bboxAabbMm)).toBeCloseTo(bboxXSize(ccw.bboxAabbMm), 3)
    const cwVolume = cw.metrics.volumeMm3 ?? 0
    const ccwVolume = ccw.metrics.volumeMm3 ?? 0
    expect(Math.abs(cwVolume - ccwVolume) / ccwVolume).toBeLessThan(0.01)
  })
})

describe('桨叶分布与几何', () => {
  it('桨距角符合 atan(pitch / (2π r))', () => {
    expect(pitchAngleDeg(114.3, 400)).toBeCloseTo(2.604, 2)
    // 半径越大气动桨距角越小
    expect(pitchAngleDeg(114.3, 400)).toBeLessThan(pitchAngleDeg(114.3, 100))
  })

  it('站位半径严格递增，且从桨毂外缘到桨尖', () => {
    const stations = bladeStations({
      diameterMm: 800,
      hubDiameterMm: 60,
      pitchMm: 114.3,
      bladeShape: 'apc_like'
    })
    expect(stations.length).toBe(12)
    for (let i = 1; i < stations.length; i += 1) {
      expect((stations[i]?.radiusMm ?? 0) > (stations[i - 1]?.radiusMm ?? 0)).toBe(true)
    }
    expect(stations[stations.length - 1]?.radiusMm).toBeCloseTo(400, 6)
  })

  it('flat 是等弦等厚（外形族定义如此），tapered / apc_like 叶尖更薄', () => {
    // 'flat' 的语义就是"等弦等厚"（见 propeller 里 chordRatioAt / thicknessRatioAt 的注释）：
    // 它给出的是**常量**分布，因此这里断言相等而不是"更薄"。原来的断言把三档一律当成
    // "叶尖更薄"，与 flat 的定义冲突——是实现正确、测试写错，故修正断言而不是改实现。
    expect(chordRatioAt('flat', 1)).toBeCloseTo(chordRatioAt('flat', 0), 12)
    expect(thicknessRatioAt('flat', 1)).toBeCloseTo(thicknessRatioAt('flat', 0), 12)

    for (const shape of ['tapered', 'apc_like'] as const) {
      expect(chordRatioAt(shape, 0)).toBeGreaterThan(0)
      expect(chordRatioAt(shape, 1)).toBeGreaterThan(0)
      expect(thicknessRatioAt(shape, 1)).toBeLessThan(thicknessRatioAt(shape, 0))
    }

    // 三档在中段都必须给出正的弦长与厚度（不存在"零厚度"叶剖面的合法取值）
    for (const shape of ['flat', 'tapered', 'apc_like'] as const) {
      expect(chordRatioAt(shape, 0.5)).toBeGreaterThan(0)
      expect(thicknessRatioAt(shape, 0.5)).toBeGreaterThan(0)
    }
  })

  it('单支桨叶闭合且向外绕向（有向体积为正）', () => {
    const blade = buildBladeMesh({
      diameterMm: 800,
      hubDiameterMm: 60,
      pitchMm: 114.3,
      bladeShape: 'apc_like',
      lod: 'final',
      spinDir: 'ccw'
    })
    expect(isClosedManifold(blade)).toBe(true)
    expect(meshSignedVolume(blade)).toBeGreaterThan(0)
  })
})

describe('参数校验', () => {
  it('直径越界被夹紧并产生 PARAM_OUT_OF_RANGE 警告（不抛错）', () => {
    const issues = validatePart({ templateId: ROTOR_PROP_TEMPLATE_ID, params: { diameter: 999999 } })
    const codes = issues.map((i) => i.code)
    expect(codes).toContain('PARAM_OUT_OF_RANGE')
    const part = generatePart(ROTOR_PROP_TEMPLATE_ID, { diameter: 999999 })
    expect(part.tipPathRadius).toBe(1500)
  })

  it('未知参数键给出 PARAM_UNKNOWN 警告而不是静默写入', () => {
    const issues = validatePart({ templateId: ROTOR_PROP_TEMPLATE_ID, params: { nope: 1 } })
    expect(issues.map((i) => i.code)).toContain('PARAM_UNKNOWN')
  })
})

describe('measurePart', () => {
  it('不给 frame 时 bboxWorldAabbMm=null（不猜世界位置）', () => {
    const measure = measurePart(ROTOR_PROP_TEMPLATE_ID, undefined)
    expect(measure.bboxWorldAabbMm).toBeNull()
    expect(measure.bboxAabbMm[3]).toBeGreaterThan(0)
  })

  it('给 frame 时世界 AABB 随平移变化，局部 AABB 不变', () => {
    const local = measurePart(ROTOR_PROP_TEMPLATE_ID)
    const moved = measurePart(ROTOR_PROP_TEMPLATE_ID, { position: [1000, 0, 0], rotationDeg: [0, 0, 0] })
    expect(moved.bboxAabbMm).toEqual(local.bboxAabbMm)
    expect(moved.bboxWorldAabbMm?.[0]).toBeCloseTo((local.bboxAabbMm[0] ?? 0) + 1000, 3)
  })
})
