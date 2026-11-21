import { ADDITION, Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg'
import { BufferAttribute, BufferGeometry } from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { buildScene, type BooleanGeometryPort, type DocumentLike, type MeshDataLike, type ScenePart } from '@fastlda/ui'

function geometryOfPart(part: ScenePart): BufferGeometry {
  const positions: number[] = []
  const indices: number[] = []
  for (const face of part.faces) {
    const base = positions.length / 3
    for (const point of face.points) positions.push(...point)
    for (let index = 1; index + 1 < face.points.length; index += 1) indices.push(base, base + index, base + index + 1)
  }
  if (indices.length < 3) throw new Error(`部件 ${part.name} 没有可用于布尔运算的实体网格`)
  const raw = new BufferGeometry()
  raw.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  raw.setIndex(indices)
  const welded = mergeVertices(raw, 1e-4)
  welded.computeVertexNormals()
  raw.dispose()
  return welded
}

function meshOfGeometry(geometry: BufferGeometry): MeshDataLike {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  if (!position || position.count < 3) throw new Error('布尔结果为空，设计未修改')
  const positions = Array.from(position.array as ArrayLike<number>, Number)
  const indices = geometry.index ? Array.from(geometry.index.array as ArrayLike<number>, Number) : Array.from({ length: position.count }, (_, index) => index)
  const normals = normal ? Array.from(normal.array as ArrayLike<number>, Number) : undefined
  if (indices.length < 3) throw new Error('布尔结果没有有效三角面，设计未修改')
  return { positions, indices, ...(normals ? { normals } : {}) }
}

function expandSelection(document: DocumentLike, componentIds: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (id: string): void => {
    if (seen.has(id) || !document.components[id]) return
    seen.add(id)
    out.push(id)
    for (const component of Object.values(document.components)) if (component.parentId === id) add(component.id)
  }
  for (const id of componentIds) add(id)
  return out
}

export function createBooleanGeometryPort(): BooleanGeometryPort {
  return {
    async evaluate(document, componentIds, operation) {
      const sourceIds = expandSelection(document, componentIds)
      const scene = buildScene(document)
      const parts = sourceIds.map(id => scene.byId[id]).filter((part): part is ScenePart => Boolean(part))
      if (parts.length < 2) throw new Error('请至少选择两个具有几何的部件')
      const evaluator = new Evaluator()
      evaluator.useGroups = false
      evaluator.attributes = ['position', 'normal']
      let current = new Brush(geometryOfPart(parts[0]!))
      current.updateMatrixWorld()
      for (let index = 1; index < parts.length; index += 1) {
        const next = new Brush(geometryOfPart(parts[index]!))
        next.updateMatrixWorld()
        current = evaluator.evaluate(current, next, operation === 'union' ? ADDITION : SUBTRACTION)
        current.updateMatrixWorld()
        await Promise.resolve()
      }
      const mesh = meshOfGeometry(current.geometry)
      return { mesh, sourceIds }
    },
  }
}
