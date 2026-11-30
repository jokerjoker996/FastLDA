import { describe, expect, it } from 'vitest'
import { buildGlb, writeBinaryStl } from '@fastlda/io'
import type { DocumentLike } from '@fastlda/ui'
import { analyzeAttachments, type IncomingAttachmentLike } from '../../apps/desktop/src/renderer/src/bridge/attachments'
import { loadCad } from '../../apps/desktop/src/renderer/src/bridge/cad-loader'

const document: DocumentLike = {
  schema: 'fastlda.document/v1', revision: 3, documentId: 'doc_test', meta: { name: '测试设计' },
  components: {}, rootOrder: [], relations: {}, links: {}, airfoils: {},
}
function input(name: string, kind: string, text?: string, bytes?: Uint8Array): IncomingAttachmentLike {
  return {
    id: `att_${name}`, name, extension: name.split('.').pop() ?? '', kind,
    bytes: bytes?.byteLength ?? new TextEncoder().encode(text ?? '').byteLength,
    sha256: 'a'.repeat(64), ...(text !== undefined ? { text } : {}),
    ...(bytes ? { dataBase64: Buffer.from(bytes).toString('base64') } : {}), note: '',
  }
}

describe('Copilot 附件 · AAA 语义导入', () => {
  it('AAA: Selig 翼型被规范化并生成可审查的 airfoil.register 命令', async () => {
    // Arrange
    const selig = 'demo\n1 0\n0.5 0.05\n0 0\n0.5 -0.05\n1 0\n'
    // Act
    const [attachment] = await analyzeAttachments([input('demo.dat', 'airfoil', selig)], document)
    // Assert
    expect(attachment?.status).toBe('warning') // 点数稀疏必须显式告警
    expect(attachment?.commands?.[0]?.type).toBe('airfoil.register')
    expect(attachment?.previewPoints?.length).toBeGreaterThan(5)
    expect(attachment?.context).toContain('最大厚度')
  })

  it('AAA: DXF 闭合轮廓生成截面翼面，而不是伪装成原始特征恢复', async () => {
    // Arrange
    const dxf = '0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n70\n1\n10\n0\n20\n0\n10\n1000\n20\n0\n10\n1000\n20\n200\n10\n0\n20\n200\n0\nENDSEC\n0\nEOF'
    // Act
    const [attachment] = await analyzeAttachments([input('wing.dxf', 'planar', dxf)], document)
    // Assert
    expect(attachment?.commands?.some(command => command.type === 'component.create')).toBe(true)
    expect(attachment?.commands?.[0]?.type).toBe('airfoil.register')
    expect(attachment?.warnings.join('\n')).toContain('不代表原 CAD')
    expect(attachment?.previewPoints?.length).toBeGreaterThan(2)
  })

  it('AAA: 真实二进制 STL 转为持久网格命令并保留单位告警', async () => {
    // Arrange
    const bytes = writeBinaryStl({ positions: [0, 0, 0, 100, 0, 0, 0, 100, 0], indices: [0, 1, 2] }).bytes
    // Act
    const [attachment] = await analyzeAttachments([input('part.stl', 'mesh', undefined, bytes)], document)
    const payload = attachment?.commands?.[0]?.payload
    // Assert
    expect(attachment?.commands?.[0]?.type).toBe('component.create')
    expect((payload?.mesh as { indices: number[] }).indices).toEqual([0, 1, 2])
    expect(attachment?.warnings[0]).toContain('不携带可靠单位')
  })

  it('AAA: 损坏网格只产生错误诊断，不产生可提交命令', async () => {
    // Arrange
    const corrupt = new Uint8Array([1, 2, 3, 4])
    // Act
    const [attachment] = await analyzeAttachments([input('broken.stl', 'mesh', undefined, corrupt)], document)
    // Assert
    expect(attachment?.status).toBe('error')
    expect(attachment?.commands).toBeUndefined()
    expect(attachment?.context).toContain('解析失败')
  })
})


describe('Copilot 附件 · 真实 GLB / STEP 文件级验证', () => {
  it('AAA: GLB 的米/Y-up 网格与节点变换被转回设计 mm/Z-up', async () => {
    // Arrange: 用真实 GLB 构建器生成二进制文件，而非伪造扩展名。
    const built = buildGlb({ nodes: [{
      name: 'triangle', positionMm: [100, 0, 0],
      meshes: [{ positions: [0, 0, 0, 100, 0, 0, 0, 100, 0], indices: [0, 1, 2] }],
    }] })
    // Act
    const [attachment] = await analyzeAttachments([input('scene.glb', 'mesh', undefined, built.bytes)], document)
    const mesh = attachment?.commands?.[0]?.payload.mesh as { positions: number[]; indices: number[] }
    // Assert
    expect(attachment?.status).toBe('warning')
    expect(mesh.indices).toEqual([0, 1, 2])
    const expected = [100, 0, 0, 200, 0, 0, 100, 100, 0]
    expect(mesh.positions).toHaveLength(expected.length)
    mesh.positions.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 4)) // GLB float32 的显式舍入容差
    expect(attachment?.warnings[0]).toContain('节点变换')
  })

  it('AAA: OCCT 真实导出 STEP 后，附件适配器能读回并生成网格级逆向命令', { timeout: 30_000 }, async () => {
    // Arrange
    const cad = await loadCad()
    const exported: unknown = cad.unwrap(cad.exportSTEP(cad.ellipsoid(20, 10, 5)))
    if (!(exported instanceof Blob)) throw new Error('STEP 测试导出未返回 Blob')
    const bytes = new Uint8Array(await exported.arrayBuffer())
    // Act
    const [attachment] = await analyzeAttachments([input('solid.step', 'cad', undefined, bytes)], document)
    // Assert
    expect(attachment?.status).toBe('warning')
    expect(attachment?.commands?.[0]?.type).toBe('component.create')
    expect(attachment?.warnings[0]).toContain('不恢复原始参数化特征')
    expect(attachment?.metrics.some(metric => metric.label === '三角形')).toBe(true)
  })
})
