/**
 * 命令构造（**全仓唯一**把界面意图翻译成命令载荷的地方）。
 *
 * 为什么集中在一个文件：命令是纯数据、类型名与 `payload` 字段名由注册表（01 §6.2）定义，
 * 属于核心契约领域的所有权。界面这边只允许"拼装"，把拼装点收在一处，注册表若改字段名，
 * 这里改一次即可（其余组件只调这些函数，不直接写字面量）。
 *
 * 纪律（03 §5.4 自查结论）：
 * - 只允许出现 01 §6.2 的 20 条注册表命令；界面不新增命令名。
 * - 选择 / 隐藏 / 相机 / 面板开关**不在这里**——它们是会话状态，不是命令。
 * - 撤销、重做、接受/拒绝预览走 `CommandBus` 方法，也不是命令。
 */

import type { ComponentId, FrameLike, LinkId, RelationId, UiCommand } from '../ports'
import type { FramePatch, ParamPatch } from '../interaction/transform'

function cmd(type: string, payload: Record<string, unknown>): UiCommand {
  return { type, payload }
}

/** 绝对位姿提交：每个目标一条 `component.set_frame`（同一事务内）。 */
export function setFrameCommands(patches: readonly FramePatch[]): UiCommand[] {
  return patches.map((p) => cmd('component.set_frame', { componentId: p.componentId, frame: cloneFrame(p.frame) }))
}

export function setFrameCommand(componentId: ComponentId, frame: FrameLike): UiCommand {
  return cmd('component.set_frame', { componentId, frame: cloneFrame(frame) })
}

export type CommandParamValue = number | string | boolean | number[] | Record<string, unknown>[]

export function setParamCommand(componentId: ComponentId, param: string, value: CommandParamValue): UiCommand {
  return cmd('component.set_param', { componentId, param, value })
}

export function setParamCommands(patches: readonly { componentId: ComponentId; param: string; value: CommandParamValue }[]): UiCommand[] {
  return patches.map((p) => setParamCommand(p.componentId, p.param, p.value))
}

export function setParamsCommand(items: readonly { componentId: ComponentId; param: string; value: CommandParamValue }[]): UiCommand {
  return cmd('component.set_params', { items: items.map((i) => ({ ...i })) })
}

export function renameCommand(componentId: ComponentId, name: string): UiCommand {
  return cmd('component.rename', { componentId, name })
}

/** 删除：默认 `cascade:'error'`（有子级时让用户确认，而不是静默连子树一起删）。 */
export function deleteCommands(componentIds: readonly ComponentId[], cascade: 'error' | 'subtree' = 'error'): UiCommand[] {
  return [cmd('component.delete', { componentIds: [...componentIds], cascade })]
}

export interface CloneOptions {
  /** 保留对称/阵列关系（完整方案 6.4）还是断为独立副本。 */
  relationPolicy?: 'keep' | 'break'
  /** 参数链接共享（instance）还是独立（independent）。 */
  linkPolicy?: 'instance' | 'independent'
}

export function cloneCommands(componentIds: readonly ComponentId[], opts: CloneOptions = {}): UiCommand[] {
  return [
    cmd('component.clone', {
      componentIds: [...componentIds],
      relationPolicy: opts.relationPolicy ?? 'keep',
      linkPolicy: opts.linkPolicy ?? 'instance',
    }),
  ]
}

function defaultParamsForType(type: string): Record<string, unknown> {
  if (type === 'body') return { shape: 'ellipsoid', length: 600, width: 120, height: 100 }
  if (type === 'arm') return { root: [0, 0, 0], tip: [300, 0, 0], section: 'round', diameter: 25, taper: 1 }
  if (type === 'rot' || type === 'prop') return { diameter: 320, bladeCount: 2, spinDir: 'ccw', display: 'blades' }
  if (type === 'duct') return { innerDiameter: 320, height: 120, wallThickness: 8, lipRadius: 4 }
  if (type === 'wing') return {
    wingMode: 'template', span: 1000, rootChord: 300, tipChord: 180,
    sweepDeg: 10, dihedralDeg: 0, twistDeg: 0, incidenceDeg: 0, thicknessScale: 1,
  }
  return {}
}

export interface CreateOptions {
  parentId: ComponentId | null
  type: string
  name?: string
  frame?: FrameLike
  params?: Record<string, unknown>
  /** 由界面预置的临时引用，便于提交后立刻选中新部件。 */
  clientId?: string
  /** 同一事务内已创建部件的临时引用。 */
  parentClientId?: string
}

export function createCommand(opts: CreateOptions): UiCommand {
  const payload: Record<string, unknown> = { parentId: opts.parentId, type: opts.type }
  if (opts.name !== undefined) payload['name'] = opts.name
  if (opts.frame) payload['frame'] = cloneFrame(opts.frame)
  const params = { ...defaultParamsForType(opts.type), ...(opts.params ?? {}) }
  if (Object.keys(params).length > 0) payload['params'] = params
  if (opts.clientId) payload['clientId'] = opts.clientId
  if (opts.parentClientId) payload['parentClientId'] = opts.parentClientId
  return cmd('component.create', payload)
}

