/**
 * L5 夹具：一份**最小但合法**的 `fastlda.design/v1` 设计文档 + 02 侧的测量结果。
 *
 * 为什么放在 `packages/io/test/` 而不是 `tests/fixtures/`：本包用例必须能**单独跑通**
 * （`vitest run packages/io`），跨领域共享的大夹具（四种基准设计、旧版黄金样例）
 * 由工程交付放在仓库根的 `tests/fixtures/`；这里只放本领域自用的最小样本。
 */

import type { FastLDADocument, PartMetrics } from '../../src/index'

/** Crockford Base32 采样（不含 I/L/O/U），用于拼出 26 位 ULID 形式编号 */
const ULID_SAMPLE = '01J8ZQ4K3M5N6P7R9S0T2VWXYH'
const ULID_ALT = '01J8ZQ4K3M5N6P7R9S0T2VWXYJ'

/** 生成 `prefix_<26 位 ULID>` 形式的稳定编号（同一 n 每次相同 → 黄金比对可复现）。 */
export function makeId(prefix: string, n = 0, alt = false): string {
  const alphabet = alt ? ULID_ALT : ULID_SAMPLE
  const suffix = `${alphabet.slice(0, 24)}${String(n % 100).padStart(2, '0')}`
  return `${prefix}_${suffix}`
}

export interface QuadFixtureOptions {
  /** 桨盘直径（mm），默认 800 */
  rotorDiameter?: number
  /** 相邻旋翼中心距（mm），默认 1200（不重叠）；改小到 760 会重叠 40 mm */
  armLengthMm?: number
  /** 是否给旋翼声明转轴（默认 true） */
  withSpinAxis?: boolean
  /** 电机是否声明为已安装（anchored）：用于构造 CHK-MNT-00 */
  mounted?: boolean
  /** 安装点偏移（mm）：用于构造 CHK-MNT-00 超差 */
  mountOffsetMm?: number
  /** 资产单位（用于构造 CHK-UNIT-01） */
  assetUnits?: 'mm' | 'm'
  /** 资产许可是否允许再分发 */
  redistributable?: boolean
  /** 涵道内径（mm）；不传则不建涵道 */
  ductInnerDiameterMm?: number
  /**
   * 建涵道但**故意不提供内半径**（几何侧 `innerRadiusMm: null` 且无参数）：
   * 用于断言 `CHK-DUCT-01` 会显式 `skipped` 而**不是**用参数猜一个间隙比。
   */
  ductInnerRadiusUnknown?: boolean
  /** 部件几何测量（可选；省略时几何类规则降级） */
  withMetrics?: boolean
  /** 是否给部件提供世界 AABB（几何侧传了 frame 才有）：用于变换约定自检 */
  withWorldBbox?: boolean
}

export interface QuadFixture {
  document: FastLDADocument
  metrics: Record<string, PartMetrics>
  /** 编号速查，避免用例里散落字符串 */
  ids: {
    body: string
    rotorA: string
    rotorB: string
    motor: string
    duct?: string
    asset: string
  }
}

/**
 * 造一个"双旋翼 + 机身 + 电机"的最小设计：
 * - 两个旋翼同父（机身），中心距由 `armLengthMm` 控制 → 直接驱动 CHK-DISC-01；
 * - 电机嵌在机身里 → 驱动 CHK-OVL-00；
 * - 可选涵道 → 驱动 CHK-DUCT-01。
 */
