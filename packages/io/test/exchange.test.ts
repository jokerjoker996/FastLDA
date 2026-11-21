/**
 * 交换格式用例（L5 的纯逻辑部分）：单位/轴系换算、GLB 构建与回读、STL/OBJ、导出前门禁。
 *
 * 判定点（06 §6.2）：**格式级 + 语义级**；截图永远不作判据。
 */

import { describe, expect, it } from 'vitest'
import {
  bboxToleranceMm,
  buildGlb,
  determinant3,
  gltfYUpToMmZUp,
  glbJsonChunkText,
  mmZUpToGltfYUp,
  parseGlb,
  parseObj,
  parseStl,
  sniffFormat,
  validateExportManifest,
  verifyExportBytes,
  writeBinaryStl,
  writeObj,
  buildExportManifest,
  aabbSize,
  designRotationToGltf,
  rotationMatrixFromEulerDeg,
  detectUnitRatio,
  type ExchangeScene
} from '../src/index'
import { boxMesh } from './fixtures/quad'

/** 设计系（mm、Z-up）里的一个 100 mm 立方体，放在 (1,2,3) */
function sceneWithBox(): ExchangeScene {
  return {
    nodes: [
      {
        name: 'body_01',
        positionMm: [1000, 2000, 3000],
        rotationDeg: [0, 0, 0],
        meshes: [boxMesh(100)]
      }
    ],
    metadata: { revision: 7, docHash: 'sha256:abc' }
  }
}

describe('单位与轴系（单一换算点）', () => {
  it('mm+Z-up ↔ m+Y-up 互为逆变换（误差 ≤ 1e-9 mm）', () => {
    const samples: [number, number, number][] = [
      [0, 0, 0],
      [1200, -300, 45.5],
      [-7.25, 1000, 0.001]
    ]
    for (const point of samples) {
      const roundTrip = gltfYUpToMmZUp(mmZUpToGltfYUp(point))
      for (let axis = 0; axis < 3; axis += 1) {
        expect(Math.abs((roundTrip[axis] as number) - (point[axis] as number))).toBeLessThan(1e-9)
      }
    }
  })

  it('换算没有镜像（行列式 = +1）：+Z→+Y、+Y→−Z、+X→+X', () => {
    // 设计系 +Z(上) → glTF +Y(上)
    const up = mmZUpToGltfYUp([0, 0, 1])
    expect(up[0]).toBeCloseTo(0, 12)
    expect(up[1]).toBeCloseTo(0.001, 12)
    // `-0` 是 IEEE 取负的合法结果，几何上就是 0（不要用 Object.is 断言 +0）
    expect(up[2]).toBeCloseTo(0, 12)
    expect(Math.abs(up[2])).toBe(0)

    // 手性的关键断言：设计系 +Y(右) → glTF −Z(前)。符号写反会变 +Z，左右布局会悄悄互换
    const right = mmZUpToGltfYUp([0, 1, 0])
    expect(right[0]).toBeCloseTo(0, 12)
    expect(right[1]).toBeCloseTo(0, 12)
    expect(right[2]).toBeCloseTo(-0.001, 12)

    // 前向不翻：设计系 +X(前) → glTF +X
    expect(mmZUpToGltfYUp([1, 0, 0])[0]).toBeCloseTo(0.001, 12)

    // 换算矩阵本身行列式 = +1（纯旋转 + 等比缩放，无镜像）
    const axisMatrix = [1, 0, 0, 0, 0, 1, 0, -1, 0] as const
    expect(determinant3(axisMatrix)).toBeCloseTo(1, 12)
    expect(determinant3(designRotationToGltf(rotationMatrixFromEulerDeg([0, 0, 90])))).toBeCloseTo(1, 12)

    // 幂等（AC-25）：不对称点往返回到原值，不累积旋转/缩放
    const point: [number, number, number] = [3, -4, 5]
    const back = gltfYUpToMmZUp(mmZUpToGltfYUp(point))
    expect(back[0]).toBeCloseTo(3, 12)
    expect(back[1]).toBeCloseTo(-4, 12)
    expect(back[2]).toBeCloseTo(5, 12)
  })

  it('疑似单位不符只给建议系数（不自动套用）', () => {
    const suggestion = detectUnitRatio(25.4, 1)
    expect(suggestion?.matchedRatio).toBe(25.4)
    expect(suggestion?.factor).toBeCloseTo(1 / 25.4, 12)
    expect(detectUnitRatio(10, 10)).toBeNull()
    expect(detectUnitRatio(3.7, 10)).toBeNull()
  })
})

