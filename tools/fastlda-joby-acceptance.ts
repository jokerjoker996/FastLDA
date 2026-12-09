/** Joby 类整机评测的确定性验收；官方事实与尺寸假设严格分离，不判断任意外观满意度。 */
import type { Component } from '@fastlda/contracts'
import type { FastLDADocument } from '@fastlda/io'

export const JOBY_TECHNOLOGY_URL = 'https://www.jobyaviation.com/technology'
export const JOBY_ASSUMPTIONS = {
  dimensionBasis: 'user-assumption',
  aircraftLengthMm: 6000,
  fuselageWidthMm: 1800,
  fuselageHeightMm: 1600,
  cabinLengthMm: 2400,
  cabinWidthMm: 1600,
  cabinHeightMm: 1200,
  wingSpanMm: 11000,
  wingSemiSpanMm: 5500,
  wingRootChordMm: 1400,
  wingTipChordMm: 700,
  rotorDiameterMm: 1800,
} as const

const SLOT_LAYOUT = {
  joby_prop_wing_front_left: [1100, -3600, 500],
  joby_prop_wing_front_right: [1100, 3600, 500],
  joby_prop_wing_rear_left: [-1100, -4600, 500],
  joby_prop_wing_rear_right: [-1100, 4600, 500],
  joby_prop_tail_left: [-2800, -1300, 900],
  joby_prop_tail_right: [-2800, 1300, 900],
} as const

export interface JobyPreviewTransaction {
  previewId: string
  baseRevision: number
  revision: number
  applied: boolean
  transactionId?: string
}

export interface JobyAcceptanceIssue {
  code: string
  severity: 'error'
  message: string
}

export interface JobyAcceptanceReport {
  ok: boolean
  revision: number
  reference: {
    url: typeof JOBY_TECHNOLOGY_URL
    official: { propulsionUnits: 6; bladesPerPropeller: 5; batteryPacks: 4 }
    assumptions: typeof JOBY_ASSUMPTIONS
  }
  counts: {
    components: number
    propellers: number
    wingPropellers: number
    tailPropellers: number
    batteryPacks: number
    mainWings: number
    horizontalTails: number
    verticalTails: number
  }
  previewTransactions: number
  issues: JobyAcceptanceIssue[]
}

function tagged(component: Component, tag: string): boolean {
  return Array.isArray(component.tags) && component.tags.includes(tag)
}

function equalTuple(actual: unknown, expected: readonly number[]): boolean {
  return Array.isArray(actual) && actual.length === expected.length && expected.every((value, index) => actual[index] === value)
}