/** 涵道与内部旋翼在同一事务创建，旋翼仍可单独选择与调参。 */
export function createDuctAssemblyCommands(parentId: ComponentId | null): UiCommand[] {
  return [
    createCommand({
      parentId,
      type: 'duct',
      name: '涵道',
      clientId: 'duct-parent',
      params: { innerDiameter: 320, height: 120, wallThickness: 8, lipRadius: 4 },
    }),
    createCommand({
      parentId: null,
      parentClientId: 'duct-parent',
      type: 'rot',
      name: '涵道旋翼',
      params: { diameter: 300, bladeCount: 2, spinDir: 'ccw', display: 'blades' },
    }),
  ]
}

/** 改父级：界面默认 `keepWorldTransform: true`（拖进另一个组件后模型不该跳位）。 */
export function reparentCommand(componentId: ComponentId, newParentId: ComponentId | null, keepWorldTransform = true): UiCommand {
  return cmd('component.reparent', { componentId, newParentId, keepWorldTransform })
}

export type RelationKindLike = 'mirror' | 'array' | 'coaxial' | 'tilt'

/** 布局关系（对称/阵列/共轴/倾转）：一次事务里的一条命令。 */
export function relationUpsertCommand(
  kind: RelationKindLike,
  memberIds: readonly ComponentId[],
  rule: Record<string, unknown>,
): UiCommand {
  return cmd('relation.upsert', { kind, memberIds: [...memberIds], rule: { ...rule } })
}

export function relationUpdateRuleCommand(relationId: RelationId, rulePatch: Record<string, unknown>): UiCommand {
  return cmd('relation.update_rule', { relationId, rulePatch: { ...rulePatch } })
}

export function relationRemoveCommand(relationId: RelationId, releaseMembers: 'independent' | 'delete' = 'independent'): UiCommand {
  return cmd('relation.remove', { relationId, releaseMembers })
}

export function mirrorComponentCommand(componentId: ComponentId, plane: 'xy' | 'xz' | 'yz', linkPolicy: 'instance' | 'independent', origin: [number, number, number] = [0, 0, 0], includeChildren = false): UiCommand {
  return cmd('component.mirror', { componentId, plane, linkPolicy, origin, includeChildren })
}

export function arrayComponentCommand(input: Record<string, unknown>): UiCommand {
  return cmd('component.array', { ...input })
}

export function coaxialComponentCommand(componentId: ComponentId, spacingMm: number, alternateSpin: boolean, linkPolicy: 'instance' | 'independent'): UiCommand {
  return cmd('component.coaxial', { componentId, spacingMm, alternateSpin, linkPolicy })
}

/** 断开参数链接：内核把当前值固化为 manual（01 §6.2 #13）。 */
export function linkRemoveCommand(linkId: LinkId): UiCommand {
  return cmd('link.remove', { linkId })
}

export function linkUpsertCommand(link: Record<string, unknown>): UiCommand {
  return cmd('link.upsert', { ...link })
}

/** 替换为标准 / 用户 / AI 部件资产（保留 id / parentId / frame / 有效链接）。 */
export function replaceAssetCommand(componentId: ComponentId, assetId: string, sizeMapping?: unknown[]): UiCommand {
  const payload: Record<string, unknown> = { componentId, assetId }
  if (sizeMapping) payload['sizeMapping'] = sizeMapping
  return cmd('asset.replace_component_asset', payload)
}

/** 整机模板：只在空文档上允许（01 §5.6.2 末行）。 */
export function initFromTemplateCommand(templateId: string): UiCommand {
  return cmd('doc.init_from_template', { templateId })
}

function cloneFrame(frame: FrameLike): FrameLike {
  const copy: FrameLike = {
    position: [frame.position[0], frame.position[1], frame.position[2]],
    rotationDeg: [frame.rotationDeg[0], frame.rotationDeg[1], frame.rotationDeg[2]],
  }
  if (frame.scale) copy.scale = [frame.scale[0], frame.scale[1], frame.scale[2]]
  return copy
}

export function setWingSectionsCommand(componentId: ComponentId, sections: readonly Record<string, unknown>[]): UiCommand {
  return cmd('wing.set_sections', { componentId, sections: sections.map(section => ({ ...section })) })
}

/** 界面允许发出的命令名白名单（自检用；与 01 §6.2 闭合集合逐条对应）。 */
export const COMMAND_WHITELIST: readonly string[] = [
  'doc.init_from_template',
  'component.create',
  'component.delete',
  'component.clone',
  'component.mirror',
  'component.array',
  'component.coaxial',
  'component.rename',
  'component.reparent',
  'component.set_frame',
  'component.set_param',
  'component.set_params',
  'component.set_mount',
  'relation.upsert',
  'relation.update_rule',
  'relation.remove',
  'link.upsert',
  'link.remove',
  'asset.register',
  'asset.replace_component_asset',
  'wing.set_mode',
  'wing.add_section',
  'wing.update_section',
  'wing.remove_section',
  'wing.set_sections',
  'airfoil.register',
  'airfoil.replace',
]

/** 返回不在白名单里的命令名（用于测试与开发期断言；生产路径不应出现）。 */
export function unknownCommandTypes(commands: readonly UiCommand[]): string[] {
  const allowed = new Set(COMMAND_WHITELIST)
  return commands.map((c) => c.type).filter((t) => !allowed.has(t))
}
