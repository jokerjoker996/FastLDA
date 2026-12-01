/**
 * 旋翼（`rot`）与螺旋桨（`prop`）模板。
 *
 * 一个生成器服务两个部件族（02 表 6-1 注）：`fastlda.rot.prop` 同时是旋翼与尾推/拉力桨，
 * 两者**参数集完全相同**，只区分用途（`type`）。纯桨盘 `fastlda.rot.disk` 单独成模板，
 * 用于"只要一个盘做快速布局"的场景。
 *
 * AC-01/AC-02/AC-03 的落点：
 * - 改 `diameter`：`tipPathRadius = diameter/2` 与包围盒同步变化，**锚点位置与方向不变**；
 * - 改 `bladeCount`：body 数 1→1+N，`disk` 锚点与 `tipPathRadius` 不变；
 * - 切 `display`：`anchors`/`frame` 完全不变，只有 bbox 轴向厚度记录变化。
 */

import type { ParamSchema } from '../shared/params.js'
import { readInt, readNumber, readString, readVec3 } from '../shared/params.js'
import type { PartBuildContext, PartBuildResult, PartDefinition } from '../parts/definition.js'
import { requiredAnchorsFor } from '../parts/mounts.js'
import { rotorAnchors } from '../parts/mounts.js'
import type { BladeShape, RotorDisplay, SpinDir } from '../propeller/index.js'
import { buildDiscMesh, buildPropellerAssembly } from '../propeller/index.js'
import { EPS_LENGTH_MM } from '../shared/math.js'
import { GeometryError } from '../shared/issues.js'

export const ROTOR_PROP_TEMPLATE_ID = 'fastlda.rot.prop'
export const ROTOR_DISK_TEMPLATE_ID = 'fastlda.rot.disk'

/** 生成器版本：几何算法一改就要 +1（旧项目靠它给出 `W_GENERATOR_STALE`）。 */
export const ROTOR_GENERATOR_VERSION = '1.0.0'

/**
 * 参数键严格取 01 §5.4 的 `rot`/`prop` 命名：`diameter`、`bladeCount`、`spinDir`、`display`。
 * `pitch`/`hubDiameter`/`hubHeight`/`bladeShape`/`discThickness` 是本包**扩展键**，
 * 已在 `note` 里标注，等 01 登记（02 §5.6"凡 01 表未列而几何侧确实需要的键，标注扩展键"）。
 */
const rotorAxisSchema: ParamSchema = {
  spinAxis: { type: 'vec3', mode: 'regenerate', default: [0, 0, 1], label: '局部转轴', note: '参数化旋翼固定为局部 +Z；整机朝向通过 frame.rotationDeg 设置' },
}

export const rotorPropSchema: ParamSchema = {
  ...rotorAxisSchema,
  diameter: {
    type: 'length',
    mode: 'regenerate',
    default: 800,
    min: 50,
    max: 3000,
    step: 10,
    unit: 'mm',
    label: '桨盘直径'
  },
  bladeCount: {
    type: 'int',
    mode: 'regenerate',
    default: 2,
    min: 2,
    max: 6,
    step: 1,
    unit: 'count',
    label: '桨叶数量'
  },
  spinDir: {
    type: 'enum',
    mode: 'enum',
    default: 'ccw',
    values: ['cw', 'ccw'],
    label: '旋向',
    note: '绕轴正向（从下游看向桨盘、沿 +Z 看）为参考；旋向只镜像桨叶，不改锚点'
  },
  display: {
    type: 'enum',
    mode: 'regenerate',
    default: 'blades',
    values: ['disk', 'blades'],
    label: '显示模式',
    note: 'disk=桨盘（快速布局）；blades=桨叶（展示/校验）；切换不改锚点与安装'
  },
  pitch: {
    type: 'length',
    mode: 'regenerate',
    default: 114.3,
    min: 0,
    max: 600,
    step: 1,
    unit: 'mm',
    label: '几何桨距（扩展键）',
    note: '仅用于外形：桨距角 = atan(pitch / (2π r))，不代表气动性能'
  },
  hubDiameter: {
    type: 'length',
    mode: 'regenerate',
    default: 60,
    min: 10,
    max: 200,
    step: 1,
    unit: 'mm',
    label: '桨毂直径（扩展键）'
  },
  hubHeight: {
    type: 'length',
    mode: 'regenerate',
    default: 40,
    min: 5,
    max: 200,
    step: 1,
    unit: 'mm',
    label: '桨毂高度（扩展键）'
  },
  bladeShape: {
    type: 'enum',
    mode: 'enum',
    default: 'apc_like',
    values: ['flat', 'tapered', 'apc_like'],
    label: '桨叶外形族（扩展键）',
    note: '三档固定分布族；apc_like 更像真桨，但不宣称气动正确'
  },
  airfoilId: {
    type: 'string',
    mode: 'regenerate',
    default: '',
    label: '桨叶翼型',
    note: '引用设计文档 airfoils 中的资产；几何与气动共享同一引用，缺失时报错'
  },
  discThickness: {
    type: 'length',
    mode: 'regenerate',
    default: 8,
    min: 1,
    max: 60,
    step: 1,
    unit: 'mm',
    label: '桨盘厚度（扩展键）',
    note: '仅 display=disk 时参与几何'
  }
}

