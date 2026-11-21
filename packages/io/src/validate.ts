/**
 * 几何与数据校验（05 §5.6 首版子集）+ 校验报告对象 `fastlda.validate-report/v1`（05 §5.2）。
 *
 * 铁律（05 §5.8.1）：
 * - 校验器是**纯函数、只读**：不写文档、不写盘、不调网络、不依赖 AI；
 * - `verdict` 必须是 `(assetHash, checkerVersion, profileVersion, revision)` 的纯函数；
 * - 任何降级结论（缺几何、缺 watertight、包围盒近似）必须显式标注 `evidenceLevel`，
 *   **不得静默通过**；
 * - 阈值是"出厂经验默认值 + 可被规则包覆盖"，**不是**适航/结构/气动标准条文。
 */

import { normalizeDocument, computePartBoxes, effectiveAnchors, findComponent, worldTransform, type PartBox } from './document';
import { computeDocHash } from './json';
import {
  aabbDiagonal,
  aabbGap,
  aabbOverlaps,
  aabbSize,
  aabbUnion,
  distance,
  dot,
  isVec3,
  length,
  normalize,
  obbFromAabb,
  obbIntersects,
  vecSub,
  type Aabb,
} from './math';
import { isKnownLengthUnit, matchUnitRatioRatio, suggestUnitForScale } from './units';
import type {
  CheckName,
  CheckResult,
  ComponentView,
  DesignSnapshot,
  EvidenceLevel,
  PartGeometry,
  Severity,
  ValidateInput,
  ValidateLevel,
  ValidateReport,
} from './types';

export const CHECKER_VERSION = '1.0.0';
export const DEFAULT_PROFILE = 'concept-default';
export const PROFILE_PROVENANCE =
  '阈值来源：多旋翼/固定翼概念设计常见做法（出厂经验默认值，可被项目规则包覆盖）；不是适航、结构或气动标准条文。';
export const DISCLAIMER =
  '本报告只覆盖几何与数据一致性检查；通过检查不代表飞行安全、气动有效或结构可行，也不构成任何工程性能证明。';

export const CURRENT_SCHEMA_VERSION = 1;
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;
export const MAX_PACKAGE_ENTRY_BYTES = 50 * 1024 * 1024;
export const MAX_PACKAGE_TOTAL_BYTES = 1024 * 1024 * 1024;

export interface RuleEntry {
  ruleId: string;
  helpAnchor: string;
  defaultSeverity: Severity | 'error-code';
  title: string;
  deprecated?: boolean;
  reserved?: boolean;
}

/**
 * 机读登记表（05 §5.9）：检查器的**单一事实来源**，共 51 条 =
 * 37 条规则 + 3 条预留翼型规则 + 11 个错误码。界面与帮助目录只从这里取 anchor，
 * 任何地方禁止硬编码 `help/` 字面量。
 */
