/**
 * 缩放校验（02 §5.7，供 01 的 `component.set_frame` 与 03 的拖动/属性面板使用）。
 *
 * 总规则：`frame.scale` 三向必须相等（相对差 ≤ 1e-9）、必须为正、且落在 `[1e-3, 1e3]`；
 * 不满足即按部件类型返回错误码并**拒绝整个事务**。部件尺寸变化**只走参数**。
 */

import type { Vec3 } from './math.js'
import { SCALE_MAX, SCALE_MIN, normalizeV3 } from './math.js'
import type { GeometryIssue } from './issues.js'
import { issue } from './issues.js'

/**
 * 分组语义：
 * - `A` **绝对禁止非等比**（语义被破坏却仍"看着能用"：桨盘圆度、涵道同心度、转轴正交性）；
 * - `B` **禁止用 scale，改用参数**（形状本由独立参数定义）；
 * - `C` 仅允许等比（用户导入资产归一化，且只写 `asset.normalization`，不写进 `frame.scale`）。
 */
export type ScaleGroup = 'A' | 'B' | 'C'

/**
 * 键可以来自 01 的部件 `type`（`IdPrefix`），也可以来自模板类别名（如 `frame_ring`）。
 * 02 §5.7 的原始清单以"部件 type"表述；01 现有 `IdPrefix` 无 `hub`/`envelope`/`frame_ring`，
 * 因此这三者按语义就近映射：桨毂 `hub → gear`、包络块 `envelope → load`、
 * 环形网架 `frame_ring → misc`，同时保留原名作为键，避免"换个 type 就放宽校验"。
 */
export const SCALE_GROUP_BY_KEY: Readonly<Record<string, ScaleGroup>> = {
  // A：不允许非等比
  rot: 'A',
  prop: 'A',
  duct: 'A',
  motor: 'A',
  hub: 'A',
  gear: 'A',
  frame_ring: 'A',
  misc: 'A',
  // B：不允许 scale，改用参数
  arm: 'B',
  body: 'B',
  wing: 'B',
  tail: 'B',
  canopy: 'B',
  envelope: 'B',
  load: 'B',
  asm: 'B'
}

/** B 组建议参数键（错误信息里直接给用户"该改哪个参数"）。 */
export const SUGGESTED_PARAMS_BY_KEY: Readonly<Record<string, readonly string[]>> = {
  arm: ['root', 'tip', 'diameter', 'width', 'height', 'taper'],
  body: ['length', 'sections'],
  wing: ['span', 'rootChord', 'tipChord'],
  tail: ['span', 'rootChord', 'tipChord'],
  canopy: ['length', 'width', 'height'],
  envelope: ['size', 'cornerRadius'],
  load: ['size', 'cornerRadius'],
  asm: []
}

export type ScaleIssueCode =
  | 'NON_UNIFORM_SCALE_FORBIDDEN'
  | 'NON_UNIFORM_SCALE_USE_PARAMETERS'
  | 'SCALE_NON_POSITIVE'
  | 'SCALE_OUT_OF_RANGE'

export interface ScaleValidationOptions {
  /** 部件是否挂了用户导入资产（有则按 C 组，只允许等比）。 */
  hasAssetOverride?: boolean
  /**
   * 部件是否有参数化模板（`geometry.templateId`）。
   * **省略时按 `!hasAssetOverride` 推定**，即"默认视为参数化"——这是更安全的方向：
   * 漏标只会多一条 warning（提醒别混用两套尺寸真相），漏报则会让 05 的自检误报成数据错。
   * 对齐 05 的 `W_SCHEMA_FRAME_SCALE`（交换校验 2026-11-20 新增守卫）。
   */
  parameterised?: boolean
}

export function scaleGroupFor(type: string, templateId?: string): ScaleGroup {
  const byType = SCALE_GROUP_BY_KEY[type]
  if (byType) return byType
  if (templateId) {
    // 模板 ID 形如 `fastlda.rot.prop` / `fastlda.frame_ring`，取末段与中段两类键尝试。
    const parts = templateId.split('.')
    for (let i = parts.length - 1; i >= 1; i -= 1) {
      const key = parts[i]
      if (key) {
        const group = SCALE_GROUP_BY_KEY[key]
        if (group) return group
      }
    }
  }
  // 未知类型按最严处理：只允许等比。放宽校验必须先登记类型，不允许默认放宽。
  return 'A'
}

/**
 * 校验 `frame.scale`。
 * 未提供（`undefined`）视为 1，直接通过——**不产生 issue**，避免给每个部件都挂噪声。
 */
