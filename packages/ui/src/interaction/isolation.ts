import type { ComponentId, DocumentLike, Vec3 } from '../ports'
import { composeTransform, eulerFromMat, invertTransform, matOrthonormalize, transformFromFrame, IDENTITY_TRANSFORM } from '../math/vec'
import { worldTransforms } from '../scene/sceneModel'
import type { FramePatch } from './transform'

export type TransformScope = 'component' | 'assembly'

const rounded = (value: number): number => Math.round(value * 1e4) / 1e4
const roundedVec = (value: Vec3): Vec3 => [rounded(value[0]), rounded(value[1]), rounded(value[2])]

/**
 * 单部件隔离：父部件移动/旋转时，给未选中的直接子部件写回补偿位姿，
 * 使它们的世界位姿保持不变。直接子级补偿后，更深层后代也自然保持不动。
 */
export function isolateSingleComponentFrames(
  document: DocumentLike,
  patches: readonly FramePatch[],
  scope: TransformScope,
): FramePatch[] {
  if (scope === 'assembly' || patches.length !== 1) return [...patches]
  const primary = patches[0]!
  const component = document.components[primary.componentId]
  if (!component) return [...patches]
  const transforms = worldTransforms(document)
  const parentWorld = component.parentId ? transforms[component.parentId] ?? IDENTITY_TRANSFORM : IDENTITY_TRANSFORM
  const newWorld = composeTransform(parentWorld, transformFromFrame(primary.frame))
  const inverseNewWorld = invertTransform(newWorld)
  const out: FramePatch[] = [{ ...primary, frame: { ...primary.frame } }]
  for (const child of Object.values(document.components)) {
    if (child.parentId !== component.id) continue
    const oldChildWorld = transforms[child.id]
    if (!oldChildWorld) continue
    const compensated = composeTransform(inverseNewWorld, oldChildWorld)
    const frame: FramePatch['frame'] = {
      ...child.frame,
      position: roundedVec(compensated.t),
      rotationDeg: roundedVec(eulerFromMat(matOrthonormalize(compensated.r))),
    }
    if (child.frame.scale) {
      const scale = rounded(child.frame.scale[0])
      frame.scale = [scale, scale, scale]
    }
    out.push({ componentId: child.id as ComponentId, frame })
  }
  return out
}