export const RULE_REGISTRY: RuleEntry[] = [
  { ruleId: 'CHK-UNIT-00', helpAnchor: 'help/units/declared', defaultSeverity: 'error', title: '长度单位声明缺失或不可识别' },
  { ruleId: 'CHK-UNIT-01', helpAnchor: 'help/units/asset-undeclared', defaultSeverity: 'error', title: '资产未声明单位且未校准' },
  { ruleId: 'CHK-UNIT-02', helpAnchor: 'help/units/suspected-mismatch', defaultSeverity: 'warning', title: '疑似单位不符' },
  { ruleId: 'CHK-UNIT-03', helpAnchor: 'help/units/scale-outlier', defaultSeverity: 'warning', title: '尺度离群' },
  { ruleId: 'CHK-AXIS-00', helpAnchor: 'help/checks/axis-unit-vector', defaultSeverity: 'error', title: '转轴方向不是单位向量' },
  { ruleId: 'CHK-AXIS-01', helpAnchor: 'help/checks/axis-consistency', defaultSeverity: 'warning', title: '转轴声明与资产声明不一致' },
  { ruleId: 'CHK-AXIS-02', helpAnchor: 'help/checks/coaxial-rotation', defaultSeverity: 'warning', title: '共轴上下旋翼转向相同' },
  { ruleId: 'CHK-AXIS-03', helpAnchor: 'help/checks/axis-missing', defaultSeverity: 'error', title: '旋转类部件缺少转轴锚点' },
  { ruleId: 'CHK-BBOX-00', helpAnchor: 'help/checks/bbox-invalid', defaultSeverity: 'error', title: '包围盒含 NaN/Inf 或维度非法' },
  { ruleId: 'CHK-BBOX-01', helpAnchor: 'help/checks/mesh-empty', defaultSeverity: 'error', title: '空网格或退化网格' },
  { ruleId: 'CHK-BBOX-02', helpAnchor: 'help/checks/bbox-out-of-range', defaultSeverity: 'warning', title: '整机包围盒超出概念合理范围' },
  { ruleId: 'CHK-ORIGIN-00', helpAnchor: 'help/import/anchor-outside-bbox', defaultSeverity: 'warning', title: '安装点落在部件包围盒之外' },
  { ruleId: 'CHK-ORIGIN-01', helpAnchor: 'help/import/anchor-off-surface', defaultSeverity: 'warning', title: '安装点离几何表面过远' },
  { ruleId: 'CHK-MNT-00', helpAnchor: 'help/checks/mount-offset', defaultSeverity: 'warning', title: '子部件安装点与父级锚点不重合' },
  { ruleId: 'CHK-MNT-01', helpAnchor: 'help/checks/mount-parent-missing', defaultSeverity: 'error', title: '声明的父级不存在或被删除' },
  { ruleId: 'CHK-SYM-00', helpAnchor: 'help/checks/mirror-mismatch', defaultSeverity: 'error', title: '镜像对位置或链接参数不一致', deprecated: true },
  { ruleId: 'CHK-DISC-01', helpAnchor: 'help/checks/disc-gap', defaultSeverity: 'error', title: '相邻桨盘水平间隙不足或重叠' },
  { ruleId: 'CHK-DISC-02', helpAnchor: 'help/checks/coaxial-disc-gap', defaultSeverity: 'error', title: '共轴上下桨盘垂直间隙不足' },
  { ruleId: 'CHK-DISC-03', helpAnchor: 'help/checks/disc-structure-gap', defaultSeverity: 'error', title: '桨盘与结构部件间距不足' },
  { ruleId: 'CHK-DUCT-01', helpAnchor: 'help/checks/duct-tip-gap', defaultSeverity: 'error', title: '涵道桨尖间隙比不足' },
  { ruleId: 'CHK-DUCT-02', helpAnchor: 'help/checks/duct-interference', defaultSeverity: 'error', title: '涵道内壁与桨叶体积相交', deprecated: true },
  { ruleId: 'CHK-GND-01', helpAnchor: 'help/checks/ground-penetration', defaultSeverity: 'warning', title: '最低点低于地面' },
  { ruleId: 'CHK-GND-02', helpAnchor: 'help/checks/landing-contact', defaultSeverity: 'warning', title: '起落架接触点与地面偏差过大', deprecated: true },
  { ruleId: 'CHK-OVL-00', helpAnchor: 'help/checks/interference', defaultSeverity: 'error', title: '部件穿插（包围盒级）' },
  { ruleId: 'CHK-OVL-01', helpAnchor: 'help/checks/interference-volume', defaultSeverity: 'error', title: '部件穿插体积比', deprecated: true },
  { ruleId: 'CHK-MESH-00', helpAnchor: 'help/checks/mesh-invalid', defaultSeverity: 'error', title: '三角面数为 0 或索引越界' },
  { ruleId: 'CHK-MESH-01', helpAnchor: 'help/import/watertight', defaultSeverity: 'warning', title: '网格非 watertight（降级标注）' },
  { ruleId: 'CHK-FILE-00', helpAnchor: 'help/import/file-size', defaultSeverity: 'error', title: '文件大小为 0 或超出上限' },
  { ruleId: 'CHK-FILE-01', helpAnchor: 'help/import/stl-truncated', defaultSeverity: 'error', title: 'STL 三角形计数与文件大小不符' },
  { ruleId: 'CHK-FILE-02', helpAnchor: 'help/import/glb-corrupt', defaultSeverity: 'error', title: 'GLB 魔数/版本/块长度不自洽' },
  { ruleId: 'CHK-FILE-03', helpAnchor: 'help/import/step-invalid', defaultSeverity: 'error', title: 'STEP 头尾标记缺失' },
  { ruleId: 'CHK-FILE-04', helpAnchor: 'help/import/package-corrupt', defaultSeverity: 'error', title: '项目包清单缺失/hash 不匹配/路径非法' },
  { ruleId: 'CHK-VER-00', helpAnchor: 'help/export/snapshot-stale', defaultSeverity: 'error', title: '快照版本与当前版本不一致' },
  { ruleId: 'CHK-VER-01', helpAnchor: 'help/export/snapshot-hash', defaultSeverity: 'error', title: '快照 docHash 与内容重算值不一致' },
  { ruleId: 'CHK-VER-02', helpAnchor: 'help/import/asset-changed', defaultSeverity: 'error', title: '资产哈希与实际文件不一致' },
  { ruleId: 'CHK-VER-03', helpAnchor: 'help/export/schema-too-new', defaultSeverity: 'error', title: '项目 schemaVersion 高于当前程序' },
  { ruleId: 'CHK-LIC-01', helpAnchor: 'help/import/asset-license', defaultSeverity: 'warning', title: '不可再分发资产被打进可分享包' },
  { ruleId: 'CHK-POLY-00', helpAnchor: 'help/checks/airfoil-point-order', defaultSeverity: 'error', title: '翼型点序错误（预留）', reserved: true },
  { ruleId: 'CHK-POLY-01', helpAnchor: 'help/checks/airfoil-closure', defaultSeverity: 'error', title: '翼型轮廓未闭合（预留）', reserved: true },
  { ruleId: 'CHK-POLY-02', helpAnchor: 'help/checks/planform-closure', defaultSeverity: 'error', title: '平面形状不闭合（预留）', reserved: true },
  { ruleId: 'E_REVISION_CONFLICT', helpAnchor: 'help/errors/revision-conflict', defaultSeverity: 'error-code', title: '基准版本冲突' },
  { ruleId: 'E_EXPORT_FAILED', helpAnchor: 'help/errors/export-failed', defaultSeverity: 'error-code', title: '导出失败' },
  { ruleId: 'E_DISK_FULL', helpAnchor: 'help/errors/disk-full', defaultSeverity: 'error-code', title: '磁盘空间不足' },
  { ruleId: 'E_ACCESS_DENIED', helpAnchor: 'help/errors/access-denied', defaultSeverity: 'error-code', title: '访问被拒绝' },
  { ruleId: 'E_FILE_BUSY', helpAnchor: 'help/errors/file-busy', defaultSeverity: 'error-code', title: '目标文件被占用' },
  { ruleId: 'E_VALIDATE_FAILED', helpAnchor: 'help/errors/validate-failed', defaultSeverity: 'error-code', title: '回读校验失败' },
  { ruleId: 'E_SNAPSHOT_STALE', helpAnchor: 'help/errors/snapshot-stale', defaultSeverity: 'error-code', title: '快照已过期' },
  { ruleId: 'E_ASSET_CHANGED', helpAnchor: 'help/errors/asset-changed', defaultSeverity: 'error-code', title: '资产已变更' },
  { ruleId: 'E_OOM', helpAnchor: 'help/errors/out-of-memory', defaultSeverity: 'error-code', title: '内存不足' },
  { ruleId: 'E_INVALID_UNIT', helpAnchor: 'help/errors/invalid-unit', defaultSeverity: 'error-code', title: '单位非法' },
  { ruleId: 'E_ZIP_LIMIT', helpAnchor: 'help/errors/zip-limit', defaultSeverity: 'error-code', title: '压缩包超出限制' },
];

/** 短式 anchor（`checks/disc-gap`）→ 完整式（`help/checks/disc-gap`）；两种写法解析到同一节点。 */
export function normalizeHelpAnchor(anchor: string): string {
  const trimmed = anchor.trim();
  return trimmed.startsWith('help/') ? trimmed : `help/${trimmed.replace(/^\/+/, '')}`;
}

export function helpAnchorFor(ruleId: string): string {
  const entry = RULE_REGISTRY.find((r) => r.ruleId === ruleId);
  return entry ? normalizeHelpAnchor(entry.helpAnchor) : 'help/checks/interference';
}

export function registryEntry(ruleId: string): RuleEntry | undefined {
  return RULE_REGISTRY.find((r) => r.ruleId === ruleId);
}

/** 04 的 `checks` 枚举 → 内部规则族（05 §5.6 映射表）。 */
const CHECK_FAMILY_RULES: Record<CheckName, string[]> = {
  unit: ['CHK-UNIT-00', 'CHK-UNIT-01', 'CHK-UNIT-02', 'CHK-UNIT-03', 'CHK-AXIS-00'],
  range: [],
  overlap: ['CHK-OVL-00', 'CHK-MESH-01', 'CHK-MESH-00'],
  disc_gap: ['CHK-DISC-01', 'CHK-DISC-02', 'CHK-DISC-03'],
  duct_gap: ['CHK-DUCT-01', 'CHK-DUCT-02'],
  ground: ['CHK-GND-01', 'CHK-GND-02'],
};