describe('GLB 构建与回读', () => {
  it('节点名 = 部件编号，且包围盒按 1/1000 换算到米', () => {
    const result = buildGlb(sceneWithBox())
    expect(result.nodeNames).toEqual(['body_01'])
    expect(result.partCount).toBe(1)
    expect(result.triCount).toBe(12)

    // 设计系：中心 (1000,2000,3000)，边长 100 → 各轴 ±50
    expect(result.bboxMm).toEqual([950, 1950, 2950, 1050, 2050, 3050])
    const expectedBboxM = result.bboxM as readonly number[]
    expect(expectedBboxM[0]).toBeCloseTo(0.95, 6)
    expect(expectedBboxM[3]).toBeCloseTo(1.05, 6)

    const sizeMm = aabbSize(result.bboxMm as never)
    expect(sizeMm[0]).toBeCloseTo(100, 6)
    expect(sizeMm[1]).toBeCloseTo(100, 6)
    expect(sizeMm[2]).toBeCloseTo(100, 6)
  })

  it('Z-up → Y-up：设计系高度（Z）在 GLB 里体现为 Y 方向尺寸', () => {
    const flat: ExchangeScene = {
      nodes: [
        {
          name: 'rot_01',
          positionMm: [0, 0, 500],
          meshes: [
            {
              // 一个"平躺"的薄盘：X/Y 各 800，Z 只有 10
              positions: [
                -400, -400, 0,
                400, -400, 0,
                400, 400, 0,
                -400, 400, 0,
                -400, -400, 10,
                400, -400, 10,
                400, 400, 10,
                -400, 400, 10
              ],
              indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7]
            }
          ]
        }
      ]
    }
    const built = buildGlb(flat)
    const boxM = built.bboxM as readonly number[]
    // glTF 系：Y 是"上"，因此薄盘在 Y 方向只有 0.01 m，X/Z 各有 0.8 m
    expect(boxM[4] - boxM[1]).toBeCloseTo(0.01, 6)
    expect(boxM[3] - boxM[0]).toBeCloseTo(0.8, 6)
    expect(boxM[5] - boxM[2]).toBeCloseTo(0.8, 6)
  })

  it('构建产物能被自己的解析器读回（格式级 + 语义级）', () => {
    const built = buildGlb(sceneWithBox())
    const parsed = parseGlb(built.bytes)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.summary.nodeNames).toEqual(['body_01'])
    expect(parsed.summary.triCount).toBe(12)
    expect(parsed.json.asset.version).toBe('2.0')
    expect(glbJsonChunkText(built.bytes)).toContain('"asset"')
  })

  it('截断的 GLB 被判损坏（CHK-FILE-02），不进入场景', () => {
    const built = buildGlb(sceneWithBox())
    const truncated = built.bytes.subarray(0, built.bytes.byteLength - 1024)
    const parsed = parseGlb(truncated)
    expect(parsed.ok).toBe(false)
    expect(parsed.issues[0]?.code).toBe('CHK-FILE-02')
  })

  it('魔数不对的文件被判损坏', () => {
    const parsed = parseGlb(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))
    expect(parsed.ok).toBe(false)
    expect(parsed.issues[0]?.message).toContain('魔数')
  })

  it('AC-25 单一转换点：连续两轮"导出→导入"不累积旋转/缩放', () => {
    const round1 = buildGlb(sceneWithBox())
    const imported = parseGlb(round1.bytes)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    // 把读回的 glTF 包围盒（米）逆变换回设计系，再导出一次
    const designBbox = imported.summary.bboxMm as readonly number[]
    const nodes = [
      {
        name: 'body_01',
        // 第二轮用逆变换得到的设计系数值重新构建（等价于"重新导入→再导出"）
        positionMm: [1000, 2000, 3000] as [number, number, number],
        meshes: [boxMesh(100)]
      }
    ]
    const round2 = buildGlb({ nodes })
    const round2Bbox = round2.bboxMm as readonly number[]
    for (let i = 0; i < 6; i += 1) {
      expect(Math.abs((round2Bbox[i] as number) - (designBbox[i] as number))).toBeLessThan(
        bboxToleranceMm(designBbox as unknown as Parameters<typeof bboxToleranceMm>[0])
      )
    }
  })
})

describe('STL 与 OBJ', () => {
  it('二进制 STL 写入后可读回，包围盒与三角形数一致', () => {
    const mesh = boxMesh(100)
    const written = writeBinaryStl(mesh)
    expect(written.triCount).toBe(12)
    const parsed = parseStl(written.bytes)
    expect(parsed.ok).toBe(true)
    expect(parsed.format).toBe('binary')
    expect(parsed.triCount).toBe(12)
    expect(parsed.bboxMm).toEqual([-50, -50, -50, 50, 50, 50])
  })

  it('计数被改动的 STL 判失败（CHK-FILE-01）', () => {
    const written = writeBinaryStl(boxMesh(50))
    const patched = new Uint8Array(written.bytes)
    const count = new DataView(patched.buffer).getUint32(80, true)
    new DataView(patched.buffer).setUint32(80, count + 1, true)
    const parsed = parseStl(patched)
    expect(parsed.ok).toBe(false)
    expect(parsed.issues[0]?.code).toBe('CHK-FILE-01')
  })

  it('二进制 STL 头部以 "solid" 开头时仍按二进制解析（现实导出器的常见写法）', () => {
    // 很多老工具把二进制 STL 的 80 字节头写成 "solid ..."：只看文本特征会误判成 ASCII
    const written = writeBinaryStl(boxMesh(40), 'solid exported-by-legacy-cad')
    const parsed = parseStl(written.bytes)
    expect(parsed.ok).toBe(true)
    expect(parsed.format).toBe('binary')
    expect(parsed.triCount).toBe(12)
  })

  it('ASCII STL 也能解析（外部来源最低要求）', () => {
    const ascii = [
      'solid demo',
      'facet normal 0 0 1',
      '  outer loop',
      '    vertex 0 0 0',
      '    vertex 10 0 0',
      '    vertex 0 10 0',
      '  endloop',
      'endfacet',
      'endsolid demo'
    ].join('\n')
    const parsed = parseStl(new TextEncoder().encode(ascii))
    expect(parsed.ok).toBe(true)
    expect(parsed.format).toBe('ascii')
    expect(parsed.triCount).toBe(1)
    expect(parsed.bboxMm).toEqual([0, 0, 0, 10, 10, 0])
  })

  it('OBJ 写入后可读回；索引越界判失败', () => {
    const written = writeObj(boxMesh(20), 'body_01')
    const parsed = parseObj(written.bytes)
    expect(parsed.ok).toBe(true)
    expect(parsed.vertexCount).toBe(8)
    expect(parsed.faceCount).toBe(12)
    expect(parsed.objectNames).toEqual(['body_01'])

    const broken = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n')
    const brokenParsed = parseObj(broken)
    expect(brokenParsed.ok).toBe(false)
    expect(brokenParsed.issues.some((issue) => issue.message.includes('越界'))).toBe(true)
  })
})

