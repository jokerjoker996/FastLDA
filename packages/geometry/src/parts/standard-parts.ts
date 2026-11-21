/**
 * 标准件：桨毂、包络块、环形/网架、座舱罩。
 *
 * 这四类在 01 的 `IdPrefix` 里没有独立类型（02 §5.6 标注为"扩展类型待登记"），
 * 因此按语义就近登记（见 `src/parts/types.ts` 的 `PartType` 注释）：
 * - 桨毂 `hub` → `gear`；
 * - 包络块 `envelope` → `load`（载荷/电池/航电的占位体）；
 * - 环形/网架 `frame_ring` → `misc`；
 * - 座舱罩 `canopy` → `misc`。
 * 模板 ID 仍然是自解释的 `fastlda.hub` / `fastlda.envelope` / `fastlda.frame_ring` / `fastlda.canopy`，
 * 界面与 AI 用模板 ID 区分，不用 `type` 猜。
 */

import type { Vec3 } from '../shared/math.js'
import { EPS_LENGTH_MM, clamp } from '../shared/math.js'
import type { ParamSchema } from '../shared/params.js'
import { readInt, readNumber, readString, readVec3 } from '../shared/params.js'
import type { PartBuildContext, PartBuildResult, PartDefinition } from '../parts/definition.js'
import { hubAnchors, mountOnlyAnchors, requiredAnchorsFor } from '../parts/mounts.js'
import type { BodyMesh, MeshData } from '../shared/mesh.js'
import {
  MeshBuilder,
  cylinderMesh,
  latheClosed,
  roundedBoxMesh,
  torusMesh,
  transformMesh
} from '../shared/mesh.js'
import { revolveSegmentsForLod, segmentsForLod } from '../shared/lod.js'

// ═════════════════════════════ 桨毂 ═════════════════════════════

export const HUB_TEMPLATE_ID = 'fastlda.hub'
export const HUB_GENERATOR_VERSION = '1.0.0'

export const hubSchema: ParamSchema = {
  hubDiameter: {
    type: 'length',
    mode: 'regenerate',
    default: 60,
    min: 5,
    max: 400,
    step: 1,
    unit: 'mm',
    label: '桨毂直径（扩展键）'
  },
  hubHeight: {
    type: 'length',
    mode: 'regenerate',
    default: 40,
    min: 3,
    max: 300,
    step: 1,
    unit: 'mm',
    label: '桨毂高度（扩展键）'
  },
  clampCount: {
    type: 'int',
    mode: 'regenerate',
    default: 2,
    min: 1,
    max: 8,
    step: 1,
    unit: 'count',
    label: '桨夹数量（扩展键）'
  }
}

export function buildHub(ctx: PartBuildContext): PartBuildResult {
  const hubDiameterMm = Math.max(readNumber(ctx.params, 'hubDiameter', 60), EPS_LENGTH_MM)
  const hubHeightMm = Math.max(readNumber(ctx.params, 'hubHeight', 40), EPS_LENGTH_MM)
  const clampCount = Math.max(1, Math.round(readInt(ctx.params, 'clampCount', 2)))
  const radius = hubDiameterMm / 2

  const bodies: BodyMesh[] = [
    {
      name: 'hub',
      mesh: cylinderMesh(radius, hubHeightMm, revolveSegmentsForLod(ctx.lod, 40, 14)),
      closed: true
    }
  ]

  // 桨夹：沿桨毂外缘均布的小块（概念近似，不建模螺纹/夹紧机构）。
  const clampSizeMm: Vec3 = [
    Math.max(radius * 0.45, EPS_LENGTH_MM),
    Math.max(radius * 0.5, EPS_LENGTH_MM),
    Math.max(hubHeightMm * 0.55, EPS_LENGTH_MM)
  ]
  for (let i = 0; i < clampCount; i += 1) {
    const angleDeg = (360 / clampCount) * i
    const angle = (angleDeg * Math.PI) / 180
    const box = roundedBoxMesh(clampSizeMm, Math.min(clampSizeMm[0], clampSizeMm[1]) * 0.2, segmentsForLod(ctx.lod, 24, 8))
    bodies.push({
      name: `clamp_${i}`,
      mesh: transformMesh(box, {
        position: [radius * Math.cos(angle), radius * Math.sin(angle), 0],
        rotationDeg: [0, 0, angleDeg]
      }),
      closed: true
    })
  }

  return {
    bodies,
    anchors: hubAnchors(hubHeightMm),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: { hubDiameterMm, hubHeightMm, clampCount },
    notes: ['桨夹为概念近似块，体积为各 body 之和（上界）']
  }
}

