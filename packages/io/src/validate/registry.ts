/**
 * 检查规则登记表（05 §5.9：**单一事实来源，容量固定 51 条**）。
 *
 * 三条纪律：
 * 1. `ruleId` 永久稳定、永不复用；废弃只在表里标 `deprecated`/`implemented:false`；
 * 2. 任何地方**不得硬编码 helpAnchor 字面量**（界面、帮助目录、报告都从这里取）；
 * 3. 表里 51 条 = 37 条规则 + 3 条预留翼型规则 + 11 个错误码。数量由测试锁定，
 *    少一条（死链）或多一条（未登记）都会让测试失败。
 */

export type CheckSeverity = 'error' | 'warning' | 'info'

export interface RuleRegistryEntry {
  /** 规则编号（不可复用） */
  ruleId: string
  /** 帮助锚点：完整式 `help/<域>/<项>` */
  helpAnchor: string
  /** 该规则"最坏情况"的默认级别（实际级别由判定结果决定） */
  defaultSeverity: CheckSeverity
  /** 一句话标题（帮助目录与报告共用） */
  title: string
  /** 是否首版实现（false = 暂缓/预留，报告中不会出现该 ruleId 的结果） */
  implemented: boolean
  /** 暂缓或预留的原因 */
  deferredReason?: string
  deprecated?: boolean
}

/** 帮助锚点允许的 5 个域（05 §5.9；界面内部域不得出现在检查结果里）。 */
export const HELP_DOMAINS = ['checks', 'units', 'import', 'export', 'errors'] as const

export type HelpDomain = (typeof HELP_DOMAINS)[number]

/** 短式（`checks/disc-gap`）与完整式（`help/checks/disc-gap`）必须解析到同一节点。 */
export function normalizeHelpAnchor(anchor: string): string {
  return anchor.startsWith('help/') ? anchor : `help/${anchor}`
}

export function helpDomainOf(anchor: string): HelpDomain | null {
  const normalized = normalizeHelpAnchor(anchor)
  const parts = normalized.split('/')
  if (parts.length < 3) return null
  const domain = parts[1] as HelpDomain
  return (HELP_DOMAINS as readonly string[]).includes(domain) ? domain : null
}

const rule = (
  ruleId: string,
  helpAnchor: string,
  defaultSeverity: CheckSeverity,
  title: string,
  deferredReason?: string
): RuleRegistryEntry => ({
  ruleId,
  helpAnchor: normalizeHelpAnchor(helpAnchor),
  defaultSeverity,
  title,
  implemented: deferredReason === undefined,
  ...(deferredReason === undefined ? {} : { deferredReason })
})