export function createQuadFixture(options: QuadFixtureOptions = {}): QuadFixture {
  const rotorDiameter = options.rotorDiameter ?? 800
  const armLength = options.armLengthMm ?? 1200
  const withSpinAxis = options.withSpinAxis !== false
  const mountOffset = options.mountOffsetMm ?? 0
  const withMetrics = options.withMetrics !== false

  const body = makeId('body', 1)
  const rotorA = makeId('rot', 2)
  const rotorB = makeId('rot', 3)
  const motor = makeId('motor', 4)
  const duct =
    options.ductInnerDiameterMm === undefined && options.ductInnerRadiusUnknown !== true
      ? undefined
      : makeId('duct', 5)
  const assetRotor = makeId('ast', 6)
  const assetBody = makeId('ast', 7)
  const assetMotor = makeId('ast', 8)
  const assetDuct = makeId('ast', 9)
  const ductInnerDiameter = options.ductInnerDiameterMm

  const document = {
    schema: 'fastlda.design/v1',
    schemaVersion: 1,
    documentId: makeId('doc', 10),
    revision: 7,
    units: { length: 'mm', angle: 'deg' },
    axes: { forward: '+X', right: '+Y', up: '+Z', eulerOrder: 'Rz*Ry*Rx' },
    meta: { name: '夹具-双旋翼', createdAtMs: 1_700_000_000_000, appVersion: '0.1.0' },
    globals: {},
    assets: {
      [assetRotor]: {
        id: assetRotor,
        category: 'rot',
        source: 'standard',
        modelUri: 'asset://standard/rotor_two_blade.glb',
        units: options.assetUnits ?? 'mm',
        originPolicy: 'hub_center',
        ...(withSpinAxis ? { spinAxis: [0, 0, 1] } : {}),
        anchors: { mount: [0, 0, 0] },
        license: { name: 'CC0-1.0', status: 'project-owned', redistributable: options.redistributable !== false },
        contentHash: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      },
      [assetBody]: {
        id: assetBody,
        category: 'body',
        source: 'standard',
        modelUri: 'asset://standard/body_box.glb',
        units: 'mm',
        originPolicy: 'bbox_center',
        anchors: { mount: [0, 0, 0] },
        license: { name: 'CC0-1.0', status: 'project-owned', redistributable: true },
        contentHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      },
      [assetMotor]: {
        id: assetMotor,
        category: 'motor',
        source: 'standard',
        modelUri: 'asset://standard/motor.glb',
        units: 'mm',
        originPolicy: 'hub_center',
        anchors: { mount: [0, 0, 0] },
        license: { name: 'CC0-1.0', status: 'project-owned', redistributable: true },
        contentHash: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
      },
      ...(duct === undefined
        ? {}
        : {
            [assetDuct]: {
              id: assetDuct,
              category: 'duct',
              source: 'standard',
              modelUri: 'asset://standard/duct.glb',
              units: 'mm',
              originPolicy: 'bbox_center',
              anchors: { mount: [0, 0, 0] },
              license: { name: 'CC0-1.0', status: 'project-owned', redistributable: true },
              contentHash: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
            }
          })
    },
    components: {
      [body]: {
        id: body,
        type: 'body',
        name: '机身',
        parentId: null,
        order: 0,
        frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        params: { length: 400, width: 200, height: 120 },
        paramSources: {},
        assetId: assetBody
      },
      [rotorA]: {
        id: rotorA,
        type: 'rot',
        name: '左旋翼',
        parentId: body,
        order: 0,
        frame: { position: [0, armLength / 2, 0], rotationDeg: [0, 0, 0] },
        params: {
          diameter: rotorDiameter,
          bladeCount: 2,
          rotation: 'cw',
          ...(withSpinAxis ? { spinAxis: [0, 0, 1] } : {})
        },
        paramSources: {},
        assetId: assetRotor
      },
      [rotorB]: {
        id: rotorB,
        type: 'rot',
        name: '右旋翼',
        parentId: body,
        order: 1,
        frame: { position: [0, -armLength / 2, 0], rotationDeg: [0, 0, 0] },
        params: {
          diameter: rotorDiameter,
          bladeCount: 2,
          rotation: 'ccw',
          ...(withSpinAxis ? { spinAxis: [0, 0, 1] } : {})
        },
        paramSources: {},
        assetId: assetRotor
      },
      [motor]: {
        id: motor,
        type: 'motor',
        name: '电机',
        parentId: body,
        order: 2,
        // 安装校验只看"子部件自身锚点世界坐标 vs 父级锚点世界坐标"；
        // 这里把电机放在父级锚点处（偏移由 mountOffsetMm 控制）
        frame: { position: [0, 0, mountOffset], rotationDeg: [0, 0, 0] },
        params: { diameter: 60, height: 40 },
        paramSources: {},
        assetId: assetMotor,
        ...(options.mounted === true
          ? { mount: { mode: 'anchored', parentAnchor: 'mount', ownAnchor: 'mount' } }
          : {})
      },
      ...(duct === undefined
        ? {}
        : {
            [duct]: {
              id: duct,
              type: 'duct',
              name: '涵道',
              parentId: body,
              order: 3,
              frame: { position: [0, armLength / 2, 0], rotationDeg: [0, 0, 0] },
              // "内半径未知"场景刻意**不给** innerDiameter：此时参数侧也推不出内半径
              params: ductInnerDiameter === undefined ? {} : { innerDiameter: ductInnerDiameter },
              paramSources: {},
              assetId: assetDuct
            }
          })
    },
    links: {},
    relations: {},
    rootOrder: [body],
    airfoils: {}
  } as unknown as FastLDADocument

  const metrics: Record<string, PartMetrics> = withMetrics
    ? {
        [body]: { bboxAabbMm: [-200, -100, -60, 200, 100, 60], triCount: 12, watertight: true, volumeQuality: 'exact' },
        [rotorA]: {
          bboxAabbMm: [-rotorDiameter / 2, -rotorDiameter / 2, 0, rotorDiameter / 2, rotorDiameter / 2, 34],
          tipPathRadiusMm: rotorDiameter / 2,
          triCount: 3120,
          watertight: true,
          volumeQuality: 'sum-of-bodies',
          ...(withSpinAxis ? { spinAxis: [0, 0, 1] as [number, number, number] } : {}),
          anchors: { mount: { position: [0, 0, 0], direction: [0, 0, 1], role: 'mount' } }
        },
        [rotorB]: {
          bboxAabbMm: [-rotorDiameter / 2, -rotorDiameter / 2, 0, rotorDiameter / 2, rotorDiameter / 2, 34],
          tipPathRadiusMm: rotorDiameter / 2,
          triCount: 3120,
          watertight: true,
          volumeQuality: 'sum-of-bodies',
          ...(withSpinAxis ? { spinAxis: [0, 0, 1] as [number, number, number] } : {}),
          anchors: { mount: { position: [0, 0, 0], direction: [0, 0, 1], role: 'mount' } }
        },
        [motor]: { bboxAabbMm: [-30, -30, -20, 30, 30, 20], triCount: 480, watertight: true, volumeQuality: 'exact' },
        ...(duct === undefined
          ? {}
          : {
              [duct]: {
                bboxAabbMm: [-460, -460, -40, 460, 460, 60],
                triCount: 900,
                watertight: true,
                volumeQuality: 'exact',
                // 02 `measurePart` 的口径：只有 duct 有 innerRadiusMm，其余为 null；
                // "未知"场景显式给 null（**不是**缺字段），逼着 CHK-DUCT-01 降级而不是去猜
                innerRadiusMm: ductInnerDiameter === undefined ? null : ductInnerDiameter / 2
              }
            })
      }
    : {}

  // 世界 AABB 自检用的可选数据：等价于"几何侧传了 frame 才有的 bboxWorldAabbMm"
  if (withMetrics && options.withWorldBbox === true) {
    const bodyBox = metrics[body]?.bboxAabbMm
    if (bodyBox) metrics[body] = { ...(metrics[body] as PartMetrics), bboxWorldAabbMm: bodyBox }
    const rotorBox = metrics[rotorA]?.bboxAabbMm
    if (rotorBox) {
      // 无旋转 + 仅平移：世界 AABB = 局部 AABB + 平移量
      metrics[rotorA] = {
        ...(metrics[rotorA] as PartMetrics),
        bboxWorldAabbMm: [
          rotorBox[0],
          rotorBox[1] + armLength / 2,
          rotorBox[2],
          rotorBox[3],
          rotorBox[4] + armLength / 2,
          rotorBox[5]
        ]
      }
    }
  }

  return {
    document,
    metrics,
    ids: {
      body,
      rotorA,
      rotorB,
      motor,
      ...(duct === undefined ? {} : { duct }),
      asset: assetRotor
    }
  }
}

/** 立方体三角网格（设计系 mm）：用于 GLB/STL 往返用例的确定性几何。 */
export function boxMesh(sizeMm = 100, offsetMm = 0): { positions: number[]; indices: number[] } {
  const h = sizeMm / 2
  const o = offsetMm
  const positions = [
    o - h, o - h, o - h,
    o + h, o - h, o - h,
    o + h, o + h, o - h,
    o - h, o + h, o - h,
    o - h, o - h, o + h,
    o + h, o - h, o + h,
    o + h, o + h, o + h,
    o - h, o + h, o + h
  ]
  const indices = [
    0, 2, 1, 0, 3, 2, // 底面
    4, 5, 6, 4, 6, 7, // 顶面
    0, 1, 5, 0, 5, 4, // 前
    1, 2, 6, 1, 6, 5, // 右
    2, 3, 7, 2, 7, 6, // 后
    3, 0, 4, 3, 4, 7 // 左
  ]
  return { positions, indices }
}