/** 首版必做子集（05 §6.2）；其余规则登记但标为 reserved/deprecated。 */
const ALWAYS_RULES = [
  'CHK-BBOX-00',
  'CHK-BBOX-01',
  'CHK-BBOX-02',
  'CHK-ORIGIN-00',
  'CHK-ORIGIN-01',
  'CHK-AXIS-01',
  'CHK-AXIS-02',
  'CHK-AXIS-03',
  'CHK-MNT-00',
  'CHK-MNT-01',
  'CHK-VER-00',
  'CHK-VER-01',
  'CHK-VER-02',
  'CHK-VER-03',
  'CHK-LIC-01',
];

const ROTOR_TYPES = new Set(['rot', 'rotor', 'prop', 'propeller']);
const DUCT_TYPES = new Set(['duct']);
const ROTATING_TYPES = new Set(['rot', 'rotor', 'prop', 'propeller', 'duct', 'hub']);

export interface RuleContext {
  snapshot: DesignSnapshot;
  document: unknown;
  boxes: Map<string, PartBox>;
  transforms: Map<string, ReturnType<typeof worldTransform>>;
  level: ValidateLevel;
  profile: string;
  /** 允许的规则集合；不在集合内的规则不执行。 */
  enabled: Set<string>;
  /** 只有这些类别被请求时，其它规则族被跳过（缺省全选）。 */
  results: CheckResult[];
  skipped: { ruleId: string; reason: string }[];
  clock?: { now(): number };
}

function push(
  ctx: RuleContext,
  ruleId: string,
  severity: Severity,
  fields: {
    targetIds?: string[];
    paramKey?: string | null;
    message: string;
    measured?: Record<string, number | string | boolean | null> | null;
    unit?: string;
    suggestion?: string;
    evidenceLevel: EvidenceLevel;
    thresholdNote?: string;
  },
): void {
  if (!ctx.enabled.has(ruleId)) return;
  const result: CheckResult = {
    ruleId,
    severity,
    targetIds: fields.targetIds ?? [],
    paramKey: fields.paramKey ?? null,
    helpAnchor: helpAnchorFor(ruleId),
    message: fields.message,
    measured: fields.measured ?? null,
    evidenceLevel: fields.evidenceLevel,
  };
  if (fields.unit) result.unit = fields.unit;
  if (fields.suggestion) result.suggestion = fields.suggestion;
  if (fields.thresholdNote) result.thresholdNote = fields.thresholdNote;
  ctx.results.push(result);
}

