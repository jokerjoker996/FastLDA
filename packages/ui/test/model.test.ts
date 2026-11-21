/**
 * 派生视图模型与文案契约：部件树、参数面板、快捷键表、错误码映射、命令白名单、帮助锚点。
 * 对应 03 报告的 A-07 / A-13 / A-20 / A-24 / A-25 / A-31 一类验收点。
 */

import { describe, expect, it } from 'vitest'
import { makeDocument } from './fixtures/fakeBus'
import { ancestorIds, deriveTree, flattenTree, selfAndDescendants, visibleRows } from '../src/tree/deriveTree'
import { checkNumberInput, deriveFrameFields, deriveParams, formatParamValue, sourceLabel } from '../src/params/deriveParams'
import { KEYMAP, keymapTable, resolveShortcut } from '../src/keys/keymap'
import {
  bottomFromResult,
  clampBottomLine,
  formatMeasured,
  messageForError,
  messageForWarning,
  summarizeChecks,
} from '../src/commands/messages'
import {
  COMMAND_WHITELIST,
  cloneCommands,
  deleteCommands,
  relationUpsertCommand,
  setFrameCommand,
  setParamCommand,
  unknownCommandTypes,
} from '../src/commands/builders'
import { HELP_SECTIONS, findHelpSection, helpIndex, normalizeAnchor } from '../src/help/helpContent'
import type { CheckReportLike, CommandResultLike } from '../src/ports'

const doc = makeDocument()

describe('部件树派生', () => {
  it('按 parentId 建树，根是整机，子级按 order 排序', () => {
    const roots = deriveTree(doc)
    expect(roots).toHaveLength(1)
    const root = roots[0]
    expect(root?.id).toBe('asm_1')
    expect(root?.children.map((c) => c.id)).toEqual(['arm_1', 'arm_2'])
    const arm1 = root?.children[0]
    expect(arm1?.children[0]?.id).toBe('rot_1')
    expect(arm1?.children[0]?.depth).toBe(2)
    expect(root?.descendantCount).toBe(4)
  })

  it('参数来源与布局关系映射为徽标；隐藏取会话状态而不是文档字段', () => {
    const roots = deriveTree(doc, { hiddenIds: ['arm_2'], previewIds: ['rot_1'] })
    const items = flattenTree(roots)
    const rot1 = items.find((i) => i.id === 'rot_1')
    const rot2 = items.find((i) => i.id === 'rot_2')
    const arm2 = items.find((i) => i.id === 'arm_2')
    expect(rot1?.badges).toContain('rule')
    expect(rot1?.badges).toContain('ai-preview')
    expect(rot2?.badges).toContain('linked')
    expect(arm2?.hidden).toBe(true)
    // 设计文档里没有 hidden 字段：视图状态与文档严格分离
    expect(Object.keys(doc.components['arm_2'] ?? {})).not.toContain('hidden')
  })

  it('展开态决定可视行；祖先链用于定位时自动展开', () => {
    const roots = deriveTree(doc)
    expect(visibleRows(roots, []).map((r) => r.item.id)).toEqual(['asm_1'])
    expect(visibleRows(roots, ['asm_1']).map((r) => r.item.id)).toEqual(['asm_1', 'arm_1', 'arm_2'])
    expect(visibleRows(roots, ['asm_1', 'arm_1']).map((r) => r.item.id)).toEqual(['asm_1', 'arm_1', 'rot_1', 'arm_2'])
    expect(ancestorIds(doc, 'rot_1')).toEqual(['asm_1', 'arm_1'])
    expect(selfAndDescendants(roots, 'arm_1')).toEqual(['arm_1', 'rot_1'])
  })

  it('父级断链的部件仍出现在树里（不能把部件藏起来）', () => {
    const broken = makeDocument()
    const arm = broken.components['arm_2']
    if (arm) arm.parentId = 'arm_missing'
    const roots = deriveTree(broken)
    const ids = flattenTree(roots).map((i) => i.id)
    expect(ids).toContain('arm_2')
  })
})