export function inspectJobyDesign(document: FastLDADocument, transactions: readonly JobyPreviewTransaction[] = []): JobyAcceptanceReport {
  const components = Object.values(document.components)
  const propellers = components.filter(component => component.type === 'rot' || component.type === 'prop')
  const wingPropellers = propellers.filter(component => tagged(component, 'joby_wing_propulsion'))
  const tailPropellers = propellers.filter(component => tagged(component, 'joby_tail_propulsion'))
  const batteries = components.filter(component => tagged(component, 'joby_battery_pack'))
  const mainWings = components.filter(component => component.type === 'wing' && component.role === 'main_wing')
  const horizontalTails = components.filter(component => component.type === 'wing' && component.role === 'h_tail')
  const verticalTails = components.filter(component => component.type === 'wing' && component.role === 'v_tail')
  const cabins = components.filter(component => tagged(component, 'joby_cabin'))
  const fuselages = components.filter(component => tagged(component, 'joby_fuselage'))
  const issues: JobyAcceptanceIssue[] = []
  const require = (condition: boolean, code: string, message: string): void => {
    if (!condition) issues.push({ code, severity: 'error', message })
  }

  require(document.globals.referenceUrl === JOBY_TECHNOLOGY_URL, 'E_JOBY_REFERENCE', 'globals.referenceUrl 必须保留官方技术页')
  require(document.globals.dimensionBasis === JOBY_ASSUMPTIONS.dimensionBasis, 'E_JOBY_ASSUMPTION', '尺寸必须标为 user-assumption，不得冒充官方实测')
  require(propellers.length === 6, 'E_JOBY_PROP_COUNT', `推进单元必须为 6，实际 ${propellers.length}`)
  require(wingPropellers.length === 4, 'E_JOBY_WING_PROP_COUNT', `机翼推进单元必须为 4，实际 ${wingPropellers.length}`)
  require(tailPropellers.length === 2, 'E_JOBY_TAIL_PROP_COUNT', `尾翼推进单元必须为 2，实际 ${tailPropellers.length}`)
  require(batteries.length === 4, 'E_JOBY_BATTERY_COUNT', `电池包必须为 4，实际 ${batteries.length}`)
  require(mainWings.length === 1, 'E_JOBY_MAIN_WING', `固定主机翼必须为 1，实际 ${mainWings.length}`)
  require(horizontalTails.length === 1 && verticalTails.length === 1, 'E_JOBY_TAIL_SURFACES', '必须各有 1 个水平尾翼和垂直尾翼')
  require(cabins.length === 1 && fuselages.length === 1, 'E_JOBY_BODY', '座舱与机身必须各有 1 个且使用独立语义标签')

  const propellerIds = new Set(propellers.map(component => component.id))
  require([...wingPropellers, ...tailPropellers].length === 6 && new Set([...wingPropellers, ...tailPropellers].map(component => component.id)).size === 6, 'E_JOBY_PROP_GROUPS', '4+2 推进单元必须互不重叠并覆盖全部六个推进单元')
  for (const component of propellers) {
    require(component.params.bladeCount === 5, 'E_JOBY_BLADES', `${component.name} 必须为 5 桨叶`)
    require(component.params.display === 'blades', 'E_JOBY_BLADE_GEOMETRY', `${component.name} 必须使用真实桨叶几何，不能用桨盘替代`)
    require(component.geometry?.templateId === 'fastlda.rot.prop', 'E_JOBY_PROP_TEMPLATE', `${component.name} 必须使用 fastlda.rot.prop 参数化模板`)
    require(component.params.diameter === JOBY_ASSUMPTIONS.rotorDiameterMm, 'E_JOBY_PROP_DIAMETER', `${component.name} 直径必须保持评测假设 ${JOBY_ASSUMPTIONS.rotorDiameterMm} mm`)
    require(component.parentId === null, 'E_JOBY_EVAL_FRAME', `${component.name} 在本评测中必须为根级部件，避免局部/世界坐标混用`)
  }

  for (const [slot, expected] of Object.entries(SLOT_LAYOUT)) {
    const matches = propellers.filter(component => tagged(component, slot))
    require(matches.length === 1, 'E_JOBY_SLOT', `${slot} 必须唯一，实际 ${matches.length}`)
    if (matches.length === 1) require(equalTuple(matches[0]!.frame.position, expected), 'E_JOBY_LAYOUT', `${slot} 坐标必须为假设布局 [${expected.join(', ')}]`)
  }
  const tiltMembers = new Set(Object.values(document.relations).filter(relation => relation.kind === 'tilt').flatMap(relation => relation.memberIds))
  for (const component of wingPropellers) {
    require(tiltMembers.has(component.id), 'E_JOBY_TILT', `${component.name} 必须属于倾转关系`)
    const relations = Object.values(document.relations).filter(relation => relation.kind === 'tilt' && relation.memberIds.includes(component.id))
    require(relations.some(relation => {
      const rule = relation.rule as Record<string, unknown>
      return rule.tiltAngleDeg === 90 && rule.minDeg === 0 && rule.maxDeg === 90 && equalTuple(rule.tiltAxis, [0, 1, 0])
    }), 'E_JOBY_TILT_RANGE', `${component.name} 倾转关系必须明确 0–90°，当前 90°，转轴 [0,1,0]`)
  }
  for (const component of tailPropellers) require(!wingPropellers.some(wing => wing.id === component.id), 'E_JOBY_TAIL_GROUP', `${component.name} 不得同时计为机翼推进单元`)
  require([...tiltMembers].every(id => propellerIds.has(id)), 'E_JOBY_TILT_TARGET', '倾转关系只能指向本设计的推进单元')

  const fuselage = fuselages.length === 1 ? fuselages[0]! : undefined
  const cabin = cabins.length === 1 ? cabins[0]! : undefined
  const wing = mainWings.length === 1 ? mainWings[0]! : undefined
  if (fuselage) {
    require(fuselage.type === 'body' && fuselage.geometry?.templateId === 'fastlda.body', 'E_JOBY_FUSELAGE_TEMPLATE', '机身必须使用可参数化 body 模板')
    require(fuselage.params.length === JOBY_ASSUMPTIONS.aircraftLengthMm && fuselage.params.width === JOBY_ASSUMPTIONS.fuselageWidthMm && fuselage.params.height === JOBY_ASSUMPTIONS.fuselageHeightMm, 'E_JOBY_FUSELAGE_SIZE', '机身长宽高必须保持评测假设')
  }
  if (cabin) {
    require(cabin.type === 'body' && cabin.geometry?.templateId === 'fastlda.body', 'E_JOBY_CABIN_TEMPLATE', '座舱必须使用可参数化闭合 body 模板，不能用非闭合蒙皮代替')
    require(cabin.params.length === JOBY_ASSUMPTIONS.cabinLengthMm && cabin.params.width === JOBY_ASSUMPTIONS.cabinWidthMm && cabin.params.height === JOBY_ASSUMPTIONS.cabinHeightMm, 'E_JOBY_CABIN_SIZE', '座舱长宽高必须保持评测假设')
    require((cabin.frame.position[0] ?? 0) > 0, 'E_JOBY_CABIN_LAYOUT', '按 +X 向前假设，座舱必须位于机身前部')
  }
  if (wing) {
    require(wing.params.span === JOBY_ASSUMPTIONS.wingSemiSpanMm && wing.params.rootChord === JOBY_ASSUMPTIONS.wingRootChordMm && wing.params.tipChord === JOBY_ASSUMPTIONS.wingTipChordMm, 'E_JOBY_WING_SIZE', '主机翼单侧展长与弦长必须保持评测假设')
    require(wing.geometry?.templateId === 'fastlda.wing.template', 'E_JOBY_WING_TEMPLATE', '主机翼必须使用可参数化翼面模板')
  }

  const links = Object.values(document.links).filter(link => link.enabled)
  const linked = (globalKey: string, componentId: string, param: string): boolean => links.some(link => link.from.scope === 'global' && link.from.key === globalKey && link.to.componentId === componentId && link.to.param === param)
  if (fuselage) require(linked('aircraftLengthMm', fuselage.id, 'length'), 'E_JOBY_LENGTH_LINK', '机身长度必须链接 aircraftLengthMm 全局参数')
  if (wing) require(linked('wingSemiSpanMm', wing.id, 'span'), 'E_JOBY_SPAN_LINK', '机翼单侧展长必须链接 wingSemiSpanMm 全局参数')
  for (const component of propellers) require(linked('rotorDiameterMm', component.id, 'diameter'), 'E_JOBY_ROTOR_LINK', `${component.name} 直径必须链接 rotorDiameterMm 全局参数`)
  for (const key of ['aircraftLengthMm', 'wingSpanMm', 'wingSemiSpanMm', 'rotorDiameterMm'] as const) require(document.globals[key] === JOBY_ASSUMPTIONS[key], 'E_JOBY_GLOBAL_SIZE', `全局参数 ${key} 必须保持评测假设`)

  require(transactions.length > 0, 'E_JOBY_PREVIEW_REQUIRED', '至少需要一个真实预览提交事务')
  require(new Set(transactions.map(transaction => transaction.previewId)).size === transactions.length, 'E_JOBY_PREVIEW_DUPLICATE', '同一预览不得重复提交')
  transactions.forEach((transaction, index) => {
    require(transaction.applied && typeof transaction.previewId === 'string' && transaction.previewId.length > 0, 'E_JOBY_PREVIEW_APPLIED', `第 ${index + 1} 个预览没有真实应用回执`)
    require(typeof transaction.transactionId === 'string' && transaction.transactionId.length > 0, 'E_JOBY_TRANSACTION', `第 ${index + 1} 个预览缺少事务 ID`)
    require(transaction.revision === transaction.baseRevision + 1, 'E_JOBY_TRANSACTION_REVISION', `第 ${index + 1} 个事务 revision 必须恰好前进 1`)
    if (index > 0) require(transaction.baseRevision === transactions[index - 1]!.revision, 'E_JOBY_TRANSACTION_CHAIN', '多个修复事务必须按 revision 单写者顺序衔接')
  })
  if (transactions.length > 0) require(transactions.at(-1)!.revision === document.revision, 'E_JOBY_FINAL_REVISION', '最终文档 revision 必须等于最后真实提交回执')

  return {
    ok: issues.length === 0,
    revision: document.revision,
    reference: {
      url: JOBY_TECHNOLOGY_URL,
      official: { propulsionUnits: 6, bladesPerPropeller: 5, batteryPacks: 4 },
      assumptions: JOBY_ASSUMPTIONS,
    },
    counts: {
      components: components.length,
      propellers: propellers.length,
      wingPropellers: wingPropellers.length,
      tailPropellers: tailPropellers.length,
      batteryPacks: batteries.length,
      mainWings: mainWings.length,
      horizontalTails: horizontalTails.length,
      verticalTails: verticalTails.length,
    },
    previewTransactions: transactions.length,
    issues,
  }
}
