/**
 * AI IPC 处理器（主进程）
 *
 * 这个文件**不 import electron**：它只把 `AiService` 的方法包成"入参校验 + 错误脱敏"的函数表，
 * 由 `main/index.ts` 交给 `ipcMain.handle` 逐条注册（通道名来自 `ipc-channels.ts` 的白名单）。
 * 好处：①通道与载荷可以纯 node 测试；②渲染进程能拿到的字段集合在这里被显式收窄。
 *
 * 安全要点：
 * - 返回给渲染进程的对象里**没有明文密钥**，只有 `hasSecret: boolean`；
 * - 所有异常一律转成 `{ code, message }`（message 已脱敏），不把堆栈/响应原文跨进程；
 * - `accept-preview` 的 `confirmedByUser` 必须为字面量 `true`，否则服务层拒绝（W2）。
 */

import { toAiErrorPayload } from '@fastlda/ai'
import type {
  AiContextView,
  AiPolicy,
  AiService,
  ComponentId,
  ProviderCapabilities,
  RecentOperation,
  ScadAdapter,
  ScadEnvelope,
} from '@fastlda/ai'
import { AI_IPC } from './ipc-channels'

export type IpcHandler = (payload: unknown) => Promise<unknown>

export interface AiIpcHandlerDeps {
  service: AiService
  /** 可选：定制几何入口（SimpleCADAPI 不可用时按钮禁用，这里只负责转发探测与生成） */
  scad?: ScadAdapter
  /** 清空本次运行期的临时密钥 */
  clearEphemeralSecrets?: () => void
}

/** 单张视图图像上限（base64 字符数；约 3 MB 原始字节） */
const IMAGE_BASE64_MAX = 4 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(payload: unknown, what: string): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new Error(`${what} 的载荷必须是对象`)
  }
  return payload
}

function readString(source: Record<string, unknown>, key: string, required = true): string {
  const value = source[key]
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length > 0 || !required) return value
  }
  if (required) throw new Error(`缺少字段 ${key}`)
  return ''
}

function readStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('期望字符串数组')
  return value.filter((item): item is string => typeof item === 'string')
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) throw new Error('期望对象')
  return value
}

