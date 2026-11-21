import { FastLDAError } from '@fastlda/contracts'
import type { ComponentId, FastLDADocument, Vec3 } from '@fastlda/contracts'
import { componentClone } from './component.js'
import { relationUpsert } from './relation.js'
import type { CommandContext, CommandSpec } from './spec.js'
import { optionalBoolean, optionalNumber, optionalVec3, payloadEnum, payloadNumber, payloadString } from './spec.js'

type LinkPolicy = 'instance' | 'independent'
type MirrorPlane = 'xy' | 'xz' | 'yz'
type Axis = 'x' | 'y' | 'z'

function sourceId(document: FastLDADocument, id: ComponentId): ComponentId {
  if (!document.components[id]) throw new FastLDAError({ code: 'E_UNKNOWN_COMPONENT', message: `部件 ${id} 不存在`, refs: { componentId: id } })
  return id
}

function cloneOne(draft: FastLDADocument, id: ComponentId, ctx: CommandContext, linkPolicy: LinkPolicy, includeChildren = true): ComponentId {
  componentClone.apply(draft, {
    componentIds: [id], relationPolicy: 'break', linkPolicy, includeChildren,
  }, ctx)
  const cloneId = ctx.created.get(`${id}:copy`)
  if (!cloneId) throw new FastLDAError({ code: 'E_INTERNAL', message: '复制操作没有产生部件' })
  return cloneId
}

function flipSpin(draft: FastLDADocument, id: ComponentId): void {
  const component = draft.components[id]
  if (!component || (component.type !== 'rot' && component.type !== 'prop')) return
  const spin = component.params['spinDir']
  if (spin === 'cw' || spin === 'ccw') component.params['spinDir'] = spin === 'cw' ? 'ccw' : 'cw'
}

export interface ComponentMirrorPayload {
  componentId: ComponentId
  plane: MirrorPlane
  linkPolicy: LinkPolicy
  origin: Vec3
  includeChildren: boolean
}

export const componentMirror: CommandSpec<ComponentMirrorPayload> = {
  type: 'component.mirror',
  parsePayload: payload => ({
    componentId: payloadString(payload, 'componentId'),
    plane: payloadEnum(payload, 'plane', ['xy', 'xz', 'yz'] as const, { fallback: 'yz' }),
    linkPolicy: payloadEnum(payload, 'linkPolicy', ['instance', 'independent'] as const, { fallback: 'instance' }),
    origin: optionalVec3(payload, 'origin') ?? [0, 0, 0],
    includeChildren: optionalBoolean(payload, 'includeChildren') ?? false,
  }),
  validate: (document, payload) => { sourceId(document, payload.componentId) },
  apply(draft, payload, ctx) {
    const cloneId = cloneOne(draft, payload.componentId, ctx, payload.linkPolicy, payload.includeChildren)
    const clone = draft.components[cloneId]
    if (clone?.type === 'rot' || clone?.type === 'prop') flipSpin(draft, cloneId)
    else if (clone) clone.mirrorPlane = payload.plane
    relationUpsert.apply(draft, {
      kind: 'mirror', memberIds: [payload.componentId, cloneId],
      rule: { plane: payload.plane, space: 'world', origin: payload.origin }, linkPolicy: payload.linkPolicy,
    }, ctx)
  },
  affected: (_document, payload) => [payload.componentId],
  describe: () => '镜像复制部件',
}

export interface ComponentArrayPayload {
  componentId: ComponentId
  count: number
  axis: Axis
  center: Vec3
  radiusMm: number
  startAngleDeg: number
  rotateMembers: boolean
  linkPolicy: LinkPolicy
}

export const componentArray: CommandSpec<ComponentArrayPayload> = {
  type: 'component.array',
  parsePayload(payload) {
    const count = payloadNumber(payload, 'count')
    if (!Number.isInteger(count) || count < 2 || count > 24) throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '阵列数量必须是 2–24 的整数' })
    return {
      componentId: payloadString(payload, 'componentId'), count,
      axis: payloadEnum(payload, 'axis', ['x', 'y', 'z'] as const, { fallback: 'z' }),
      center: optionalVec3(payload, 'center') ?? [0, 0, 0],
      radiusMm: optionalNumber(payload, 'radiusMm') ?? 300,
      startAngleDeg: optionalNumber(payload, 'startAngleDeg') ?? 0,
      rotateMembers: optionalBoolean(payload, 'rotateMembers') ?? true,
      linkPolicy: payloadEnum(payload, 'linkPolicy', ['instance', 'independent'] as const, { fallback: 'instance' }),
    }
  },
  validate(document, payload) {
    sourceId(document, payload.componentId)
    if (!(payload.radiusMm > 0)) throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '阵列半径必须大于 0' })
  },
  apply(draft, payload, ctx) {
    const memberIds = [payload.componentId]
    for (let index = 1; index < payload.count; index += 1) memberIds.push(cloneOne(draft, payload.componentId, ctx, payload.linkPolicy))
    relationUpsert.apply(draft, {
      kind: 'array', memberIds,
      rule: {
        layoutMode: 'circular', count: payload.count, radiusMm: payload.radiusMm,
        startAngleDeg: payload.startAngleDeg, center: payload.center, axis: payload.axis, rotateMembers: payload.rotateMembers,
      },
      linkPolicy: payload.linkPolicy,
    }, ctx)
  },
  affected: (_document, payload) => [payload.componentId],
  describe: payload => `创建 ${payload.count} 部件环形阵列`,
}

export interface ComponentCoaxialPayload {
  componentId: ComponentId
  spacingMm: number
  alternateSpin: boolean
  linkPolicy: LinkPolicy
}

export const componentCoaxial: CommandSpec<ComponentCoaxialPayload> = {
  type: 'component.coaxial',
  parsePayload: payload => ({
    componentId: payloadString(payload, 'componentId'),
    spacingMm: optionalNumber(payload, 'spacingMm') ?? 120,
    alternateSpin: optionalBoolean(payload, 'alternateSpin') ?? true,
    linkPolicy: payloadEnum(payload, 'linkPolicy', ['instance', 'independent'] as const, { fallback: 'instance' }),
  }),
  validate(document, payload) {
    sourceId(document, payload.componentId)
    if (!(Math.abs(payload.spacingMm) > 0)) throw new FastLDAError({ code: 'E_INVALID_PARAM', message: '共轴间距不能为 0' })
  },
  apply(draft, payload, ctx) {
    const cloneId = cloneOne(draft, payload.componentId, ctx, payload.linkPolicy)
    if (payload.alternateSpin) flipSpin(draft, cloneId)
    relationUpsert.apply(draft, {
      kind: 'coaxial', memberIds: [payload.componentId, cloneId],
      rule: { spacingMm: payload.spacingMm, stackAxis: 'z' }, linkPolicy: payload.linkPolicy,
    }, ctx)
  },
  affected: (_document, payload) => [payload.componentId],
  describe: () => '创建共轴旋翼',
}