describe('参数面板视图模型', () => {
  const rot = doc.components['rot_1']
  const rotLinked = doc.components['rot_2']

  it('手工参数可编辑，链接参数置灰并给出断开入口', () => {
    const sections = deriveParams(rotLinked as NonNullable<typeof rotLinked>, {
      linkLabels: { lnk_1: '前左旋翼.diameter' },
    })
    const fields = sections.flatMap((s) => s.fields)
    const diameter = fields.find((f) => f.key === 'diameter')
    expect(diameter?.source).toBe('link')
    expect(diameter?.editable).toBe(false)
    expect(diameter?.sourceRef?.linkId).toBe('lnk_1')
    expect(diameter?.sourceLabel).toContain('链接')
    const manual = deriveParams(rot as NonNullable<typeof rot>).flatMap((s) => s.fields).find((f) => f.key === 'diameter')
    expect(manual?.editable).toBe(true)
    expect(manual?.source).toBe('manual')
  })

  it('未登记的参数走通用控件，不硬编码部件参数名', () => {
    const sections = deriveParams({ ...(rot as NonNullable<typeof rot>), params: { weirdParam: 12 } })
    const field = sections.flatMap((s) => s.fields).find((f) => f.key === 'weirdParam')
    expect(field).toBeDefined()
    expect(field?.mode).toBe('regenerate')
    expect(formatParamValue(field as NonNullable<typeof field>)).toBe('12')
  })

  it('参数目录可用时接管标签、单位与范围', () => {
    const sections = deriveParams(rot as NonNullable<typeof rot>, {
      specs: [{ key: 'diameter', label: '直径', unit: 'mm', min: 50, max: 1000, step: 1, precision: 0, mode: 'regenerate' }],
    })
    const field = sections.flatMap((s) => s.fields).find((f) => f.key === 'diameter')
    expect(field?.label).toBe('直径')
    expect(field?.min).toBe(50)
  })

  it('位置与朝向是 6 个 frame 字段（改它走 set_frame，不是 set_param）', () => {
    const section = deriveFrameFields(rot as NonNullable<typeof rot>)
    expect(section.fields.map((f) => f.key)).toEqual([
      'frame.position.x',
      'frame.position.y',
      'frame.position.z',
      'frame.rotationDeg.x',
      'frame.rotationDeg.y',
      'frame.rotationDeg.z',
    ])
  })

  it('数值输入本地预校验（最终判定仍在命令层）', () => {
    const section = deriveFrameFields(rot as NonNullable<typeof rot>)
    const field = section.fields[0]
    expect(field).toBeDefined()
    if (!field) return
    expect(checkNumberInput(field, 'abc').ok).toBe(false)
    expect(checkNumberInput(field, '12.5').value).toBe(12.5)
    const sized = { ...field, unit: 'mm', min: 10, max: 100 }
    expect(checkNumberInput(sized, '-5').ok).toBe(false)
    expect(checkNumberInput(sized, '500').ok).toBe(false)
    expect(sourceLabel('rule', { relationLabel: '共轴' })).toBe('规则：共轴')
  })
})

describe('快捷键（键位表即帮助表）', () => {
  it('Ctrl+Z / Ctrl+Y / Delete / F / W 解析为正确意图', () => {
    expect(resolveShortcut({ key: 'z', ctrlKey: true })?.id).toBe('undo')
    expect(resolveShortcut({ key: 'y', ctrlKey: true })?.id).toBe('redo')
    expect(resolveShortcut({ key: 'Delete' })?.id).toBe('delete')
    expect(resolveShortcut({ key: 'f' })?.id).toBe('fitView')
    expect(resolveShortcut({ key: 'w' })?.id).toBe('modeTranslate')
    expect(resolveShortcut({ key: 'F1' })?.id).toBe('help')
  })

  it('焦点在输入框时除 Esc 外全部失效（A-13）', () => {
    expect(resolveShortcut({ key: 'Delete', inTextInput: true })).toBeNull()
    expect(resolveShortcut({ key: 'h', inTextInput: true })).toBeNull()
    expect(resolveShortcut({ key: 'z', ctrlKey: true, inTextInput: true })).toBeNull()
    expect(resolveShortcut({ key: 'Escape', inTextInput: true })?.id).toBe('escape')
  })

  it('帮助里的快捷键表逐行来自 KEYMAP（A-20：不可能漂移）', () => {
    const rows = keymapTable()
    expect(rows.length).toBe(KEYMAP.length)
    expect(rows.map((r) => r.display)).toEqual(KEYMAP.map((b) => b.display))
    expect(rows.filter((r) => r.allowInTextInput).every((r) => r.display === 'Esc')).toBe(true)
  })
})