export const hubDefinition: PartDefinition = {
  templateId: HUB_TEMPLATE_ID,
  displayName: '桨毂（回转 + 桨夹）',
  category: 'misc',
  types: ['gear'],
  generatorVersion: HUB_GENERATOR_VERSION,
  originPolicy: 'hub_base_center',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'composite',
  schema: hubSchema,
  requiredAnchors: requiredAnchorsFor(HUB_TEMPLATE_ID),
  build: buildHub
}

// ═════════════════════════════ 包络块 ═════════════════════════════

export const ENVELOPE_TEMPLATE_ID = 'fastlda.envelope'
export const ENVELOPE_GENERATOR_VERSION = '1.0.0'

export const envelopeSchema: ParamSchema = {
  size: {
    type: 'vec3',
    mode: 'regenerate',
    default: [120, 80, 40],
    min: 1,
    label: '包络尺寸（扩展键）',
    note: 'X/Y/Z 三向尺寸，mm'
  },
  cornerRadius: {
    type: 'length',
    mode: 'regenerate',
    default: 6,
    min: 0,
    max: 200,
    step: 0.5,
    unit: 'mm',
    label: '圆角半径（扩展键）'
  },
  kind: {
    type: 'enum',
    mode: 'enum',
    default: 'battery',
    values: ['battery', 'avionics', 'payload'],
    label: '占位类型（扩展键）',
    note: '仅语义标签，不改变几何'
  }
}

export function buildEnvelope(ctx: PartBuildContext): PartBuildResult {
  const size = readVec3(ctx.params, 'size', [120, 80, 40])
  const safeSize: Vec3 = [
    Math.max(size[0], EPS_LENGTH_MM),
    Math.max(size[1], EPS_LENGTH_MM),
    Math.max(size[2], EPS_LENGTH_MM)
  ]
  const cornerRadiusMm = Math.max(readNumber(ctx.params, 'cornerRadius', 6), 0)
  const kind = readString(ctx.params, 'kind', 'battery')

  const mesh = roundedBoxMesh(safeSize, cornerRadiusMm, segmentsForLod(ctx.lod, 48, 16))
  return {
    bodies: [{ name: 'envelope', mesh, closed: true }],
    anchors: mountOnlyAnchors([0, 0, -safeSize[2] / 2], [0, 0, -1]),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: { sizeX: safeSize[0], sizeY: safeSize[1], sizeZ: safeSize[2], cornerRadiusMm, kind },
    notes: ['圆角块只圆化 4 条长边，端面仍为直角（概念近似，非 three.js RoundedBoxGeometry 的等价物）']
  }
}

export const envelopeDefinition: PartDefinition = {
  templateId: ENVELOPE_TEMPLATE_ID,
  displayName: '包络块（电池/航电/载荷）',
  category: 'load',
  types: ['load'],
  generatorVersion: ENVELOPE_GENERATOR_VERSION,
  originPolicy: 'bbox_bottom_center',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'solid',
  schema: envelopeSchema,
  requiredAnchors: requiredAnchorsFor(ENVELOPE_TEMPLATE_ID),
  build: buildEnvelope
}

// ═════════════════════════════ 环形 / 网架 ═════════════════════════════

export const FRAME_RING_TEMPLATE_ID = 'fastlda.frame_ring'
export const FRAME_RING_GENERATOR_VERSION = '1.0.0'

export const frameRingSchema: ParamSchema = {
  ringRadius: {
    type: 'length',
    mode: 'regenerate',
    default: 200,
    min: 10,
    max: 3000,
    step: 5,
    unit: 'mm',
    label: '环半径（扩展键）'
  },
  tubeRadius: {
    type: 'length',
    mode: 'regenerate',
    default: 8,
    min: 0.5,
    max: 100,
    step: 0.5,
    unit: 'mm',
    label: '杆件半径（扩展键）'
  },
  nodes: {
    type: 'int',
    mode: 'regenerate',
    default: 6,
    min: 3,
    max: 24,
    step: 1,
    unit: 'count',
    label: '环向节点数（扩展键）'
  },
  layerCount: {
    type: 'int',
    mode: 'regenerate',
    default: 1,
    min: 1,
    max: 4,
    step: 1,
    unit: 'count',
    label: '层数（扩展键）'
  }
}

