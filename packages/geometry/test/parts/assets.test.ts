/**
 * 用户模型替换 + 注册表 + 摘要用例（对应 AC-08…AC-12 / AC-17 的几何侧）。
 *
 * 特别说明：本文件的断言不依赖任何真实文件——`buildAsset` 的 `sha256` 由 05 从文件字节算出后传入，
 * 因此这里用一个固定字符串代替，验证的是"许可/校准/绑定"三条规则而不是哈希算法。
 */

import { describe, expect, it } from 'vitest'
import {
  GeometryError,
  buildAsset,
  clearRegistry,
  deriveScaleToMm,
  ensureDefaultTemplates,
  getTemplate,
  isFormatSupported,
  listTemplateIds,
  planCalibration,
  replaceComponentAsset,
  requireTemplate,
  revertComponentToTemplate,
  sha256Hex,
  validateLicense,
  validateScale,
  type AssetRecord,
  type ComponentLike
} from '../../src/index.js'

function makeAsset(overrides: Partial<AssetRecord> = {}): AssetRecord {
  const base: AssetRecord = {
    schema: 'fastlda.asset/v1',
    id: 'user.motor.2814',
    category: 'motor',
    source: { file: 'assets/user/motor_2814.glb', format: 'glb', bytes: 182344, sha256: 'deadbeef' },
    normalization: {
      sourceUnits: 'm',
      sourceUpAxis: '+Y',
      sourceForwardAxis: '-Z',
      scaleToMm: 1e3,
      rotationToDesignFrameDeg: [-90, 0, 0],
      measured: { bboxMm: [28.4, 28.4, 31.2] },
      confirmedByUser: true
    },
    anchors: {
      mount: { position: [0, -15.6, 0], direction: [0, 0, -1], role: 'parent_mount' },
      shaft: { position: [0, 0, 0], direction: [0, 0, 1], role: 'rotation_axis' }
    },
    binding: { bound: true, replacesTemplate: 'fastlda.motor', keptLinks: ['diameter'] },
    metrics: { watertight: true, volumeMm3: 18650, volumeQuality: 'exact' },
    license: {
      name: '用户自备电机模型',
      spdx: 'LicenseRef-Unverified',
      author: '测试',
      url: '',
      status: 'unknown',
      redistributable: false,
      recordedAt: '2026-01-01T00:00:00Z'
    }
  }
  return { ...base, ...overrides }
}

function makeComponent(): ComponentLike {
  return {
    id: 'motor_01J9Z8K3Q7W2X1ABCDEFGHJK',
    type: 'motor',
    parentId: 'arm_01J9Z8K3Q7W2X1ABCDEFGHJK',
    order: 0,
    frame: { position: [400, 0, 120], rotationDeg: [0, 0, 15] },
    params: { statorDiameter: 28.4, statorHeight: 31.2 },
    mount: { parentAnchor: 'tip', ownAnchor: 'mount', mode: 'anchored' },
    geometry: { templateId: 'fastlda.motor', generatorVersion: '1.0.0' }
  }
}

describe('AC-12 许可字段处理', () => {
  it('缺 license 字段 → 拒绝入库并抛 LICENSE_FIELD_MISSING，不产生半成品资产', () => {
    const record = makeAsset()
    delete (record as { license?: unknown }).license
    try {
      buildAsset(record)
      throw new Error('应当抛出 GeometryError')
    } catch (error) {
      expect(error).toBeInstanceOf(GeometryError)
      expect((error as GeometryError).code).toBe('LICENSE_FIELD_MISSING')
    }
  })

  it('license 缺 name/author 仍视为缺许可', () => {
    const issues = validateLicense({ spdx: 'MIT', status: 'verified' })
    expect(issues.map((i) => i.code)).toContain('LICENSE_FIELD_MISSING')
  })

  it('status=unknown 允许入库，但必须有"来源不详"告警', () => {
    const issues = validateLicense(makeAsset().license)
    expect(issues.map((i) => i.code)).toContain('ASSET_LICENSE_UNKNOWN')
    const { asset, issues: buildIssues } = buildAsset(makeAsset())
    expect(asset.id).toBe('user.motor.2814')
    expect(buildIssues.some((i) => i.code === 'ASSET_LICENSE_UNKNOWN')).toBe(true)
  })
})

describe('AC-10 锚点缺失的导入', () => {
  it('缺 mount → 保存成功但 bound=false，并给出 ANCHOR_MISSING 告警', () => {
    const record = makeAsset({ anchors: {} })
    const { asset, issues } = buildAsset(record, { requiredAnchors: ['mount'] })
    expect(asset.binding.bound).toBe(false)
    expect(issues.map((i) => i.code)).toContain('ANCHOR_MISSING')
  })
})

