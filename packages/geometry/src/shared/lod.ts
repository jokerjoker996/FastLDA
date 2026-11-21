/**
 * 分级细节（参数化 LOD）。
 *
 * 02 §6.3：拖动预览用低分段，提交后用高分段。**只有分段数变化，几何真值（包围盒、
 * 桨盘半径、锚点、体积量级）不得因 LOD 改变**——除显式记录"三角数变化"外，
 * 不允许让 LOD 影响判断结果。
 */

export type Lod = 'preview' | 'final'

export const DEFAULT_LOD: Lod = 'final'

/** 预览档的相对比例（1/3 左右，足以保持轮廓可辨识）。 */
const PREVIEW_RATIO = 0.34

export function segmentsForLod(lod: Lod | undefined, finalSegments: number, minSegments = 8): number {
  const base = Math.max(minSegments, Math.round(finalSegments))
  if (lod !== 'preview') return base
  return Math.max(minSegments, Math.round(base * PREVIEW_RATIO))
}

/** 回转体保留四个轴向极值点，避免预览档缩小包围盒。 */
export function revolveSegmentsForLod(lod: Lod | undefined, finalSegments: number, minSegments = 8): number {
  const segments = segmentsForLod(lod, finalSegments, minSegments)
  return Math.max(4, Math.ceil(segments / 4) * 4)
}

export function normalizeLod(lod: Lod | undefined): Lod {
  return lod === 'preview' ? 'preview' : 'final'
}