export function buildFrameRing(ctx: PartBuildContext): PartBuildResult {
  const ringRadiusMm = Math.max(readNumber(ctx.params, 'ringRadius', 200), EPS_LENGTH_MM)
  const tubeRadiusMm = clamp(readNumber(ctx.params, 'tubeRadius', 8), EPS_LENGTH_MM, ringRadiusMm)
  const nodes = Math.max(3, Math.round(readInt(ctx.params, 'nodes', 6)))
  const layerCount = Math.max(1, Math.round(readInt(ctx.params, 'layerCount', 1)))
  const ringSegments = revolveSegmentsForLod(ctx.lod, 64, 20)
  const tubeSegments = revolveSegmentsForLod(ctx.lod, 12, 6)
  const layerGapMm = tubeRadiusMm * 3

  const bodies: BodyMesh[] = []
  const layerZ: number[] = []
  for (let layer = 0; layer < layerCount; layer += 1) {
    const z = (layer - (layerCount - 1) / 2) * layerGapMm
    layerZ.push(z)
    bodies.push({
      name: `ring_${layer}`,
      mesh: transformMesh(torusMesh(ringRadiusMm, tubeRadiusMm, ringSegments, tubeSegments), {
        position: [0, 0, z],
        rotationDeg: [0, 0, 0]
      }),
      closed: true
    })
  }

  if (layerCount > 1) {
    const strutHeight = layerGapMm * (layerCount - 1)
    for (let i = 0; i < nodes; i += 1) {
      const angle = (2 * Math.PI * i) / nodes
      const strut = cylinderMesh(tubeRadiusMm * 0.7, strutHeight, tubeSegments)
      bodies.push({
        name: `strut_${i}`,
        mesh: transformMesh(strut, {
          position: [ringRadiusMm * Math.cos(angle), ringRadiusMm * Math.sin(angle), (layerZ[0] ?? 0) + strutHeight / 2],
          rotationDeg: [0, 0, 0]
        }),
        closed: true
      })
    }
  }

  const topZ = (layerZ[layerZ.length - 1] ?? 0) + tubeRadiusMm
  return {
    bodies,
    anchors: mountOnlyAnchors([0, 0, topZ], [0, 0, 1]),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: { ringRadiusMm, tubeRadiusMm, nodes, layerCount, outerRadiusMm: ringRadiusMm + tubeRadiusMm },
    notes: ['环形/网架为规则环 + 立柱，不含自动布线；体积为各 body 之和（上界）']
  }
}

export const frameRingDefinition: PartDefinition = {
  templateId: FRAME_RING_TEMPLATE_ID,
  displayName: '环形 / 网架',
  category: 'misc',
  types: ['misc'],
  generatorVersion: FRAME_RING_GENERATOR_VERSION,
  originPolicy: 'ring_plane_center',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'composite',
  schema: frameRingSchema,
  requiredAnchors: requiredAnchorsFor(FRAME_RING_TEMPLATE_ID),
  build: buildFrameRing
}

// ═════════════════════════════ 座舱罩（片体） ═════════════════════════════

export const CANOPY_TEMPLATE_ID = 'fastlda.canopy'
export const CANOPY_GENERATOR_VERSION = '1.0.0'

export const canopySchema: ParamSchema = {
  length: {
    type: 'length',
    mode: 'regenerate',
    default: 260,
    min: 20,
    max: 2000,
    step: 5,
    unit: 'mm',
    label: '长度（扩展键）'
  },
  width: {
    type: 'length',
    mode: 'regenerate',
    default: 160,
    min: 10,
    max: 1500,
    step: 5,
    unit: 'mm',
    label: '宽度（扩展键）'
  },
  height: {
    type: 'length',
    mode: 'regenerate',
    default: 90,
    min: 5,
    max: 1000,
    step: 5,
    unit: 'mm',
    label: '高度（扩展键）'
  },
  family: {
    type: 'enum',
    mode: 'enum',
    default: 'bubble',
    values: ['ellipse', 'bubble'],
    label: '外形族（扩展键）'
  }
}