export function validateScale(
  type: string,
  scale: Vec3 | undefined,
  options: ScaleValidationOptions & { templateId?: string } = {}
): GeometryIssue[] {
  if (!scale) return []
  const issues: GeometryIssue[] = []
  const [sx, sy, sz] = scale

  if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) {
    issues.push(issue('SCALE_NON_POSITIVE', 'error', 'frame/scale', '缩放分量含 NaN/Infinity，拒绝写入'))
    return issues
  }
  if (sx <= 0 || sy <= 0 || sz <= 0) {
    issues.push(issue('SCALE_NON_POSITIVE', 'error', 'frame/scale', `缩放分量必须为正，收到 [${sx}, ${sy}, ${sz}]`))
    return issues
  }
  const outOfRange = [sx, sy, sz].some((value) => value < SCALE_MIN || value > SCALE_MAX)
  if (outOfRange) {
    issues.push(
      issue(
        'SCALE_OUT_OF_RANGE',
        'error',
        'frame/scale',
        `缩放分量必须落在 [${SCALE_MIN}, ${SCALE_MAX}]，收到 [${sx}, ${sy}, ${sz}]`
      )
    )
    return issues
  }

  const maxAbs = Math.max(sx, sy, sz)
  const uniform = Math.abs(sx - sy) / maxAbs <= 1e-9 && Math.abs(sy - sz) / maxAbs <= 1e-9

  if (uniform) {
    /**
     * I16 / 02 §5.7⑤：**参数化部件不该用 `frame.scale` 表达尺寸**，尺寸只能走 `params`。
     *
     * 这不只是"风格约定"，它会制造假警告（与 05 的守卫同名同义）：
     * 05 的世界盒/锚点自检**有意忽略 `frame.scale`**（沿用 I15/I16），而几何侧按 `params`
     * 精确重建；一旦参数化部件带 scale，两边就得到不同大小的盒子 →
     * `CHK-BBOX-00`（变换约定不一致）与 `CHK-ORIGIN-00`（锚点在包围盒外）会误报成"数据错"。
     *
     * 因此等比也**不再静默通过**：给 `W_SCHEMA_FRAME_SCALE` 警告。非等比仍按分组报 error。
     *
     * 与 05 的**分层关系**（交换校验 2026-11-20 定案，不再请 01 裁定优先级）：
     * - 本函数在 `component.set_frame` **事务前**跑 → 拦住"用户编辑时正往坑里走"，此时阻断最便宜；
     * - 05 的守卫在**加载 / design.validate** 时跑 → 拦住"手改文件 / 外部导入 / AI 命令 / 旧版本
     *   写出的文档"，这些路径**根本不经过**本函数。
     * 两层各补一个盲区，任一静默都会留下漏洞，所以**两层都保留**，只把措辞改成互相指名，
     * 避免用户以为系统在重复报同一个错。
     */
    const parameterised = options.parameterised ?? !options.hasAssetOverride
    if (parameterised && !scaleIsIdentity(scale)) {
      issues.push(
        issue(
          'W_SCHEMA_FRAME_SCALE',
          'warning',
          'frame/scale',
          'I16：参数化部件的尺寸请走 params，`frame.scale` 只用于"无参数化模型的导入资产"；' +
            '带 scale 会让几何按 params 重建、校验按 frame 变形的两套尺寸互相矛盾（CHK-BBOX-00 / CHK-ORIGIN-00 会误报）。' +
            '【本条是**提交时**的即时提示；文档级复查（手改文件 / 导入 / AI 命令等绕过提交预检的路径）' +
            '可能再报一次同码警告 W_SCHEMA_FRAME_SCALE，属预期，不是重复报错】'
        )
      )
    }
    return issues
  }

  const group = options.hasAssetOverride ? 'C' : scaleGroupFor(type, options.templateId)
  if (group === 'C') {
    issues.push(
      issue(
        'SCALE_NON_UNIFORM_ASSET',
        'error',
        'frame/scale',
        '导入资产只允许等比缩放；单位归一化请写进 asset.normalization.scaleToMm，不要写进 frame.scale'
      )
    )
    return issues
  }
  if (group === 'B') {
    const suggestions = SUGGESTED_PARAMS_BY_KEY[type] ?? []
    issues.push(
      issue(
        'NON_UNIFORM_SCALE_USE_PARAMETERS',
        'error',
        'frame/scale',
        `部件类型 \`${type}\` 的形状由参数定义，不允许用 scale 顶替；请改参数：${
          suggestions.length > 0 ? suggestions.join(' / ') : '见模板参数表'
        }`
      )
    )
    return issues
  }
  issues.push(
    issue(
      'NON_UNIFORM_SCALE_FORBIDDEN',
      'error',
      'frame/scale',
      `部件类型 \`${type}\` 禁止非等比缩放：会破坏桨盘圆度/涵道同心度/转轴正交性，且视觉上看不出来`
    )
  )
  return issues
}

/** `scale ≠ 1` 的部件不参与几何重建，导出前必须 bake 或还原为 1（02 §5.7 实现约束①）。 */
export function scaleIsIdentity(scale: Vec3 | undefined): boolean {
  if (!scale) return true
  return Math.abs(scale[0] - 1) <= 1e-12 && Math.abs(scale[1] - 1) <= 1e-12 && Math.abs(scale[2] - 1) <= 1e-12
}

/** 把三向缩放夹紧为等比（`W_NONUNIFORM_REJECTED` 的兜底路径，取三向平均）。 */
export function clampToUniform(scale: Vec3): Vec3 {
  const n = normalizeV3([Math.abs(scale[0]), Math.abs(scale[1]), Math.abs(scale[2])])
  const mean = (Math.abs(scale[0]) + Math.abs(scale[1]) + Math.abs(scale[2])) / 3
  return n ? [mean, mean, mean] : [1, 1, 1]
}