/** 37 条检查规则（顺序与 05 §5.9.1 表格一致，便于逐行核对）。 */
export const CHECK_RULES: readonly RuleRegistryEntry[] = [
  rule('CHK-UNIT-00', 'units/declared', 'error', '文档长度单位缺失或不认识'),
  rule('CHK-UNIT-01', 'units/asset-undeclared', 'error', '资产未声明单位且未校准'),
  rule('CHK-UNIT-02', 'units/suspected-mismatch', 'warning', '疑似单位不符（只给换算建议，不自动套用）'),
  rule('CHK-UNIT-03', 'units/scale-outlier', 'warning', '部件尺度相对整机离群'),

  rule('CHK-AXIS-00', 'checks/axis-unit-vector', 'error', '转轴方向不是单位向量'),
  rule('CHK-AXIS-01', 'checks/axis-consistency', 'warning', '转轴声明与桨盘法向不自洽'),
  rule('CHK-AXIS-02', 'checks/coaxial-rotation', 'warning', '共轴上下旋翼旋转方向相同'),
  rule('CHK-AXIS-03', 'checks/axis-missing', 'error', '旋转类部件缺转轴声明（禁止由网格推断）'),

  rule('CHK-BBOX-00', 'checks/bbox-invalid', 'error', '包围盒含 NaN/Inf 或维度非正'),
  rule('CHK-BBOX-01', 'checks/mesh-empty', 'error', '网格为空或全退化'),
  rule('CHK-BBOX-02', 'checks/bbox-out-of-range', 'warning', '整机包围盒超出概念合理量级'),

  rule('CHK-ORIGIN-00', 'import/anchor-outside-bbox', 'warning', '安装点在部件包围盒之外'),
  rule('CHK-ORIGIN-01', 'import/anchor-off-surface', 'warning', '安装点离几何表面过远（未做 BVH 时降级）'),

  rule('CHK-MNT-00', 'checks/mount-offset', 'warning', '子部件安装点与父级锚点偏差超差'),
  rule('CHK-MNT-01', 'checks/mount-parent-missing', 'error', '声明绑定但父级不存在'),

  rule('CHK-SYM-00', 'checks/mirror-mismatch', 'error', '镜像对位置或链接参数不一致', '暂缓：依赖 01 的链接语义定稿'),

  rule('CHK-DISC-01', 'checks/disc-gap', 'warning', '相邻桨盘水平间隙不足或重叠'),
  rule('CHK-DISC-02', 'checks/coaxial-disc-gap', 'warning', '共轴上下桨盘垂直间隙不足'),
  rule('CHK-DISC-03', 'checks/disc-structure-gap', 'warning', '桨盘与结构件最小距离不足'),

  rule('CHK-DUCT-01', 'checks/duct-tip-gap', 'warning', '涵道桨尖间隙比过小'),
  rule('CHK-DUCT-02', 'checks/duct-interference', 'error', '涵道内壁与桨叶体积相交', '暂缓：依赖深检（体积比）与 watertight 声明'),

  rule('CHK-GND-01', 'checks/ground-penetration', 'warning', '最低点低于地面'),
  rule('CHK-GND-02', 'checks/landing-contact', 'warning', '起落架接触点与地面偏差过大', '暂缓：不构成结构结论，首版仅保留规则位'),

  rule('CHK-OVL-00', 'checks/interference', 'warning', '部件相交或间隙不足（宽相位 AABB）'),
  rule('CHK-OVL-01', 'checks/interference-volume', 'error', '穿插体积比超阈值', '暂缓：依赖 02 的 watertight 声明与 manifold 内核'),

  rule('CHK-MESH-00', 'checks/mesh-invalid', 'error', '三角面数为 0 或索引越界'),
  rule('CHK-MESH-01', 'import/watertight', 'warning', '网格非 watertight（结论降级）'),

  rule('CHK-FILE-00', 'import/file-size', 'error', '文件大小为空/超上限'),
  rule('CHK-FILE-01', 'import/stl-truncated', 'error', 'STL 计数与文件大小不符（截断）'),
  rule('CHK-FILE-02', 'import/glb-corrupt', 'error', 'GLB 魔数/chunk/版本不自洽'),
  rule('CHK-FILE-03', 'import/step-invalid', 'error', 'STEP 头尾标记缺失'),
  rule('CHK-FILE-04', 'import/package-corrupt', 'error', '项目包清单缺失/哈希不符/路径不安全'),

  rule('CHK-VER-00', 'export/snapshot-stale', 'error', '导出快照版本已过期'),
  rule('CHK-VER-01', 'export/snapshot-hash', 'error', '快照 docHash 与重算值不一致'),
  rule('CHK-VER-02', 'import/asset-changed', 'error', '资产哈希与文件实际内容不一致'),
  rule('CHK-VER-03', 'export/schema-too-new', 'error', '文件 schemaVersion 高于当前程序'),

  rule('CHK-LIC-01', 'import/asset-license', 'warning', '不可再分发资产被打进可分享项目包')
]

/** 3 条预留翼型/轮廓规则（依赖 07，首版只占位，**不进结果**）。 */
export const RESERVED_RULES: readonly RuleRegistryEntry[] = [
  rule('CHK-POLY-00', 'checks/airfoil-point-order', 'error', '翼型点序错误', '预留：由 07 定义点序与闭合语义'),
  rule('CHK-POLY-01', 'checks/airfoil-closure', 'error', '翼型坐标未闭合', '预留：由 07 定义'),
  rule('CHK-POLY-02', 'checks/planform-closure', 'error', '平面形轮廓未闭合', '预留：由 07 定义')
]