describe('错误码与检查结果呈现', () => {
  it('底栏只给一行，并带帮助锚点与定位信息（S-7）', () => {
    const failure: CommandResultLike = {
      ok: false,
      revision: 7,
      warnings: [],
      affectedIds: [],
      error: { code: 'E_INVALID_PARAM', message: 'bad', refs: { componentId: 'rot_1', param: 'diameter' } },
    }
    const bottom = bottomFromResult(failure)
    expect(bottom.tone).toBe('error')
    expect(bottom.helpAnchor).toBe('help/params/overview')
    expect(bottom.componentId).toBe('rot_1')
    expect(bottom.param).toBe('diameter')
    expect([...bottom.text].length).toBeLessThanOrEqual(40)
    expect(clampBottomLine('一'.repeat(60))).toHaveLength(40)
  })

  it('未知错误码有兜底文案（不出现空白底栏）', () => {
    expect(messageForError('E_NOT_REGISTERED').bottomLine.length).toBeGreaterThan(0)
    expect(messageForWarning('W_NOT_REGISTERED').bottomLine.length).toBeGreaterThan(0)
  })

  it('证据分级：有降级/未检查项时底栏必须出现对应字样（A-24）', () => {
    const report: CheckReportLike = {
      revision: 3,
      issues: [
        {
          ruleId: 'CHK-DISC-01',
          severity: 'warning',
          targetIds: ['rot_1', 'rot_2'],
          paramKey: 'params.diameter',
          helpAnchor: 'help/checks/disc-gap',
          message: '桨盘重叠',
          measured: { name: 'gapMm', value: -40, unit: 'mm' },
          evidenceLevel: 'degraded',
        },
        {
          ruleId: 'CHK-OVL-00',
          severity: 'info',
          targetIds: ['arm_1'],
          paramKey: null,
          helpAnchor: 'help/checks/overlap',
          message: '定性判定',
          measured: null,
          evidenceLevel: 'skipped',
        },
      ],
    }
    const summary = summarizeChecks(report)
    expect(summary.text).toContain('降级')
    expect(summary.text).toContain('未检查')
    expect(summary.degradedCount).toBe(1)
    expect(summary.skippedCount).toBe(1)
    expect([...summary.text].length).toBeLessThanOrEqual(40)
  })

  it('measured 为 null 显示「未计算」而不是 0（A-31）', () => {
    expect(formatMeasured(null)).toBe('未计算')
    expect(formatMeasured({ name: 'gapMm', value: -40, unit: 'mm' })).toBe('gapMm -40 mm')
  })
})

describe('命令构造（闭合集合纪律）', () => {
  it('界面产生的命令类型都在白名单内', () => {
    const commands = [
      ...setFrameCommandsOf(),
      setParamCommand('rot_1', 'diameter', 300),
      relationUpsertCommand('coaxial', ['rot_1', 'rot_2'], { spacingMm: 120 }),
      ...cloneCommands(['rot_1']),
      ...deleteCommands(['rot_1'], 'error'),
    ]
    expect(unknownCommandTypes(commands)).toEqual([])
    expect(COMMAND_WHITELIST.length).toBeGreaterThanOrEqual(20)
  })

  it('set_frame 提交绝对位姿（frame 全量），并复制数组不共享引用', () => {
    const command = setFrameCommand('rot_1', { position: [1, 2, 3], rotationDeg: [0, 0, 90] })
    const payload = command.payload as { componentId: string; frame: { position: number[] } }
    expect(payload.componentId).toBe('rot_1')
    expect(payload.frame.position).toEqual([1, 2, 3])
    expect(command.type).toBe('component.set_frame')
  })

  it('clone 默认保留关系与链接实例（完整方案 6.4）', () => {
    const [command] = cloneCommands(['rot_1'])
    const payload = command?.payload as { relationPolicy: string; linkPolicy: string }
    expect(payload.relationPolicy).toBe('keep')
    expect(payload.linkPolicy).toBe('instance')
  })
})

describe('帮助锚点（A-25）', () => {
  it('短式与完整式解析到同一节', () => {
    expect(normalizeAnchor('keys/overview')).toBe('help/keys/overview')
    expect(findHelpSection('keys/overview')?.anchor).toBe('help/keys/overview')
    expect(findHelpSection('help/keys/overview')?.anchor).toBe('help/keys/overview')
  })

  it('错误/警告码文案引用的帮助锚点都存在（不留死链）', () => {
    const codes = [
      'E_SCALE_NOT_ALLOWED',
      'E_SCALE_NOT_UNIFORM',
      'E_INVALID_PARAM',
      'E_CYCLE',
      'E_DANGLING_LINK',
      'E_REVISION_CONFLICT',
      'E_PREVIEW_STALE',
      'E_AIRFOIL_LICENSE',
      'E_WING_MODE_CONFIRM',
      'E_SECTION_ORDER',
      'E_BRIDGE_UNAVAILABLE',
      'E_IPC',
    ]
    for (const code of codes) {
      const anchor = messageForError(code).helpAnchor
      expect(findHelpSection(anchor), `${code} → ${anchor}`).not.toBeNull()
    }
    for (const code of ['W_LINK_OVERRIDDEN', 'W_UNBOUND_MOUNT', 'W_AUTOSAVE_FAILED', 'W_NONUNIFORM_REJECTED']) {
      const anchor = messageForWarning(code).helpAnchor
      expect(findHelpSection(anchor), `${code} → ${anchor}`).not.toBeNull()
    }
  })

  it('帮助目录覆盖 P0-10 要求的八类内容', () => {
    const titles = HELP_SECTIONS.map((s) => s.title)
    for (const required of ['快捷键', '坐标与单位', '参数面板', '导入模型', '导出 GLB', '错误排查', '模型配置', '第三方许可']) {
      expect(titles).toContain(required)
    }
    expect(helpIndex().length).toBeGreaterThanOrEqual(4)
    expect(findHelpSection('help/not-exist')).toBeNull()
  })
})

function setFrameCommandsOf() {
  return [setFrameCommand('rot_1', { position: [0, 0, 0], rotationDeg: [0, 0, 0] })]
}