export const rotorDiskSchema: ParamSchema = {
  ...rotorAxisSchema,
  diameter: {
    type: 'length',
    mode: 'regenerate',
    default: 800,
    min: 50,
    max: 3000,
    step: 10,
    unit: 'mm',
    label: '桨盘直径'
  },
  discThickness: {
    type: 'length',
    mode: 'regenerate',
    default: 8,
    min: 1,
    max: 60,
    step: 1,
    unit: 'mm',
    label: '桨盘厚度'
  },
  hubDiameter: {
    type: 'length',
    mode: 'regenerate',
    default: 60,
    min: 10,
    max: 200,
    step: 1,
    unit: 'mm',
    label: '桨毂直径（扩展键）'
  },
  hubHeight: {
    type: 'length',
    mode: 'regenerate',
    default: 40,
    min: 5,
    max: 200,
    step: 1,
    unit: 'mm',
    label: '桨毂高度（扩展键）'
  }
}

function asSpinDir(value: string): SpinDir {
  return value === 'cw' ? 'cw' : 'ccw'
}

function asBladeShape(value: string): BladeShape {
  return value === 'flat' || value === 'tapered' ? value : 'apc_like'
}

function asDisplay(value: string): RotorDisplay {
  return value === 'blades' ? 'blades' : 'disk'
}

function assertRotorAxis(ctx: PartBuildContext): void {
  const axis = readVec3(ctx.params, 'spinAxis', [0, 0, 1])
  if (axis[0] !== 0 || axis[1] !== 0 || axis[2] !== 1) {
    throw new GeometryError('E_INVALID_PARAM', '参数化旋翼的局部 spinAxis 固定为 [0,0,1]；整机朝向请使用 frame.rotationDeg', [], 'params/spinAxis')
  }
}

