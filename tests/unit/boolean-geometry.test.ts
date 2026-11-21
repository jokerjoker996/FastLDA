import { describe, expect, it } from 'vitest'
import { validateDesignDocument } from '@fastlda/contracts'
import { createCoreBackend } from '../../apps/desktop/src/renderer/src/bridge/core'
import { createBooleanGeometryPort } from '../../apps/desktop/src/renderer/src/bridge/boolean'
import { buildExchangeScene } from '../../apps/desktop/src/renderer/src/bridge/exchange'
import { buildScene } from '../../packages/ui/src/scene/sceneModel'

function twoBodies() {
  const backend = createCoreBackend()
  const result = backend.commandBus.commit([
    { type: 'component.create', payload: { type: 'body', parentId: null, name: '甲', clientId: 'a', params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } },
    { type: 'component.create', payload: { type: 'body', parentId: null, name: '乙', clientId: 'b', frame: { position: [120, 0, 0] }, params: { shape: 'ellipsoid', length: 200, width: 100, height: 100 } } },
  ], { source: 'user' })
  expect(result.ok).toBe(true)
  const components = Object.values(backend.document.getDocument().components)
  return { backend, a: components.find(component => component.name === '甲')!.id, b: components.find(component => component.name === '乙')!.id }
}

function bounds(positions: number[]) {
  const xs = positions.filter((_, index) => index % 3 === 0)
  return { min: Math.min(...xs), max: Math.max(...xs) }
}

describe('真实网格布尔与持久化导出', () => {
  it('并集和减集都生成非空三角网格', async () => {
    const { backend, a, b } = twoBodies()
    const port = createBooleanGeometryPort()
    const document = backend.document.getDocument()
    const union = await port.evaluate(document, [a, b], 'union')
    const subtract = await port.evaluate(document, [a, b], 'subtract')
    expect(union.mesh.indices.length).toBeGreaterThan(3)
    expect(subtract.mesh.indices.length).toBeGreaterThan(3)
    const base = buildScene(document).byId[a]!
    const baseMax = Math.max(...base.faces.flatMap(face => face.points.map(point => point[0])))
    expect(bounds(union.mesh.positions).max).toBeGreaterThan(baseMax + 50)
    expect(bounds(subtract.mesh.positions).max).toBeLessThan(baseMax)
  })

  it('新网格部件可校验、显示、导出并随撤销恢复原部件', async () => {
    const { backend, a, b } = twoBodies()
    const output = await createBooleanGeometryPort().evaluate(backend.document.getDocument(), [a, b], 'union')
    const result = backend.commandBus.commit([
      { type: 'component.create', payload: { type: 'misc', parentId: null, name: '整体并集', params: {}, mesh: output.mesh } },
      { type: 'component.delete', payload: { componentIds: [a, b], cascade: 'subtree' } },
    ], { source: 'user' })
    expect(result.ok, JSON.stringify(result.error)).toBe(true)
    const document = backend.document.getDocument()
    expect(Object.keys(document.components)).toHaveLength(1)
    expect(validateDesignDocument(backend.rawDocument()).ok).toBe(true)
    expect(buildScene(document).parts[0]?.faces.length).toBeGreaterThan(0)
    const exchange = buildExchangeScene(document, true)
    expect(exchange.nodes).toHaveLength(1)
    const exportedIndices = exchange.nodes[0]!.meshes![0]!.indices!
    expect(exportedIndices.length).toBeGreaterThan(3)
    backend.commandBus.undo()
    expect(Object.keys(backend.document.getDocument().components)).toHaveLength(2)
  })
})