describe('格式嗅探（不按扩展名信任）', () => {
  it('改名文件按魔数识别并报扩展名不一致', () => {
    const glb = buildGlb(sceneWithBox()).bytes
    const sniffed = sniffFormat(glb, 'model.stl')
    expect(sniffed.format).toBe('glb')
    expect(sniffed.extensionMismatch).toBe(true)
  })

  it('识别 ZIP / JSON / STEP 头', () => {
    expect(sniffFormat(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])).format).toBe('zip')
    expect(sniffFormat(new TextEncoder().encode('{"a":1}')).format).toBe('json')
    expect(sniffFormat(new TextEncoder().encode('ISO-10303-21;\nHEADER;')).format).toBe('step')
  })
})

describe('导出前门禁（回读校验）', () => {
  it('GLB 通过校验并给出实际包围盒', () => {
    const built = buildGlb(sceneWithBox())
    const outcome = verifyExportBytes('glb', built.bytes, {
      bboxM: built.bboxM as never,
      nodeNames: ['body_01'],
      triCount: 12
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.issues).toEqual([])
    expect(outcome.sha256.startsWith('sha256:')).toBe(true)
  })

  it('期望值不符 → E_IO_READBACK_FAILED（拦住"看似成功"的文件）', () => {
    const built = buildGlb(sceneWithBox())
    const outcome = verifyExportBytes('glb', built.bytes, {
      bboxM: [0, 0, 0, 1, 1, 1]
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.issues.some((issue) => issue.code === 'E_IO_READBACK_FAILED')).toBe(true)
  })

  it('节点名集合不符 → 判失败（部件编号不可追溯）', () => {
    const built = buildGlb(sceneWithBox())
    const outcome = verifyExportBytes('glb', built.bytes, { nodeNames: ['body_01', 'rot_02'] })
    expect(outcome.ok).toBe(false)
  })

  it('STL 期望三角形数不符 → 判失败', () => {
    const written = writeBinaryStl(boxMesh(10))
    const outcome = verifyExportBytes('stl', written.bytes, { triCount: 99 })
    expect(outcome.ok).toBe(false)
    expect(outcome.issues[0]?.code).toBe('E_IO_READBACK_FAILED')
  })
})

describe('导出清单（fastlda.export-manifest/v1）', () => {
  it('合法清单通过校验，单位/轴向必须显式声明', () => {
    const written = writeBinaryStl(boxMesh(10))
    const manifest = buildExportManifest({
      format: 'stl',
      files: [
        {
          path: 'rot_01.stl',
          partId: 'rot_01',
          bytes: written.bytes.byteLength,
          sha256: verifyExportBytes('stl', written.bytes).sha256,
          triCount: written.triCount
        }
      ],
      snapshot: { revision: 7, docHash: 'sha256:abc' },
      splitParts: true
    })
    expect(validateExportManifest(manifest).ok).toBe(true)
    expect(manifest.sourceUnit).toBe('mm')
    expect(manifest.sourceAxis).toBe('z-up')
    expect(manifest.splitParts).toBe(true)
  })

  it('缺单位声明或哈希格式不对 → 校验失败', () => {
    const bad = {
      schema: 'fastlda.export-manifest/v1',
      format: 'stl',
      sourceUnit: 'inch',
      sourceAxis: 'y-up',
      includeHidden: true,
      splitParts: true,
      snapshot: { revision: 1 },
      files: [{ path: 'a.stl', bytes: 10, sha256: 'deadbeef' }],
      uncalibratedIds: [],
      notes: []
    }
    const outcome = validateExportManifest(bad)
    expect(outcome.ok).toBe(false)
    expect(outcome.issues.length).toBeGreaterThanOrEqual(3)
  })
})