/** 11 个错误码的 helpAnchor（05 §5.9.2）。 */
export const ERROR_CODE_ANCHORS: Readonly<Record<string, string>> = {
  E_REVISION_CONFLICT: normalizeHelpAnchor('errors/revision-conflict'),
  E_EXPORT_FAILED: normalizeHelpAnchor('errors/export-failed'),
  E_DISK_FULL: normalizeHelpAnchor('errors/disk-full'),
  E_ACCESS_DENIED: normalizeHelpAnchor('errors/access-denied'),
  E_FILE_BUSY: normalizeHelpAnchor('errors/file-busy'),
  E_VALIDATE_FAILED: normalizeHelpAnchor('errors/validate-failed'),
  E_SNAPSHOT_STALE: normalizeHelpAnchor('errors/snapshot-stale'),
  E_ASSET_CHANGED: normalizeHelpAnchor('errors/asset-changed'),
  E_OOM: normalizeHelpAnchor('errors/out-of-memory'),
  E_INVALID_UNIT: normalizeHelpAnchor('errors/invalid-unit'),
  E_ZIP_LIMIT: normalizeHelpAnchor('errors/zip-limit')
}

const RULE_INDEX = new Map<string, RuleRegistryEntry>()
for (const entry of [...CHECK_RULES, ...RESERVED_RULES]) RULE_INDEX.set(entry.ruleId, entry)

export function getRule(ruleId: string): RuleRegistryEntry | undefined {
  return RULE_INDEX.get(ruleId)
}

export function helpAnchorForRule(ruleId: string): string {
  return getRule(ruleId)?.helpAnchor ?? normalizeHelpAnchor('errors/validate-failed')
}

export function helpAnchorForErrorCode(code: string): string {
  return ERROR_CODE_ANCHORS[code] ?? normalizeHelpAnchor('errors/validate-failed')
}

/**
 * 登记表全量（**固定 51 条**）：
 * 37 规则 + 3 预留规则 + 11 错误码。界面帮助目录与死链门禁遍历的就是它。
 */
export interface RegistryEntry {
  kind: 'rule' | 'reserved-rule' | 'error-code'
  /** ruleId 或错误码 */
  id: string
  helpAnchor: string
  defaultSeverity: CheckSeverity
  title: string
  implemented: boolean
  deferredReason?: string
  deprecated?: boolean
}

export function registryEntries(): RegistryEntry[] {
  const entries: RegistryEntry[] = []
  for (const item of CHECK_RULES) {
    entries.push({
      kind: 'rule',
      id: item.ruleId,
      helpAnchor: item.helpAnchor,
      defaultSeverity: item.defaultSeverity,
      title: item.title,
      implemented: item.implemented,
      ...(item.deferredReason === undefined ? {} : { deferredReason: item.deferredReason }),
      ...(item.deprecated === undefined ? {} : { deprecated: item.deprecated })
    })
  }
  for (const item of RESERVED_RULES) {
    entries.push({
      kind: 'reserved-rule',
      id: item.ruleId,
      helpAnchor: item.helpAnchor,
      defaultSeverity: item.defaultSeverity,
      title: item.title,
      implemented: false,
      ...(item.deferredReason === undefined ? {} : { deferredReason: item.deferredReason })
    })
  }
  for (const [code, anchor] of Object.entries(ERROR_CODE_ANCHORS)) {
    entries.push({
      kind: 'error-code',
      id: code,
      helpAnchor: anchor,
      defaultSeverity: 'error',
      title: `错误码 ${code}`,
      implemented: true
    })
  }
  return entries
}

/** 登记表容量常量：任何增删都必须同时改测试与帮助目录（防止静默漂移）。 */
export const REGISTRY_CAPACITY = 51
