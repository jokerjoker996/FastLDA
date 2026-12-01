import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildScene, type DocumentLike } from '@fastlda/ui'
import {
  designTree,
  designTreeToDocument,
  normalizeDesignImportText,
  readProjectPackage,
  serializeDesignData,
} from '@fastlda/io'
import { handleOpenProject } from '../../apps/desktop/src/main/io/project-handlers'
import { createLogger } from '../../apps/desktop/src/main/public/logger'
import type { ProjectHandlerDeps } from '../../apps/desktop/src/main/io/project-handlers'

const fixture = join(process.cwd(), 'python-api/tests/fixtures/fixedwing.fastlda')
const deps: ProjectHandlerDeps = {
  paths: {} as ProjectHandlerDeps['paths'],
  logger: createLogger({ level: 'error' }),
  appVersion: '1.0.0-test',
}

async function projectTree(): Promise<{ text: string; original: ReturnType<typeof designTreeToDocument> }> {
  const project = readProjectPackage(new Uint8Array(await readFile(fixture)))
  if (!project.ok || !project.document) throw new Error('真实项目夹具读取失败')
  return { text: serializeDesignData(project.document, 'tree-json').text, original: project.document }
}

describe('设计树导入 · AAA', () => {
  it('AAA: 真实项目包导出树后重新打开，完整部件和几何全部恢复', async () => {
    // Arrange
    const { text, original } = await projectTree()
    const directory = await mkdtemp(join(tmpdir(), 'fastlda-tree-'))
    const target = join(directory, 'generated-tree.json')
    await writeFile(target, text, 'utf8')
    // Act
    const result = await handleOpenProject({ filePath: target }, deps)
    // Assert
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const loaded = result.value.document!
    expect(loaded).toEqual(original)
    expect(Object.keys(loaded.components).length).toBeGreaterThan(3)
    const scene = buildScene(loaded as unknown as DocumentLike)
    expect(scene.parts).toHaveLength(Object.keys(loaded.components).length)
    for (const component of Object.values(loaded.components)) {
      const part = scene.byId[component.id]
      expect(part?.faces.length).toBeGreaterThan(0)
      expect(part?.center.every(Number.isFinite)).toBe(true)
    }
  })

  it('AAA: 缺少生成工具元数据时补确定性默认值，部件字段不丢失', () => {
    // Arrange
    const tree = designTreeToDocument({
      schema: 'fastlda.design-tree/v1', documentId: 'doc_01J5Z7Y0K2M8C4V6Q9X3N1P4R8', revision: 0,
      roots: [{ id: 'body_01J5Z7Y0K2M8C4V6Q9X3N1P4R8', type: 'body', name: '生成机身', params: { length: 500, shape: 'ellipsoid' }, children: [] }],
    })
    // Act / Assert
    expect(tree.meta.createdAtMs).toBe(0)
    expect(tree.units).toEqual({ length: 'mm', angle: 'deg' })
    expect(tree.components['body_01J5Z7Y0K2M8C4V6Q9X3N1P4R8']).toMatchObject({
      parentId: null, order: 0, frame: { position: [0, 0, 0] }, paramSources: { length: { kind: 'default' } },
    })
    expect(tree.components['body_01J5Z7Y0K2M8C4V6Q9X3N1P4R8']).not.toHaveProperty('children')
  })

  it('AAA: 重复 ID、循环和父子矛盾明确拒绝，不猜测修复', async () => {
    // Arrange
    const duplicate = { schema: 'fastlda.design-tree/v1', documentId: 'doc_test', roots: [{ id: 'body_a', children: [] }, { id: 'body_a', children: [] }] }
    const cycle = { schema: 'fastlda.design-tree/v1', documentId: 'doc_test', roots: [{ id: 'body_a', cycle: true, children: [] }] }
    const mismatch = { schema: 'fastlda.design-tree/v1', documentId: 'doc_test', roots: [{ id: 'body_a', parentId: 'arm_other', children: [] }] }
    // Act / Assert
    expect(() => designTreeToDocument(duplicate)).toThrow('E_TREE_DUPLICATE')
    expect(() => designTreeToDocument(cycle)).toThrow('E_TREE_CYCLE')
    expect(() => designTreeToDocument(mismatch)).toThrow('E_TREE_PARENT_MISMATCH')
    expect(() => designTreeToDocument({ schema: 'fastlda.design-tree/v1', roots: [] })).toThrow('E_TREE_DOCUMENT_ID')
  })

  it('AAA: 普通设计 JSON 文本保持原样，非树 JSON 不绕过核心校验', async () => {
    // Arrange
    const { original } = await projectTree()
    const text = JSON.stringify(original, null, 2)
    // Act
    const ordinary = normalizeDesignImportText(text)
    const unknown = normalizeDesignImportText('{"schema":"fastlda.design-tree/v2","roots":[]}')
    // Assert
    expect(ordinary).toEqual({ text, sourceFormat: 'document', componentCount: null })
    expect(() => designTreeToDocument(JSON.parse(unknown.text))).toThrow('E_TREE_SCHEMA')
  })
})