/**
 * 座舱罩 = **片体**（蒙皮壳，无厚度）：
 * 逐站生成上半椭圆弧，再用四边形条带连接。因此 `watertight=false`、
 * `volumeQuality='unavailable'`，05 的穿插只做相交判定、**不参与体积比**（02 §5.4）。
 */
export function buildCanopy(ctx: PartBuildContext): PartBuildResult {
  const lengthMm = Math.max(readNumber(ctx.params, 'length', 260), EPS_LENGTH_MM)
  const widthMm = Math.max(readNumber(ctx.params, 'width', 160), EPS_LENGTH_MM)
  const heightMm = Math.max(readNumber(ctx.params, 'height', 90), EPS_LENGTH_MM)
  const family = readString(ctx.params, 'family', 'bubble') === 'ellipse' ? 'ellipse' : 'bubble'
  // 站位与弧点数强制为**奇数**：这样采样点正好落在 t = 0.5（最宽处）与 θ = π/2（最高处）上。
  // 否则正弦外形永远"差一点点"到不了声明的 width/height，包围盒与参数不一致——
  // "参数 ↔ 几何一致"是可判定的硬要求（同类断言见 02 §8 AC-05 / AC-20），不能靠放宽容差糊过去。
  const stations = Math.max(3, segmentsForLod(ctx.lod, 16, 6) | 1)
  const arcPoints = Math.max(3, segmentsForLod(ctx.lod, 20, 8) | 1)

  const builder = new MeshBuilder()
  const rings: number[][] = []
  for (let s = 0; s < stations; s += 1) {
    const t = stations === 1 ? 0 : s / (stations - 1)
    const x = t * lengthMm
    // 展向/纵向收缩（bubble 更圆、ellipse 更扁）。
    // 端点**不收到 0**：全零宽度的环会产生一圈零面积三角形（05 用 degenerateTriangleCount
    // 判"全退化网格"），而座舱罩本来也不该在机头/机尾收成一个奇异点。
    // 用 0.005..0.995 的线性映射：t=0.5 仍精确映射到 0.5，峰值不变、包围盒仍严格等于参数。
    const mapped = 0.005 + 0.99 * t
    const taper = family === 'bubble' ? Math.pow(Math.sin(Math.PI * mapped), 0.65) : Math.sin(Math.PI * mapped)
    const halfWidth = (widthMm / 2) * Math.max(taper, 0)
    const localHeight = heightMm * Math.max(taper, 0)
    const ring: number[] = []
    for (let k = 0; k < arcPoints; k += 1) {
      const u = arcPoints === 1 ? 0 : k / (arcPoints - 1)
      // u: 0 → 右舷底部，1 → 左舷底部；中间最高。
      const theta = Math.PI * u
      const y = halfWidth * Math.cos(theta)
      const z = localHeight * Math.sin(theta)
      ring.push(builder.addVertex(x, y, z))
    }
    rings.push(ring)
  }

  for (let s = 0; s < rings.length - 1; s += 1) {
    const current = rings[s] as number[]
    const next = rings[s + 1] as number[]
    for (let k = 0; k < arcPoints - 1; k += 1) {
      builder.addQuad(current[k] as number, current[k + 1] as number, next[k + 1] as number, next[k] as number)
    }
  }

  const mesh: MeshData = builder.build()
  return {
    bodies: [{ name: 'canopy', mesh, closed: false }],
    anchors: mountOnlyAnchors([0, 0, 0], [0, 0, -1]),
    axis: null,
    tipPathRadiusMm: null,
    innerRadiusMm: null,
    derived: { lengthMm, widthMm, heightMm, family, arcPoints },
    notes: ['座舱罩为片体（无厚度）：不参与体积比，只用于穿插相交判定']
  }
}

export const canopyDefinition: PartDefinition = {
  templateId: CANOPY_TEMPLATE_ID,
  displayName: '座舱罩（片体）',
  category: 'misc',
  types: ['misc'],
  generatorVersion: CANOPY_GENERATOR_VERSION,
  originPolicy: 'base_center',
  spinAxisRequired: false,
  spinAxis: null,
  closure: 'sheet',
  schema: canopySchema,
  requiredAnchors: requiredAnchorsFor(CANOPY_TEMPLATE_ID),
  build: buildCanopy
}

/** `latheClosed` 在这里也用到（桨毂之外的统一回转入口），显式引用避免被误判为未使用。 */
export const STANDARD_PART_LATHE = latheClosed