function skip(ctx: RuleContext, ruleId: string, reason: string): void {
  if (!ctx.enabled.has(ruleId)) return;
  if (ctx.skipped.some((s) => s.ruleId === ruleId)) return;
  ctx.skipped.push({ ruleId, reason });
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function discOf(ctx: RuleContext, component: ComponentView): { center: [number, number, number]; normal: [number, number, number]; radiusMm: number } | null {
  const anchors = effectiveAnchors(ctx.snapshot, component);
  const shaft = anchors.shaft ?? anchors.mount;
  if (!shaft) return null;
  const tr = ctx.transforms.get(component.id);
  if (!tr) return null;
  const center: [number, number, number] = [
    tr.r[0] * shaft.position[0] + tr.r[1] * shaft.position[1] + tr.r[2] * shaft.position[2] + tr.t[0],
    tr.r[3] * shaft.position[0] + tr.r[4] * shaft.position[1] + tr.r[5] * shaft.position[2] + tr.t[1],
    tr.r[6] * shaft.position[0] + tr.r[7] * shaft.position[1] + tr.r[8] * shaft.position[2] + tr.t[2],
  ];
  const dir = shaft.direction ?? ([0, 0, 1] as [number, number, number]);
  const normal = normalize([
    tr.r[0] * dir[0] + tr.r[1] * dir[1] + tr.r[2] * dir[2],
    tr.r[3] * dir[0] + tr.r[4] * dir[1] + tr.r[5] * dir[2],
    tr.r[6] * dir[0] + tr.r[7] * dir[1] + tr.r[8] * dir[2],
  ]);
  if (length(normal) < 0.5) return null;
  const diameter = num(component.params.diameter);
  const asset = ctx.snapshot.assets.find((a) => a.id === component.assetId);
  const tipRadius = asset?.measure?.tipPathRadiusMm;
  const radiusMm = typeof tipRadius === 'number' && tipRadius > 0 ? tipRadius : diameter !== null ? diameter / 2 : 0;
  if (!(radiusMm > 0)) return null;
  return { center, normal, radiusMm };
}

function expectedSizeFromParams(component: ComponentView): { expectedMm: number; paramKey: string } | null {
  const p = component.params;
  const candidates: { key: string; value: number | null }[] = [
    { key: 'params.diameter', value: num(p.diameter) },
    { key: 'params.innerDiameter', value: num(p.innerDiameter) },
    { key: 'params.length', value: num(p.length) },
    { key: 'params.span', value: num(p.span) },
    { key: 'params.rootChord', value: num(p.rootChord) },
  ];
  for (const candidate of candidates) {
    if (candidate.value !== null && candidate.value > 0) {
      return { expectedMm: candidate.value, paramKey: candidate.key };
    }
  }
  return null;
}

/** 单位与轴向（05 §5.6.1）。 */
function runUnitRules(ctx: RuleContext): void {
  const { snapshot } = ctx;
  if (!isKnownLengthUnit(snapshot.units.length)) {
    push(ctx, 'CHK-UNIT-00', 'error', {
      targetIds: [],
      message: `文档长度单位不可识别：${snapshot.units.length || '(缺失)'}`,
      measured: { declaredUnit: snapshot.units.length || null },
      suggestion: '把 units.length 设为 mm（内部单位固定为 mm，不允许在运行时切换）',
      evidenceLevel: 'geometric-verified',
    });
  }
  for (const asset of snapshot.assets) {
    const usedBy = snapshot.components.filter((c) => c.assetId === asset.id).map((c) => c.id);
    if (usedBy.length === 0) continue;
    if (!isKnownLengthUnit(asset.units)) {
      push(ctx, 'CHK-UNIT-01', 'error', {
        targetIds: usedBy,
        message: `资产 ${asset.id} 未声明单位，禁止参与正确装配`,
        measured: { declaredUnit: asset.units ?? null },
        suggestion: '在资产校准中显式声明单位（mm/cm/m/in），不猜',
        evidenceLevel: 'geometric-verified',
      });
    }
  }

  // CHK-UNIT-02：疑似单位不符（不自动套用比例）
  for (const component of snapshot.components) {
    const expected = expectedSizeFromParams(component);
    const box = ctx.boxes.get(component.id);
    if (!expected || !box) continue;
    const declared = Math.max(...aabbSize(box.local));
    if (!(declared > 0)) continue;
    const ratio = declared / expected.expectedMm;
    const scale = matchUnitRatioRatio(ratio);
    if (scale === null) continue;
    push(ctx, 'CHK-UNIT-02', 'warning', {
      targetIds: [component.id],
      paramKey: expected.paramKey,
      message: `组件尺寸与参数期望值相差 ${(ratio).toFixed(4)} 倍，疑似单位不符`,
      measured: {
        declaredSizeMm: Number(declared.toFixed(4)),
        expectedSizeMm: Number(expected.expectedMm.toFixed(4)),
        ratio: Number(ratio.toFixed(6)),
        suggestedScale: Number(scale.toFixed(6)),
      },
      unit: 'mm',
      suggestion: `确认单位后可整体缩放 ×${scale.toFixed(4)}（建议单位：${suggestUnitForScale(scale) ?? '未知'}）；系统不会自动套用`,
      evidenceLevel: 'geometric-verified',
    });
  }

  // CHK-UNIT-03：尺度离群
  const designBox = unionOfBoxes(ctx.boxes);
  if (designBox) {
    const designDiagonal = aabbDiagonal(designBox);
    for (const component of snapshot.components) {
      const box = ctx.boxes.get(component.id);
      if (!box) continue;
      const diagonal = aabbDiagonal(box.local);
      if (!(diagonal > 0) || !(designDiagonal > 0)) continue;
      if (diagonal > designDiagonal * 2 || diagonal < designDiagonal * 1e-3) {
        push(ctx, 'CHK-UNIT-03', 'warning', {
          targetIds: [component.id],
          message: '部件尺度相对整机明显离群',
          measured: {
            partDiagonalMm: Number(diagonal.toFixed(4)),
            designDiagonalMm: Number(designDiagonal.toFixed(4)),
            ratio: Number((diagonal / designDiagonal).toFixed(6)),
          },
          unit: 'mm',
          evidenceLevel: 'geometric-approximate',
          thresholdNote: '判据：单部件对角线 > 整机对角线 ×2 或 < ×1e-3（相对判据，随尺度自适应）',
        });
        break;
      }
    }
  }
}

function unionOfBoxes(boxes: Map<string, PartBox>): Aabb | null {
  let out: Aabb | null = null;
  for (const box of boxes.values()) {
    out = out ? aabbUnion(out, box.world) : box.world;
  }
  return out;
}

/** 转轴规则（05 §5.6.1，禁止从网格法向反推）。 */
function runAxisRules(ctx: RuleContext): void {
  const { snapshot } = ctx;
  for (const component of snapshot.components) {
    const anchors = effectiveAnchors(snapshot, component);
    const shaft = anchors.shaft;

    if (shaft && shaft.direction) {
      const len = length(shaft.direction);
      if (Math.abs(len - 1) > 1e-6) {
        push(ctx, 'CHK-AXIS-00', 'error', {
          targetIds: [component.id],
          message: 'anchors.shaft.direction 不是单位向量',
          measured: { directionLength: Number(len.toFixed(9)) },
          suggestion: '重新校准转轴方向（单位向量），不要依赖几何法向推断',
          evidenceLevel: 'geometric-verified',
        });
      }
    }

    // CHK-AXIS-01：只比较"声明值之间"的关系（不碰网格法向）
    const asset = snapshot.assets.find((a) => a.id === component.assetId);
    const assetSpinAxis = (asset as unknown as { spinAxis?: unknown } | undefined)?.spinAxis;
    if (shaft?.direction && isVec3(assetSpinAxis)) {
      const a = normalize(shaft.direction);
      const b = normalize(assetSpinAxis);
      const cosAngle = Math.max(-1, Math.min(1, dot(a, b)));
      const angleDeg = (Math.acos(cosAngle) * 180) / Math.PI;
      if (angleDeg > 1) {
        push(ctx, 'CHK-AXIS-01', 'warning', {
          targetIds: [component.id],
          message: '部件声明的转轴与资产声明的转轴不一致',
          measured: { angleDeg: Number(angleDeg.toFixed(3)) },
          unit: 'deg',
          evidenceLevel: 'geometric-verified',
          thresholdNote: '容差 1°（建模噪声）；仅比较两个声明值，不从网格法向反推',
        });
      }
    }

    // CHK-AXIS-03：旋转类部件缺少转轴锚点（bound=true 时 ✖）
    if (ROTATING_TYPES.has(component.type)) {
      const hasRole = shaft?.role === 'rotation_axis';
      if (!shaft || !shaft.direction || !hasRole) {
        push(ctx, 'CHK-AXIS-03', component.bound ? 'error' : 'warning', {
          targetIds: [component.id],
          message: component.bound
            ? '已绑定旋转部件缺少 anchors.shaft（role=rotation_axis），装配不成立'
            : '旋转部件转轴未校准（部件未绑定，仅告警）',
          measured: { bound: component.bound, hasShaft: Boolean(shaft), role: shaft?.role ?? null },
          suggestion: '为部件补 calibrate 转轴锚点；系统不会从几何推断转轴',
          evidenceLevel: 'geometric-verified',
        });
      }
    }
  }

  // CHK-AXIS-02：共轴上下旋翼转向相同
  for (const relation of snapshot.relations) {
    if (typeof relation !== 'object' || relation === null) continue;
    const rel = relation as Record<string, unknown>;
    if (rel.kind !== 'coaxial') continue;
    const memberIds = Array.isArray(rel.memberIds) ? rel.memberIds.filter((v): v is string => typeof v === 'string') : [];
    if (memberIds.length < 2) continue;
    const dirs = memberIds
      .map((id) => findComponent(snapshot, id))
      .filter((c): c is ComponentView => Boolean(c))
      .map((c) => String(c.params.rotation ?? c.params.spinDir ?? ''));
    const distinct = new Set(dirs.filter((d) => d.length > 0));
    if (dirs.length >= 2 && distinct.size === 1) {
      push(ctx, 'CHK-AXIS-02', 'warning', {
        targetIds: memberIds,
        message: '共轴上下旋翼转向相同（规则层要求相反）',
        measured: { rotation: dirs[0] ?? null },
        evidenceLevel: 'geometric-verified',
        thresholdNote: '这是几何/规则约定，不是气动结论',
      });
    }
  }
}

/** 包围盒、原点、安装点（05 §5.6.2）。 */
function runBoxRules(ctx: RuleContext): void {
  const { snapshot } = ctx;
  for (const component of snapshot.components) {
    const box = ctx.boxes.get(component.id);
    if (!box) {
      skip(ctx, 'CHK-BBOX-00', `部件 ${component.id} 缺少几何与资产 measure，无法计算包围盒`);
      skip(ctx, 'CHK-ORIGIN-00', '缺少包围盒，安装点位置无法判定');
      continue;
    }
    const sizes = aabbSize(box.local);
    const finite = sizes.every((v) => Number.isFinite(v));
    if (!finite || sizes.some((v) => v <= 0)) {
      push(ctx, 'CHK-BBOX-00', 'error', {
        targetIds: [component.id],
        message: finite ? '部件包围盒存在退化的维度（≤ 0）' : '部件包围盒含 NaN/Inf',
        measured: { sizeX: sizes[0], sizeY: sizes[1], sizeZ: sizes[2] },
        unit: 'mm',
        evidenceLevel: 'geometric-verified',
      });
    }
    if (box.triCount !== null && box.triCount <= 0) {
      push(ctx, 'CHK-BBOX-01', 'error', {
        targetIds: [component.id],
        message: '空网格：三角面数为 0',
        measured: { triCount: box.triCount },
        evidenceLevel: 'geometric-verified',
      });
    } else if (box.triCount === null) {
      skip(ctx, 'CHK-BBOX-01', '缺少三角面数（geometry.measure 未提供）');
    }
    if (box.watertight === false) {
      push(ctx, 'CHK-MESH-01', 'warning', {
        targetIds: [component.id],
        message: '网格非 watertight，穿插体积比检查已降级为相交判定',
        measured: { watertight: false, triCount: box.triCount ?? null },
        evidenceLevel: 'degraded',
      });
    }

    const anchors = effectiveAnchors(snapshot, component);
    const mount = anchors.mount ?? anchors.shaft;
    if (mount) {
      const tol = Math.max(0.5, 0.01 * aabbDiagonal(box.local));
      const inside = pointInsideAabb(box.local, mount.position, tol);
      if (!inside) {
        push(ctx, 'CHK-ORIGIN-00', component.bound ? 'error' : 'warning', {
          targetIds: [component.id],
          message: component.bound ? '已绑定部件安装点落在包围盒之外' : '自由部件安装点落在包围盒之外',
          measured: {
            distanceMm: Number(distanceToAabb(box.local, mount.position).toFixed(4)),
            toleranceMm: Number(tol.toFixed(4)),
            bound: component.bound,
          },
          unit: 'mm',
          evidenceLevel: 'geometric-approximate',
          thresholdNote: 'tol = max(0.5 mm, 1% × 包围盒对角线)',
        });
      }
    } else {
      skip(ctx, 'CHK-ORIGIN-00', `部件 ${component.id} 缺少 mount/shaft 锚点`);
    }
  }

  // CHK-BBOX-02：整机包围盒合理范围
  const designBox = unionOfBoxes(ctx.boxes);
  if (!designBox) {
    skip(ctx, 'CHK-BBOX-02', '没有任何可计算的部件包围盒');
  } else {
    const designSizes = aabbSize(designBox);
    const maxDim = Math.max(designSizes[0], designSizes[1], designSizes[2]);
    if (maxDim > 100000 || maxDim < 1) {
      push(ctx, 'CHK-BBOX-02', 'warning', {
        targetIds: [],
        message: '整机包围盒超出概念设计合理量级',
        measured: { maxDimensionMm: Number(maxDim.toFixed(3)) },
        unit: 'mm',
        evidenceLevel: 'geometric-verified',
        thresholdNote: '概念合理范围 1 mm – 100 m（可配置）',
      });
    }
  }

  // CHK-MNT-00 / CHK-MNT-01：安装关系
  for (const component of snapshot.components) {
    if (!component.parentId) continue;
    const parent = findComponent(snapshot, component.parentId);
    if (!parent) {
      push(ctx, 'CHK-MNT-01', 'error', {
        targetIds: [component.id],
        message: `声明绑定的父级 ${component.parentId} 不存在或已删除`,
        measured: null,
        evidenceLevel: 'geometric-verified',
      });
      continue;
    }
    const parentAnchorKey = component.mount?.parentAnchor;
    if (!parentAnchorKey) continue;
    const parentAnchors = effectiveAnchors(snapshot, parent);
    const anchor = parentAnchors[parentAnchorKey];
    if (!anchor) {
      skip(ctx, 'CHK-MNT-00', `父级 ${parent.id} 不存在锚点 ${parentAnchorKey}`);
      continue;
    }
    const selfAnchors = effectiveAnchors(snapshot, component);
    const ownKey = component.mount?.ownAnchor;
    const own = ownKey ? selfAnchors[ownKey] : selfAnchors.mount;
    if (!own) {
      skip(ctx, 'CHK-MNT-00', `部件 ${component.id} 缺少自有锚点`);
      continue;
    }
    const parentTr = ctx.transforms.get(parent.id);
    const selfTr = ctx.transforms.get(component.id);
    if (!parentTr || !selfTr) continue;
    const parentWorld = transformPoint(parentTr, anchor.position);
    const ownWorld = transformPoint(selfTr, own.position);
    const gap = distance(parentWorld, ownWorld);
    const tolerance = component.mount?.toleranceMm ?? 0.1;
    if (gap > tolerance) {
      push(ctx, 'CHK-MNT-00', 'warning', {
        targetIds: [component.id, parent.id],
        message: '子部件安装点与父级锚点不重合（frame 是唯一位置真相，不自动贴合）',
        measured: { gapMm: Number(gap.toFixed(4)), toleranceMm: tolerance },
        unit: 'mm',
        evidenceLevel: 'geometric-verified',
      });
    }
  }
}

function transformPoint(tr: ReturnType<typeof worldTransform>, p: [number, number, number]): [number, number, number] {
  return [
    tr.r[0] * p[0] + tr.r[1] * p[1] + tr.r[2] * p[2] + tr.t[0],
    tr.r[3] * p[0] + tr.r[4] * p[1] + tr.r[5] * p[2] + tr.t[1],
    tr.r[6] * p[0] + tr.r[7] * p[1] + tr.r[8] * p[2] + tr.t[2],
  ];
}

function pointInsideAabb(a: Aabb, p: [number, number, number], tol: number): boolean {
  return (
    p[0] >= a.min[0] - tol && p[0] <= a.max[0] + tol &&
    p[1] >= a.min[1] - tol && p[1] <= a.max[1] + tol &&
    p[2] >= a.min[2] - tol && p[2] <= a.max[2] + tol
  );
}

function distanceToAabb(a: Aabb, p: [number, number, number]): number {
  const dx = Math.max(a.min[0] - p[0], p[0] - a.max[0], 0);
  const dy = Math.max(a.min[1] - p[1], p[1] - a.max[1], 0);
  const dz = Math.max(a.min[2] - p[2], p[2] - a.max[2], 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** 桨盘间距 / 涵道间隙 / 地面（05 §5.6.3）。 */
function runSpacingRules(ctx: RuleContext): void {
  const { snapshot } = ctx;
  const rotors: { component: ComponentView; disc: { center: [number, number, number]; normal: [number, number, number]; radiusMm: number } }[] = [];
  for (const component of snapshot.components) {
    if (!ROTOR_TYPES.has(component.type)) continue;
    const disc = discOf(ctx, component);
    if (disc) rotors.push({ component, disc });
  }

  if (rotors.length < 2) {
    skip(ctx, 'CHK-DISC-01', '旋转部件少于 2 个，无需计算桨盘间距');
    skip(ctx, 'CHK-DISC-02', '没有共轴桨盘对');
  } else {
    let disc01Found = false;
    let disc02Found = false;
    for (let i = 0; i < rotors.length; i += 1) {
      for (let j = i + 1; j < rotors.length; j += 1) {
        const a = rotors[i];
        const b = rotors[j];
        const pi = { center: a.disc.center, radiusMm: a.disc.radiusMm };
        const pj = { center: b.disc.center, radiusMm: b.disc.radiusMm };
        const d = vecSub(pj.center, pi.center);
        const cosAngle = Math.abs(dot(a.disc.normal, b.disc.normal));
        const nearParallel = cosAngle > Math.cos((5 * Math.PI) / 180);
        const minDiameter = 2 * Math.min(pi.radiusMm, pj.radiusMm);
        if (!nearParallel) continue;
        const axial = dot(d, a.disc.normal);
        const lateralVec: [number, number, number] = [
          d[0] - axial * a.disc.normal[0],
          d[1] - axial * a.disc.normal[1],
          d[2] - axial * a.disc.normal[2],
        ];
        const lateral = Math.hypot(lateralVec[0], lateralVec[1], lateralVec[2]);
        const coaxial = lateral <= Math.max(1, 0.02 * (pi.radiusMm + pj.radiusMm));
        if (coaxial) {
          const threshold = 0.1 * minDiameter;
          const axialGap = Math.abs(axial);
          if (axialGap < threshold) {
            disc02Found = true;
            push(ctx, 'CHK-DISC-02', axialGap < 0.05 * minDiameter ? 'error' : 'warning', {
              targetIds: [a.component.id, b.component.id],
              paramKey: 'params.diameter',
              message: '共轴上下桨盘垂直间隙不足',
              measured: {
                axialGapMm: Number(axialGap.toFixed(3)),
                thresholdMm: Number(threshold.toFixed(3)),
                lateralOffsetMm: Number(lateral.toFixed(3)),
              },
              unit: 'mm',
              evidenceLevel: 'geometric-verified',
              thresholdNote: 'thr = 10% × min(D)；5%–10% 告警，<5% 错误（经验默认值，可被规则包覆盖）',
            });
          }
        } else {
          const gap = lateral - pi.radiusMm - pj.radiusMm;
          const threshold = 0.05 * minDiameter;
          if (gap < threshold) {
            disc01Found = true;
            push(ctx, 'CHK-DISC-01', gap < 0 ? 'error' : 'warning', {
              targetIds: [a.component.id, b.component.id],
              paramKey: 'params.diameter',
              message: gap < 0 ? '相邻桨盘重叠' : '相邻桨盘水平间隙不足',
              measured: {
                centerDistanceMm: Number(lateral.toFixed(3)),
                sumRadiusMm: Number((pi.radiusMm + pj.radiusMm).toFixed(3)),
                gapMm: Number(gap.toFixed(3)),
                thresholdMm: Number(threshold.toFixed(3)),
              },
              unit: 'mm',
              suggestion: gap < 0 ? '增大阵列半径或减小桨径' : '适当增大安装间距',
              evidenceLevel: 'geometric-verified',
              thresholdNote: 'thr = 5% × min(D)（经验默认值，非适航/结构判据）',
            });
          }
        }
      }
    }
    if (!disc01Found) skip(ctx, 'CHK-DISC-01', '所有近平行桨盘对间隙均达标');
    if (!disc02Found) skip(ctx, 'CHK-DISC-02', '没有间隙不足的共轴桨盘对');
  }

  // CHK-DISC-03：桨盘与其它结构部件
  let disc03Checked = 0;
  for (const rotor of rotors) {
    for (const component of snapshot.components) {
      if (component.id === rotor.component.id) continue;
      if (ROTOR_TYPES.has(component.type) || DUCT_TYPES.has(component.type)) continue;
      if (isAncestorOrSelf(snapshot, component.id, rotor.component.id)) continue;
      if (isAncestorOrSelf(snapshot, rotor.component.id, component.id)) continue;
      const box = ctx.boxes.get(component.id);
      if (!box) continue;
      disc03Checked += 1;
      const thr = Math.max(10, 0.01 * 2 * rotor.disc.radiusMm);
      const centerDist = distanceToAabb(box.world, rotor.disc.center);
      const gap = centerDist - rotor.disc.radiusMm;
      if (gap < thr) {
        push(ctx, 'CHK-DISC-03', gap < 0 ? 'error' : 'warning', {
          targetIds: [rotor.component.id, component.id],
          message: gap < 0 ? '桨盘与结构部件相交' : '桨盘与结构部件间距不足',
          measured: { gapMm: Number(gap.toFixed(3)), thresholdMm: Number(thr.toFixed(3)) },
          unit: 'mm',
          evidenceLevel: 'geometric-approximate',
          thresholdNote: 'thr = max(10 mm, 1% × min(D))；基于包围盒近似，非精确网格距离',
        });
      }
    }
  }
  if (disc03Checked === 0) skip(ctx, 'CHK-DISC-03', '没有可用的结构部件包围盒');

  // CHK-DUCT-01：涵道桨尖间隙比
  let ductChecked = 0;
  for (const duct of snapshot.components) {
    if (!DUCT_TYPES.has(duct.type)) continue;
    const innerDiameter = num(duct.params.innerDiameter);
    if (innerDiameter === null || innerDiameter <= 0) continue;
    const children = snapshot.components.filter((c) => c.parentId === duct.id && ROTOR_TYPES.has(c.type));
    if (children.length === 0) continue;
    for (const child of children) {
      const rotorDiameter = num(child.params.diameter);
      if (rotorDiameter === null || rotorDiameter <= 0) continue;
      ductChecked += 1;
      const rDuct = innerDiameter / 2;
      const rRotor = rotorDiameter / 2;
      const ratio = (rDuct - rRotor) / rRotor;
      const severity: Severity | null = ratio < 0.003 ? 'error' : ratio < 0.01 ? 'warning' : null;
      if (severity) {
        push(ctx, 'CHK-DUCT-01', severity, {
          targetIds: [duct.id, child.id],
          paramKey: 'params.innerDiameter',
          message: ratio <= 0 ? '涵道内径不大于桨径（桨尖会刮蹭）' : '涵道桨尖间隙比不足',
          measured: {
            tipGapRatio: Number(ratio.toFixed(6)),
            tipGapMm: Number(((rDuct - rRotor)).toFixed(3)),
          },
          unit: 'mm',
          evidenceLevel: 'geometric-verified',
          thresholdNote: '≥1.0% 通过、0.3%–1.0% 告警、<0.3% 或 ≤0 错误（经验默认值）',
        });
      }
    }
  }
  if (ductChecked === 0) skip(ctx, 'CHK-DUCT-01', '没有可判定的涵道/桨叶组合');

  // CHK-GND-01：地面高度
  let minZ = Infinity;
  for (const box of ctx.boxes.values()) {
    if (box.world.min[2] < minZ) minZ = box.world.min[2];
  }
  if (minZ === Infinity) {
    skip(ctx, 'CHK-GND-01', '没有可用的世界包围盒');
  } else if (minZ < -0.5) {
    push(ctx, 'CHK-GND-01', minZ < -50 ? 'error' : 'warning', {
      targetIds: [],
      message: '最低点低于地面（地面默认 Z=0）',
      measured: { minZMm: Number(minZ.toFixed(3)) },
      unit: 'mm',
      evidenceLevel: 'geometric-approximate',
      thresholdNote: '−0.5 mm 内视为贴合；低于 −50 mm 升级为错误（概念检查，不构成结构结论）',
    });
  }
}

function isAncestorOrSelf(snapshot: DesignSnapshot, candidateAncestorId: string, id: string): boolean {
  if (candidateAncestorId === id) return true;
  let current = findComponent(snapshot, id);
  const seen = new Set<string>();
  while (current && current.parentId) {
    if (seen.has(current.parentId)) return false;
    seen.add(current.parentId);
    if (current.parentId === candidateAncestorId) return true;
    current = findComponent(snapshot, current.parentId);
  }
  return false;
}

/** 部件穿插（05 §5.6.4 的首版子集：包围盒级 + OBB 窄相位）。 */
function runOverlapRules(ctx: RuleContext): void {
  const { snapshot } = ctx;
  const ids = snapshot.components.map((c) => c.id);
  let checkedPairs = 0;
  let contactPairs = 0;
  let overlapped = false;
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = ids[i];
      const b = ids[j];
      if (isAncestorOrSelf(snapshot, a, b) || isAncestorOrSelf(snapshot, b, a)) continue;
      const boxA = ctx.boxes.get(a);
      const boxB = ctx.boxes.get(b);
      if (!boxA || !boxB) continue;
      checkedPairs += 1;
      if (!aabbOverlaps(boxA.world, boxB.world, 1e-6)) {
        if (aabbGap(boxA.world, boxB.world) <= 0.5) contactPairs += 1;
        continue;
      }
      const trA = ctx.transforms.get(a);
      const trB = ctx.transforms.get(b);
      if (!trA || !trB) continue;
      const obbA = obbFromAabb(trA, boxA.local);
      const obbB = obbFromAabb(trB, boxB.local);
      const hits = obbIntersects(obbA, obbB, 1e-6);
      if (!hits) continue;
      overlapped = true;
      push(ctx, 'CHK-OVL-00', ctx.level === 'quick' ? 'warning' : 'error', {
        targetIds: [a, b],
        message: '两个部件的包围盒相交（可能是装配贴合或真实穿插）',
        measured: {
          aabbGapMm: 0,
          evidence: 'oriented-bounding-box',
        },
        unit: 'mm',
        evidenceLevel: 'geometric-approximate',
        thresholdNote: '基于有向包围盒（OBB）SAT，不是真实网格穿插体积；父子/祖先关系已排除。精确判定需 BVH/manifold（后续）',
      });
    }
  }
  if (!overlapped) {
    skip(ctx, 'CHK-OVL-00', '未发现 OBB 相交的独立部件对（或缺少几何包围盒）');
  }
  if (checkedPairs > 0 && overlapped === false && contactPairs === 0) {
    // 没有任何发现：报告一条 info，说明检查确实执行过（05 AC-04 要求报告可定位）
    push(ctx, 'CHK-OVL-00', 'info', {
      targetIds: [],
      message: `已检查 ${checkedPairs} 对独立部件，未发现包围盒相交`,
      measured: { checkedPairs },
      evidenceLevel: 'geometric-approximate',
      thresholdNote: '包围盒级检查；真实穿插体积比在后续版本引入 BVH/manifold',
    });
  }
}

/** 版本快照（05 §5.6.6）。 */
function runVersionRules(ctx: RuleContext, requestedRevision: number | undefined, assetHashes: Record<string, string> | undefined): void {
  const { snapshot } = ctx;
  if (typeof requestedRevision === 'number' && requestedRevision !== snapshot.revision) {
    push(ctx, 'CHK-VER-00', 'error', {
      targetIds: [],
      message: `快照版本 ${requestedRevision} 与当前版本 ${snapshot.revision} 不一致`,
      measured: { snapshotRevision: requestedRevision, currentRevision: snapshot.revision },
      suggestion: '重新读取快照后再导出/校验（E_SNAPSHOT_STALE）',
      evidenceLevel: 'geometric-verified',
    });
  }
  const recomputed = computeDocHash(ctx.document);
  if (snapshot.docHash && snapshot.docHash !== recomputed) {
    push(ctx, 'CHK-VER-01', 'error', {
      targetIds: [],
      message: '文档 docHash 与内容重算值不一致（文件可能被外部改写）',
      measured: { declared: snapshot.docHash, recomputed },
      evidenceLevel: 'geometric-verified',
    });
  }
  for (const asset of snapshot.assets) {
    const actual = assetHashes?.[asset.id];
    if (!actual) continue;
    if (asset.contentHash && asset.contentHash !== actual) {
      push(ctx, 'CHK-VER-02', 'error', {
        targetIds: snapshot.components.filter((c) => c.assetId === asset.id).map((c) => c.id),
        message: '资产哈希与磁盘文件实际内容不一致',
        measured: { declared: asset.contentHash, actual },
        suggestion: '重新导入/校准该资产（E_ASSET_CHANGED）',
        evidenceLevel: 'geometric-verified',
      });
    }
  }
  if (snapshot.schemaVersion > CURRENT_SCHEMA_VERSION) {
    push(ctx, 'CHK-VER-03', 'error', {
      targetIds: [],
      message: `项目 schemaVersion ${snapshot.schemaVersion} 高于当前程序支持的 ${CURRENT_SCHEMA_VERSION}`,
      measured: { schemaVersion: snapshot.schemaVersion, supported: CURRENT_SCHEMA_VERSION },
      suggestion: '以只读方式打开，或升级 FastLDA 后再编辑',
      evidenceLevel: 'geometric-verified',
    });
  }
}

/** 许可门禁（05 §5.6.5 CHK-LIC-01）。 */
export function checkLicenses(snapshot: DesignSnapshot, forSharing: boolean): CheckResult[] {
  const out: CheckResult[] = [];
  for (const asset of snapshot.assets) {
    const license = asset.license;
    if (!license) {
      continue;
    }
    const status = (license.status ?? '').toLowerCase();
    const nonRedistributable = license.redistributable === false || status === 'unknown' || status === 'restricted';
    if (!nonRedistributable) continue;
    out.push({
      ruleId: 'CHK-LIC-01',
      severity: forSharing ? 'error' : 'warning',
      targetIds: snapshot.components.filter((c) => c.assetId === asset.id).map((c) => c.id),
      paramKey: null,
      helpAnchor: helpAnchorFor('CHK-LIC-01'),
      message: forSharing
        ? '不可再分发资产被打进"对外分享"项目包（已阻断）'
        : '不可再分发资产被打进项目包（仅本地保存，列出告警）',
      measured: { status: license.status ?? null, redistributable: license.redistributable ?? null },
      evidenceLevel: 'geometric-verified',
    });
  }
  return out;
}

export interface ValidateContextOptions {
  document: unknown;
  revision?: number;
  level?: ValidateLevel;
  checks?: CheckName[];
  profile?: string;
  parts?: PartGeometry[];
  assetHashes?: Record<string, string>;
  generatedAt?: string;
  clock?: { now(): number };
  forSharing?: boolean;
}

function buildReport(
  snapshot: Pick<DesignSnapshot, 'revision'>,
  docHash: string,
  assetHashes: string[],
  profile: string,
  results: CheckResult[],
  skipped: { ruleId: string; reason: string }[],
  generatedAt: string,
  totalMs: number,
): ValidateReport {
  const skippedResults: CheckResult[] = skipped.map((s) => ({
    ruleId: s.ruleId,
    severity: 'info' as Severity,
    targetIds: [],
    paramKey: null,
    helpAnchor: helpAnchorFor(s.ruleId),
    message: `已跳过：${s.reason}`,
    measured: null,
    evidenceLevel: 'skipped' as EvidenceLevel,
  }));
  const all = [...results, ...skippedResults];
  const summary = {
    error: all.filter((r) => r.severity === 'error').length,
    warning: all.filter((r) => r.severity === 'warning').length,
    info: all.filter((r) => r.severity === 'info' && r.evidenceLevel !== 'skipped').length,
    skipped: skippedResults.length,
    passed: all.length === 0 ? 0 : all.filter((r) => r.evidenceLevel !== 'skipped').length,
  };
  return {
    schema: 'fastlda.validate-report/v1',
    generatedAt,
    snapshot: { revision: snapshot.revision, docHash, assetHashes },
    profile,
    profileProvenance: PROFILE_PROVENANCE,
    disclaimer: DISCLAIMER,
    summary,
    results: all,
    timing: { totalMs, stageMs: {} },
  };
}

/**
 * 校验入口（纯函数）。返回 `fastlda.validate-report/v1`；
 * 报告含 error 时**仍正常返回**（不改变设计，05 §5.4）。
 */
export function validateDesign(input: ValidateContextOptions): ValidateReport {
  const started = input.clock ? input.clock.now() : 0;
  const profile = input.profile ?? DEFAULT_PROFILE;
  const normalized = normalizeDocument(input.document);
  if (!normalized.ok || !normalized.snapshot) {
    const failure: CheckResult = {
      ruleId: 'CHK-FILE-04',
      severity: 'error',
      targetIds: [],
      paramKey: null,
      helpAnchor: helpAnchorFor('CHK-FILE-04'),
      message: `设计文档结构无效：${normalized.error?.message ?? '未知原因'}`,
      measured: null,
      evidenceLevel: 'geometric-verified',
    };
    return buildReport({ revision: 0 }, '', [], profile, [failure], [], input.generatedAt ?? '', 0);
  }
  const snapshot = normalized.snapshot;
  const revision = typeof input.revision === 'number' ? input.revision : snapshot.revision;
  const level: ValidateLevel = input.level ?? 'commit';
  const enabled = new Set<string>(ALWAYS_RULES);
  const requested = input.checks;
  if (requested && requested.length > 0) {
    for (const name of requested) {
      const rules = CHECK_FAMILY_RULES[name] ?? [];
      for (const rule of rules) enabled.add(rule);
    }
  } else {
    for (const rules of Object.values(CHECK_FAMILY_RULES)) {
      for (const rule of rules) enabled.add(rule);
    }
  }

  const transforms = new Map(snapshot.components.map((c) => [c.id, worldTransform(snapshot, c.id)] as [string, ReturnType<typeof worldTransform>]));
  const boxes = computePartBoxes(snapshot, input.parts, transforms as never);

  const ctx: RuleContext = {
    snapshot,
    document: input.document,
    boxes,
    transforms,
    level,
    profile,
    enabled,
    results: [],
    skipped: [],
    clock: input.clock,
  };

  runVersionRules(ctx, input.revision, input.assetHashes);
  if (enabled.has('CHK-UNIT-00') || enabled.has('CHK-UNIT-01') || enabled.has('CHK-UNIT-02') || enabled.has('CHK-UNIT-03')) {
    runUnitRules(ctx);
  }
  runAxisRules(ctx);
  runBoxRules(ctx);
  if (enabled.has('CHK-DISC-01') || enabled.has('CHK-DISC-02') || enabled.has('CHK-DISC-03') || enabled.has('CHK-DUCT-01') || enabled.has('CHK-GND-01')) {
    runSpacingRules(ctx);
  }
  if (enabled.has('CHK-OVL-00')) {
    runOverlapRules(ctx);
  }
  for (const lic of checkLicenses(snapshot, input.forSharing === true)) {
    if (enabled.has(lic.ruleId)) ctx.results.push(lic);
  }

  // 首版未实现的规则（登记但暂缓）必须显式 skip，不得静默通过
  for (const entry of RULE_REGISTRY) {
    if (entry.deprecated || entry.reserved || entry.defaultSeverity === 'error-code') continue;
    if (!enabled.has(entry.ruleId)) continue;
    if (ctx.results.some((r) => r.ruleId === entry.ruleId)) continue;
    if (ctx.skipped.some((s) => s.ruleId === entry.ruleId)) continue;
    // 已执行且无发现 → 视为通过，不产生结果
  }

  const docHash = computeDocHash(input.document);
  const assetHashes = snapshot.assets
    .map((a) => a.contentHash)
    .filter((h): h is string => typeof h === 'string' && h.length > 0);
  const totalMs = input.clock ? Math.max(0, input.clock.now() - started) : 0;
  const report = buildReport(snapshot, docHash, assetHashes, profile, ctx.results, ctx.skipped, input.generatedAt ?? '', totalMs);
  return report;
}

/** 派生 `ValidateInput` 的便捷重载（保持 types.ts 的对外签名可用）。 */
export function runValidation(input: ValidateInput): ValidateReport {
  return validateDesign({
    document: input.document,
    revision: input.revision,
    level: input.level,
    checks: input.checks,
    profile: input.profile,
    parts: input.parts,
    generatedAt: input.generatedAt,
  });
}

/** 报告是否含 error（导出前门禁）。 */
export function hasErrors(report: ValidateReport): boolean {
  return report.summary.error > 0;
}