function readView(value: unknown): AiContextView | undefined {
  if (value === undefined || value === null) return undefined
  const record = asRecord(value, 'view')
  if (record.included !== true) {
    return { included: false, reason: 'userDeclined' }
  }
  const image = readRecord(record.image)
  if (image === undefined) {
    return { included: false, reason: 'noView' }
  }
  const dataBase64 = readString(image, 'dataBase64')
  if (dataBase64.length > IMAGE_BASE64_MAX) {
    throw new Error('视图图像超过单次 IPC 上限，请降低截图分辨率')
  }
  const mime = image.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  const bytes = typeof image.bytes === 'number' ? image.bytes : Math.floor((dataBase64.length * 3) / 4)
  return {
    included: true,
    image: {
      mime,
      width: typeof image.width === 'number' ? image.width : 0,
      height: typeof image.height === 'number' ? image.height : 0,
      dataBase64,
      bytes,
    },
    ...(readRecord(record.camera) === undefined
      ? {}
      : {
          camera: {
            position: toVec3(readRecord(record.camera)?.position, [0, 0, 0]),
            target: toVec3(readRecord(record.camera)?.target, [0, 0, 0]),
            projection: readRecord(record.camera)?.projection === 'ortho' ? 'ortho' : 'persp',
          } as AiContextView['camera'],
        }),
    ...(Array.isArray(record.markers)
      ? {
          markers: record.markers
            .filter((item): item is Record<string, unknown> => isRecord(item))
            .slice(0, 32)
            .map((marker) => ({
              x: clamp01(typeof marker.x === 'number' ? marker.x : 0.5),
              y: clamp01(typeof marker.y === 'number' ? marker.y : 0.5),
              label: typeof marker.label === 'string' ? marker.label.slice(0, 32) : '',
              candidateIds: readStringArray(marker.candidateIds) ?? [],
            })),
        }
      : {}),
    ...(typeof record.sourceRevision === 'number' ? { sourceRevision: record.sourceRevision } : {}),
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function toVec3(value: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) return fallback
  const [x, y, z] = value as [unknown, unknown, unknown]
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return fallback
  return [x, y, z]
}

function readRecentOperations(value: unknown): RecentOperation[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return undefined
  return value
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .slice(0, 20)
    .map((item) => ({
      type: typeof item.type === 'string' ? item.type : 'unknown',
      timestampMs: typeof item.timestampMs === 'number' ? item.timestampMs : 0,
      source: item.source === 'ai' ? 'ai' : item.source === 'import' ? 'import' : item.source === 'system' ? 'system' : 'user',
      ...(typeof item.label === 'string' ? { label: item.label } : {}),
      affectedIds: readStringArray(item.affectedIds) ?? [],
    }))
}

function readCapabilities(value: unknown): Partial<ProviderCapabilities> | undefined {
  const record = readRecord(value)
  if (record === undefined) return undefined
  const out: Partial<ProviderCapabilities> = {}
  const states = ['verified', 'unsupported', 'unverified'] as const
  for (const key of ['tools', 'jsonSchema', 'vision', 'streaming'] as const) {
    const candidate = record[key]
    if (typeof candidate === 'string' && (states as readonly string[]).includes(candidate)) {
      out[key] = candidate as (typeof states)[number]
    }
  }
  const toolChoice = record.toolChoice
  if (typeof toolChoice === 'string' && ['none', 'auto', 'required', 'unverified'].includes(toolChoice)) {
    out.toolChoice = toolChoice as ProviderCapabilities['toolChoice']
  }
  return out
}

export function createAiIpcHandlers(deps: AiIpcHandlerDeps): Record<string, IpcHandler> {
  const { service, scad } = deps

  return {
    [AI_IPC.getStatus]: async () => service.getStatus(),

    [AI_IPC.listProviders]: async () => service.listProviders(),

    [AI_IPC.getProvider]: async (payload) => {
      const record = asRecord(payload, 'get-provider')
      return service.getProvider(readString(record, 'providerId'))
    },

    [AI_IPC.saveProvider]: async (payload) => {
      const record = asRecord(payload, 'save-provider')
      return service.saveProvider({
        name: readString(record, 'name'),
        baseUrl: readString(record, 'baseUrl'),
        model: readString(record, 'model'),
        ...(record.authMode === 'none' || record.authMode === 'bearer' || record.authMode === 'header'
          ? { authMode: record.authMode }
          : {}),
        ...(typeof record.headerName === 'string' ? { headerName: record.headerName } : {}),
        ...(readCapabilities(record.capabilities) === undefined
          ? {}
          : { capabilities: readCapabilities(record.capabilities) }),
        ...(readRecord(record.params) === undefined ? {} : { params: readRecord(record.params) as never }),
        ...(readRecord(record.ui) === undefined ? {} : { ui: readRecord(record.ui) as never }),
        // 密钥：只在这一次 IPC 里出现，落到 SecretManager 后立即丢弃引用
        ...(typeof record.secret === 'string' && record.secret.length > 0 ? { secret: record.secret } : {}),
        ...(record.makeDefault === true ? { makeDefault: true } : {}),
      })
    },

    [AI_IPC.updateProvider]: async (payload) => {
      const record = asRecord(payload, 'update-provider')
      const providerId = readString(record, 'providerId')
      return service.updateProvider(providerId, {
        ...(typeof record.name === 'string' ? { name: record.name } : {}),
        ...(typeof record.baseUrl === 'string' ? { baseUrl: record.baseUrl } : {}),
        ...(typeof record.model === 'string' ? { model: record.model } : {}),
        ...(record.authMode === 'none' || record.authMode === 'bearer' || record.authMode === 'header'
          ? { authMode: record.authMode }
          : {}),
        ...(typeof record.headerName === 'string' ? { headerName: record.headerName } : {}),
        ...(readCapabilities(record.capabilities) === undefined
          ? {}
          : { capabilities: readCapabilities(record.capabilities) }),
        ...(readRecord(record.params) === undefined ? {} : { params: readRecord(record.params) as never }),
        ...(readRecord(record.ui) === undefined ? {} : { ui: readRecord(record.ui) as never }),
        ...(typeof record.secret === 'string' && record.secret.length > 0 ? { secret: record.secret } : {}),
      })
    },

    [AI_IPC.deleteProvider]: async (payload) => {
      const record = asRecord(payload, 'delete-provider')
      return service.deleteProvider(readString(record, 'providerId'))
    },

    [AI_IPC.setDefaultProvider]: async (payload) => {
      const record = asRecord(payload, 'set-default-provider')
      const providerId = record.providerId === null ? null : readString(record, 'providerId')
      await service.setDefaultProvider(providerId)
      return { ok: true }
    },

    [AI_IPC.testConnection]: async (payload) => {
      const record = asRecord(payload, 'test-connection')
      return service.testConnection(readString(record, 'providerId'))
    },

    [AI_IPC.runTurn]: async (payload) => {
      const record = asRecord(payload, 'run-turn')
      return service.runTurn({
        text: readString(record, 'text'),
        // 联网能力默认允许；false 仅保留给程序化隐私调用，不代表每个回合都发请求。
        webSearch: record.webSearch !== false,
        ...(typeof record.webSearchQuery === 'string' ? { webSearchQuery: record.webSearchQuery } : {}),
        ...(typeof record.providerId === 'string' ? { providerId: record.providerId } : {}),
        mode: record.mode === 'plan' || record.mode === 'auto' || record.mode === 'develop' ? record.mode : 'approval',
        ...(typeof record.sessionId === 'string' ? { sessionId: record.sessionId } : {}),
        ...(record.reasoningEffort === null || record.reasoningEffort === 'none' || record.reasoningEffort === 'low' || record.reasoningEffort === 'high' || record.reasoningEffort === 'max'
          ? { reasoningEffort: record.reasoningEffort }
          : {}),
        ...(readStringArray(record.enabledTools) === undefined ? {} : { enabledTools: readStringArray(record.enabledTools) }),
        ...(Array.isArray(record.history) ? {
          history: record.history.filter(item => isRecord(item) && (item.role === 'user' || item.role === 'assistant')).map(item => ({
            role: item.role as 'user' | 'assistant', content: typeof item.content === 'string' ? item.content : '',
          })),
        } : {}),
        ...(readStringArray(record.selection) === undefined
          ? {}
          : { selection: readStringArray(record.selection) as ComponentId[] }),
        ...(readView(record.view) === undefined ? {} : { view: readView(record.view) }),
        ...(record.imageConsent === true ? { imageConsent: true } : {}),
        ...(readRecentOperations(record.recentOperations) === undefined
          ? {}
          : { recentOperations: readRecentOperations(record.recentOperations) }),
        ...(readRecord(record.globals) === undefined
          ? {}
          : { globals: readRecord(record.globals) as Record<string, number | string | boolean> }),
      })
    },

    [AI_IPC.acceptPreview]: async (payload) => {
      const record = asRecord(payload, 'accept-preview')
      const previewId = readString(record, 'previewId')
      const expectedRevision = record.expectedRevision
      if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
        throw new Error('expectedRevision 必须是非负整数')
      }
      // 只有 UI 上"用户点击接受"才会带 confirmedByUser: true；模型侧没有这条通道
      return service.acceptPreview({
        previewId,
        expectedRevision,
        confirmedByUser: record.confirmedByUser === true,
      })
    },

    [AI_IPC.rejectPreview]: async (payload) => {
      const record = asRecord(payload, 'reject-preview')
      return service.rejectPreview(readString(record, 'previewId'))
    },

    [AI_IPC.clearSecrets]: async () => {
      deps.clearEphemeralSecrets?.()
      return { ok: true }
    },

    [AI_IPC.scadProbe]: async (payload) => {
      if (scad === undefined) {
        return { available: false, reason: '定制几何未启用', hint: 'ai.scad.notConfigured' }
      }
      const record = payload === undefined || payload === null ? {} : asRecord(payload, 'scad-probe')
      if (record.generate !== true) {
        return scad.probe()
      }
      const envelope = readRecord(record.envelope) ?? {}
      const typedEnvelope: ScadEnvelope = {
        maxBBox: toVec3(envelope.maxBBox, [200, 200, 200]),
        mountPoint: toVec3(envelope.mountPoint, [0, 0, 0]),
        axis: toVec3(envelope.axis, [1, 0, 0]),
      }
      const parameters = readRecord(record.parameters) ?? {}
      const result = await scad.generate({
        componentId: readString(record, 'componentId'),
        baseRevision: typeof record.baseRevision === 'number' ? record.baseRevision : 0,
        partType: readString(record, 'partType'),
        requirementText: readString(record, 'requirementText', false),
        parameters: parameters as Record<string, number | string | boolean>,
        envelope: typedEnvelope,
        ...(typeof record.assetId === 'string' ? { assetId: record.assetId } : {}),
      })
      // 只回传摘要与候选命令（命令仍是"候选"，必须走统一 preview → 用户接受）
      return {
        ok: result.ok,
        message: result.message,
        errors: result.errors,
        timedOut: result.timedOut,
        commands: result.commands,
        measured: result.response?.measured,
        provenance: result.response?.provenance,
      }
    },
  }
}

/** 统一包装：把处理器挂到宿主 router 上，并把异常转成脱敏载荷 */
export function bindAiIpcHandlers(
  handlers: Record<string, IpcHandler>,
  register: (channel: string, handler: IpcHandler) => void,
): void {
  for (const channel of Object.keys(handlers)) {
    const handler = handlers[channel]
    if (handler === undefined) continue
    register(channel, async (payload: unknown) => {
      try {
        return await handler(payload)
      } catch (error) {
        // 跨进程只给 code + 脱敏 message；堆栈留在主进程日志
        throw toAiErrorPayload(error)
      }
    })
  }
}

/** 供主进程判断某条策略是否允许"AI 侧资产写入"（界面据此显示/灰掉按钮） */
export function describePolicy(policy: AiPolicy): {
  previewOnly: boolean
  maxCommandsPerPlan: number
  imageSendingAllowed: boolean
  assetWriteAllowed: boolean
} {
  return {
    previewOnly: policy.mode === 'preview_only',
    maxCommandsPerPlan: policy.maxCommandsPerPlan,
    imageSendingAllowed: policy.allowImageSending,
    assetWriteAllowed: policy.allowAssetWrite,
  }
}