export function buildRotorProp(ctx: PartBuildContext): PartBuildResult {
  assertRotorAxis(ctx)
  const diameterMm = Math.max(readNumber(ctx.params, 'diameter', 800), EPS_LENGTH_MM)
  const hubDiameterMm = Math.max(readNumber(ctx.params, 'hubDiameter', 60), EPS_LENGTH_MM)
  const hubHeightMm = Math.max(readNumber(ctx.params, 'hubHeight', 40), EPS_LENGTH_MM)
  const display = asDisplay(readString(ctx.params, 'display', 'disk'))
  const spinDir = asSpinDir(readString(ctx.params, 'spinDir', 'ccw'))
  const bladeShape = asBladeShape(readString(ctx.params, 'bladeShape', 'apc_like'))
  const pitchMm = Math.max(readNumber(ctx.params, 'pitch', 114.3), 0)
  const bladeCount = Math.max(2, Math.min(6, Math.round(readInt(ctx.params, 'bladeCount', 2))))
  const tipPathRadiusMm = diameterMm / 2

  if (display === 'disk') {
    const discThicknessMm = Math.max(readNumber(ctx.params, 'discThickness', 8), EPS_LENGTH_MM)
    const mesh = buildDiscMesh({
      diameterMm,
      discThicknessMm,
      hubDiameterMm,
      hubHeightMm,
      lod: ctx.lod
    })
    return {
      bodies: [{ name: 'disc', mesh, closed: true }],
      anchors: rotorAnchors(),
      axis: [0, 0, 1],
      tipPathRadiusMm,
      innerRadiusMm: null,
      derived: { display: 'disk', bladeCount: 0, diameterMm },
      notes: ['桨盘为闭合回转体（单 body），用于快速布局；切换 display=blades 不改锚点']
    }
  }

  const airfoilId = readString(ctx.params, 'airfoilId', '').trim()
  const airfoil = airfoilId ? ctx.airfoils?.[airfoilId] : undefined
  if (airfoilId && !airfoil) {
    throw new GeometryError('AIRFOIL_MISSING', `旋翼翼型 \`${airfoilId}\` 不在设计文档的 airfoils 中；请先导入或选择有效翼型，不能静默回退到对称翼型`, [], 'params/airfoilId')
  }
  const assembly = buildPropellerAssembly({
    diameterMm,
    hubDiameterMm,
    hubHeightMm,
    bladeCount,
    pitchMm,
    bladeShape,
    spinDir,
    lod: ctx.lod,
    ...(airfoil ? { airfoil } : {})
  })

  return {
    bodies: assembly.bodies,
    anchors: assembly.anchors,
    axis: [0, 0, 1],
    tipPathRadiusMm: assembly.tipPathRadiusMm,
    innerRadiusMm: null,
    derived: {
      display: 'blades',
      bladeCount,
      spinDir,
      bladeShape,
      diameterMm
    },
    notes: assembly.notes
  }
}

export function buildRotorDisk(ctx: PartBuildContext): PartBuildResult {
  assertRotorAxis(ctx)
  const diameterMm = Math.max(readNumber(ctx.params, 'diameter', 800), EPS_LENGTH_MM)
  const discThicknessMm = Math.max(readNumber(ctx.params, 'discThickness', 8), EPS_LENGTH_MM)
  const hubDiameterMm = Math.max(readNumber(ctx.params, 'hubDiameter', 60), EPS_LENGTH_MM)
  const hubHeightMm = Math.max(readNumber(ctx.params, 'hubHeight', 40), EPS_LENGTH_MM)
  const mesh = buildDiscMesh({ diameterMm, discThicknessMm, hubDiameterMm, hubHeightMm, lod: ctx.lod })
  return {
    bodies: [{ name: 'disc', mesh, closed: true }],
    anchors: rotorAnchors(),
    axis: [0, 0, 1],
    tipPathRadiusMm: diameterMm / 2,
    innerRadiusMm: null,
    derived: { diameterMm, discThicknessMm },
    notes: ['纯桨盘模板：不含桨叶，三角量 <100 量级']
  }
}

export const rotorPropDefinition: PartDefinition = {
  templateId: ROTOR_PROP_TEMPLATE_ID,
  displayName: '旋翼/螺旋桨（桨叶或桨盘）',
  category: 'rot',
  types: ['rot', 'prop'],
  generatorVersion: ROTOR_GENERATOR_VERSION,
  originPolicy: 'hub_center',
  spinAxisRequired: true,
  spinAxis: [0, 0, 1],
  closure: 'composite',
  schema: rotorPropSchema,
  requiredAnchors: requiredAnchorsFor(ROTOR_PROP_TEMPLATE_ID),
  build: buildRotorProp
}

export const rotorDiskDefinition: PartDefinition = {
  templateId: ROTOR_DISK_TEMPLATE_ID,
  displayName: '旋翼桨盘（纯盘）',
  category: 'rot',
  types: ['rot', 'prop'],
  generatorVersion: ROTOR_GENERATOR_VERSION,
  originPolicy: 'hub_center',
  spinAxisRequired: true,
  spinAxis: [0, 0, 1],
  closure: 'solid',
  schema: rotorDiskSchema,
  requiredAnchors: requiredAnchorsFor(ROTOR_DISK_TEMPLATE_ID),
  build: buildRotorDisk
}

export const rotorDefinitions: readonly PartDefinition[] = [rotorPropDefinition, rotorDiskDefinition]