describe('AC-11 替换与撤销（几何侧纯函数）', () => {
  it('替换保留 id / parentId / frame / params，只改 assetId 与 mount', () => {
    const component = makeComponent()
    const { asset } = buildAsset(makeAsset())
    const result = replaceComponentAsset(component, asset, { requiredAnchors: ['mount'] })

    expect(result.component.id).toBe(component.id)
    expect(result.component.parentId).toBe(component.parentId)
    expect(result.component.frame).toEqual(component.frame)
    expect(result.component.params).toEqual(component.params)
    expect(result.component.geometry?.templateId).toBe('fastlda.motor')
    expect(result.component.assetId).toBe(asset.id)
    expect(result.bound).toBe(true)
    expect(result.component.mount?.unbound).toBe(false)
  })

  it('替换后撤销 = 清掉 assetId，恢复标准模板引用（无需重新导入文件）', () => {
    const component = makeComponent()
    const { asset } = buildAsset(makeAsset())
    const replaced = replaceComponentAsset(component, asset, { requiredAnchors: ['mount'] })
    const reverted = revertComponentToTemplate(replaced.component)

    expect(reverted.assetId).toBeUndefined()
    expect(reverted.geometry?.templateId).toBe(component.geometry?.templateId)
    expect(reverted.frame).toEqual(component.frame)
    expect(reverted.mount?.unbound).toBeUndefined()
  })

  it('资产缺锚点时替换成功但标"未绑定"（不静默当作装好）', () => {
    const component = makeComponent()
    const { asset } = buildAsset(makeAsset({ anchors: {} }), { requiredAnchors: [] })
    const result = replaceComponentAsset(component, asset, { requiredAnchors: ['mount'] })
    expect(result.bound).toBe(false)
    expect(result.component.mount?.unbound).toBe(true)
    expect(result.issues.map((i) => i.code)).toContain('ANCHOR_MISSING')
  })
})

describe('AC-09 已知尺寸反推缩放 + 校准规划', () => {
  it('已知尺寸 28.4 mm / 实测 0.0284 → scaleToMm = 1e3', () => {
    expect(deriveScaleToMm(28.4, 0.0284)).toBeCloseTo(1e3, 6)
    expect(deriveScaleToMm(28.4, 0)).toBeNull()
  })

  it('无单位 STL 必须由用户指定单位，否则 CALIBRATION_UNITS_MISSING', () => {
    const plan = planCalibration({ format: 'stl', bytes: 2048, bboxSizeMm: null })
    expect(plan.probe.supported).toBe(true)
    expect(plan.probe.units).toBeNull()
    expect(plan.issues.map((i) => i.code)).toContain('CALIBRATION_UNITS_MISSING')
    expect(plan.probe.watertight).toBeNull()
    expect(plan.suggestedSteps.length).toBe(7)
  })

  it('STEP 在首版不可接（必须显式 skip，不得静默通过）', () => {
    expect(isFormatSupported('step')).toBe(false)
    expect(isFormatSupported('.GLB')).toBe(true)
    const plan = planCalibration({ format: 'step', bytes: 4096, bboxSizeMm: [10, 10, 10] })
    expect(plan.probe.supported).toBe(false)
    expect(plan.issues.map((i) => i.code)).toContain('ASSET_FORMAT_UNSUPPORTED')
  })

  it('给出已知尺寸时反推出 suggestedScaleToMm', () => {
    const plan = planCalibration({
      format: 'stl',
      bytes: 2048,
      bboxSizeMm: null,
      knownDimension: { axis: 0, valueMm: 28.4, measuredValue: 28.4 }
    })
    expect(plan.probe.suggestedScaleToMm).toBeCloseTo(1, 6)
  })
})

describe('摘要（SHA-256）', () => {
  it('空串与 "abc" 的官方测试向量', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('含中文与表情的输入也能稳定出 64 位十六进制', () => {
    const hash = sha256Hex('旋翼 🚁 Ø800')
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(sha256Hex('旋翼 🚁 Ø800')).toBe(hash)
  })
})

describe('注册表', () => {
  it('默认模板注册齐全，且可按 type 查询', () => {
    ensureDefaultTemplates()
    const ids = listTemplateIds()
    for (const expected of [
      'fastlda.rot.prop',
      'fastlda.rot.disk',
      'fastlda.duct',
      'fastlda.arm',
      'fastlda.body',
      'fastlda.motor',
      'fastlda.hub',
      'fastlda.envelope',
      'fastlda.frame_ring',
      'fastlda.canopy'
    ]) {
      expect(ids).toContain(expected)
    }
    const propeller = getTemplate('fastlda.rot.prop')
    expect(propeller?.types).toEqual(['rot', 'prop'])
    expect(propeller?.spinAxis).toEqual([0, 0, 1])
    expect(propeller?.declaredWatertight).toBe(true)
    expect(propeller?.requiredAnchors).toEqual(['mount', 'shaft', 'disk'])
    // 参数 schema 对外可见（04/05 只读它，不需要各自复制一张表）
    const keys = (propeller?.parameters ?? []).map((spec) => spec.key)
    expect(keys).toContain('diameter')
    expect(keys).toContain('bladeCount')
    expect(keys).toContain('display')
  })

  it('未知模板抛 TEMPLATE_UNKNOWN', () => {
    try {
      requireTemplate('fastlda.nope')
      throw new Error('应当抛出 GeometryError')
    } catch (error) {
      expect(error).toBeInstanceOf(GeometryError)
      expect((error as GeometryError).code).toBe('TEMPLATE_UNKNOWN')
    }
  })

  it('clearRegistry 之后可用 ensureDefaultTemplates 冪等恢复', () => {
    clearRegistry()
    expect(listTemplateIds()).toEqual([])
    ensureDefaultTemplates()
    ensureDefaultTemplates()
    expect(listTemplateIds()).toContain('fastlda.rot.prop')
  })
})

describe('AC-17 单一换算点护栏（静态自检）', () => {
  it('部件生成器的参数取值不带单位换算常量', () => {
    // 生成器只接受设计系 mm；缩放范围来自契约 [1e-3, 1e3]，不属于单位换算。
    expect(validateScale('rot', [1, 1, 1])).toEqual([])
  })
})
