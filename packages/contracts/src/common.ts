/**
 * FastLDA 契约 · 全局常量的**补充**部分。
 *
 * 命名冲突说明（避免两套真相）：
 * - 单位、轴系、glTF 换算的**权威定义在 `units.ts`**，本文件只补充它没有的辅助量；
 * - schema 家族常量在 `design.ts`；本文件只补充尚未定义的两族（`ai-context` / `history`）；
 * - 本文件**不重复导出** `UNITS` / `AXES` / `Vec3` / `DESIGN_SCHEMA`，请直接从 `units.ts` /
 *   `design.ts` 引用，或从 `index.ts` 的汇总出口引用。
 *
 * 本文件禁止任何 I/O、时钟、随机与环境全局（06 §4.1 R-B）。
 */
import type { Vec3 } from './units.js';
import { MM_TO_M } from './units.js';

// ───────────────────────────── 角度符号（01 §5.6.4 末尾权威表） ─────────────────────────────

/**
 * 上反 / 扭转 / 安装角 / 后掠的符号约定。02 与 07 的生成器必须调用这里的常量，
 * 不得各自写死 `±1` —— 这是"两边各自算对、拼起来却镜像/反向"的典型来源。
 */
export const ANGLE_SIGN = Object.freeze({
  /** 上反：梢部向上为正 → 右侧翼（展向 +Y）绕 **+X** 轴转 `+dihedralDeg`。 */
  dihedral: 1,
  /** 扭转：前缘上抬为正 → 绕展向轴 **+Y** 转 `−twistDeg`。 */
  twist: -1,
  /** 安装角：前缘上抬为正 → 绕 **+Y** 转 `−incidenceDeg`（属 params，不写 frame）。 */
  incidence: -1,
  /** 后掠：向后为正（07 锁定"以 1/4 弦线后掠"）。 */
  sweep: 1
} as const);

// ───────────────────────────── glTF 换算矩阵（D14 可验证形式） ─────────────────────────────

/** 内部系 → glTF 系的 3×3 换算矩阵（行主序，含 mm→m 缩放）。 */
export function gltfTransformMatrix(): readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number
] {
  // row0: x_g =  x/1000 → [ MM_TO_M,       0,       0 ]
  // row1: y_g =  z/1000 → [      0,        0, MM_TO_M ]
  // row2: z_g = −y/1000 → [      0,  −MM_TO_M,      0 ]
  return Object.freeze([
    MM_TO_M, 0, 0,
    0, 0, MM_TO_M,
    0, -MM_TO_M, 0
  ]) as readonly [number, number, number, number, number, number, number, number, number];
}

/** 3×3 行列式（行主序输入）。glTF 换算必须为 `+1`（纯旋转，无镜像，AC-42）。 */
export function determinant3(m: readonly number[]): number {
  const a = m[0] ?? 0;
  const b = m[1] ?? 0;
  const c = m[2] ?? 0;
  const d = m[3] ?? 0;
  const e = m[4] ?? 0;
  const f = m[5] ?? 0;
  const g = m[6] ?? 0;
  const h = m[7] ?? 0;
  const i = m[8] ?? 0;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

/** 把矩阵作用到一个 mm 向量上（结果单位 m）。用于断言矩阵与 `mmZUpToGltfYUp` 一致。 */
export function applyMatrix3(m: readonly number[], v: Vec3): Vec3 {
  const [x, y, z] = v;
  return [
    (m[0] ?? 0) * x + (m[1] ?? 0) * y + (m[2] ?? 0) * z,
    (m[3] ?? 0) * x + (m[4] ?? 0) * y + (m[5] ?? 0) * z,
    (m[6] ?? 0) * x + (m[7] ?? 0) * y + (m[8] ?? 0) * z
  ];
}

// ───────────────────────────── 浮点比较 ─────────────────────────────

/** 内核里所有"是否相等"的判定共用这一个容差。 */
export const EPSILON = 1e-9;

/** 数值近似相等。 */
export function nearlyEqual(a: number, b: number, epsilon = EPSILON): boolean {
  return Math.abs(a - b) <= epsilon;
}

/** 是否是有限数（含 `-0` 的容忍：`Number.isFinite(-0) === true`，符合预期）。 */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// ───────────────────────────── schema 家族（补充） ─────────────────────────────

/** AI 上下文家族（瞬时对象，不迁移；定义由 AI 接入领域给出）。 */
export const AI_CONTEXT_SCHEMA = 'fastlda.ai-context/v1' as const;
/** 历史导出（审计/教学回放）家族，可选功能。 */
export const HISTORY_EXPORT_SCHEMA = 'fastlda.history/v1' as const;
/** 项目包 `meta.json` 家族。 */
export const PROJECT_META_SCHEMA = 'fastlda.meta/v1' as const;

// ───────────────────────────── 内核默认阈值（01 §5.5.1 / §6.6 / §6.9） ─────────────────────────────

/** 历史栈深度上限默认值（`[待验证]`）。 */
export const HISTORY_LIMIT_DEFAULT = 100;
/** 相邻同 mergeKey 事务的历史合并窗口默认值（`[待验证]`）。 */
export const MERGE_WINDOW_MS_DEFAULT = 500;
/** 自动保存去抖默认值（`[待验证]`）。 */
export const AUTOSAVE_DEBOUNCE_MS_DEFAULT = 800;
/** 崩溃恢复快照保留份数默认值（`[待验证]`）。 */
export const RECOVERY_SNAPSHOT_LIMIT = 5;

// ───────────────────────────── 项目包固定条目（01 §6.5.1） ─────────────────────────────

/** `.fastlda`（ZIP）内的固定条目名：ASCII、正斜杠、不含时间戳与用户路径。 */
export const PROJECT_ENTRY = Object.freeze({
  design: 'design.json',
  meta: 'meta.json',
  ui: 'ui.json',
  preview: 'preview.png',
  licenses: 'LICENSE-THIRD-PARTY.txt',
  assetsDir: 'assets/'
} as const);
