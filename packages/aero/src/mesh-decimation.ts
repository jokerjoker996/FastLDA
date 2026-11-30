/** 全三维面元前的同步网格减密；只改求解网格，不改设计或显示网格。 */
import { BufferAttribute, BufferGeometry } from 'three'
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { MeshData } from '@fastlda/geometry'

export interface AeroMeshDecimationResult {
  mesh: MeshData
  warnings: string[]
}

/** 使用与 Three.js 同源的二次误差边折叠，按三角面预算分轮减密。 */
export function decimateMeshForAero(input: MeshData, triangleBudget: number): AeroMeshDecimationResult {
  const originalTriangles = Math.floor(input.indices.length / 3)
  const target = Math.max(100, Math.round(triangleBudget))
  if (originalTriangles <= target) return { mesh: input, warnings: [] }
  const warnings: string[] = []
  let geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(input.positions), 3))
  geometry.setIndex(input.indices)
  // CSG 常输出每三角形独立顶点；先焊接再减密，避免把连续表面误判为碎裂边界。
  const welded = mergeVertices(geometry, 1e-4)
  geometry.dispose()
  geometry = welded
  try {
    const modifier = new SimplifyModifier()
    let triangles = originalTriangles
    for (let round = 0; round < 8 && triangles > target; round += 1) {
      const remaining = Math.max(0, triangles - target)
      const remove = Math.min(remaining, Math.max(20, Math.ceil(triangles * 0.35)))
      if (remove <= 0) break
      const next = modifier.modify(geometry, remove)
      next.computeVertexNormals()
      const nextTriangles = next.index ? next.index.count / 3 : next.getAttribute('position').count / 3
      if (!Number.isFinite(nextTriangles) || nextTriangles < 100 || nextTriangles >= triangles) {
        next.dispose()
        warnings.push(`减密在第 ${round + 1} 轮停止：保留 ${triangles} 个三角面元，避免继续破坏拓扑。`)
        break
      }
      geometry.dispose()
      geometry = next
      triangles = nextTriangles
    }
    // 减密器可能输出非索引三角汤；先移除法线差异，再按位置焊接并重建共享索引。
    geometry.deleteAttribute('normal')
    const outputWelded = mergeVertices(geometry, 1e-4)
    geometry.dispose()
    geometry = outputWelded
    const positions = Array.from(geometry.getAttribute('position').array as ArrayLike<number>, Number)
    const indices = geometry.index
      ? Array.from(geometry.index.array as ArrayLike<number>, Number)
      : Array.from({ length: geometry.getAttribute('position').count }, (_, index) => index)
    if (positions.some((value) => !Number.isFinite(value))) throw new Error('E_AERO_DECIMATION_NAN')
    warnings.push(`全三维求解网格由 ${originalTriangles} 减密为 ${indices.length / 3} 个三角面元；显示网格保持原精度。`)
    return { mesh: { positions, indices }, warnings }
  } catch (error) {
    warnings.push(`网格减密失败，保留原始 ${originalTriangles} 个三角面元：${error instanceof Error ? error.message : String(error)}`)
    return { mesh: input, warnings }
  } finally {
    geometry.dispose()
  }
}
