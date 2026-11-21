import { toAiErrorPayload } from '@fastlda/ai'
import type {
  CommandGatewayPort,
  ContextComponent,
  ContextRelation,
  DesignLookupPort,
  ParamSourceKind,
} from '@fastlda/ai'
import { IPC_CHANNELS } from '../public/channels'
import type { MainModule, MainModuleContext } from '../public/module-registry'
import { AI_IPC } from './ipc-channels'
import type { IpcHandler } from './ipc-handlers'
import { createSafeStorageBackend } from './safe-storage-backend'
import { createMainAiModule } from './service'

interface SnapshotComponent extends Omit<ContextComponent, 'paramSources'> {
  paramSources?: Record<string, { kind: ParamSourceKind }>
}

interface DesignSnapshot {
  revision?: number
  components?: Record<string, SnapshotComponent>
  relations?: Record<string, ContextRelation>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function createSnapshotLookup(state: { document: DesignSnapshot | null; selection: string[] }): DesignLookupPort {
  const components = (): ContextComponent[] => Object.values(state.document?.components ?? {}).slice(0, 512).map(component => ({
    ...component,
    paramSources: Object.fromEntries(Object.entries(component.paramSources ?? {}).map(([key, source]) => [key, source.kind])),
  }))
  const relations = (): ContextRelation[] => Object.values(state.document?.relations ?? {})
  return {
    getRevision: () => typeof state.document?.revision === 'number' ? state.document.revision : 0,
    getComponent: id => components().find(component => component.id === id) ?? null,
    listComponents: components,
    getRelation: id => relations().find(relation => relation.id === id) ?? null,
    listRelations: relations,
    getLink: () => null,
    listAvailableRules: () => [],
    getSelection: () => [...state.selection],
    validate: () => [],
  }
}

function createDeferredGateway(): CommandGatewayPort {
  const unavailable = (): never => {
    throw new Error('AI 预览由当前编辑器的命令系统创建')
  }
  return { preview: unavailable, applyPreview: unavailable, rejectPreview: unavailable }
}

export const mainModule: MainModule = {
  id: 'ai',
  async register(ctx: MainModuleContext): Promise<void> {
    const state: { document: DesignSnapshot | null; selection: string[] } = { document: null, selection: [] }
    const module = await createMainAiModule({
      appDataDir: ctx.paths.userData,
      secretBackend: createSafeStorageBackend(),
      gateway: createDeferredGateway(),
      lookup: createSnapshotLookup(state),
      deferPreview: true,
      logSink: record => ctx.logger.debug('AI 运行记录', record),
    })

    const register = (channel: (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS], handler: IpcHandler): void => {
      ctx.router.register(channel, async payload => {
        try {
          return await handler(payload)
        } catch (error) {
          throw toAiErrorPayload(error)
        }
      })
    }

    register(IPC_CHANNELS.AI_STATUS, module.handlers[AI_IPC.getStatus] as IpcHandler)
    register(IPC_CHANNELS.AI_CLEAR_CREDENTIAL, module.handlers[AI_IPC.clearSecrets] as IpcHandler)
    register(IPC_CHANNELS.AI_SET_CREDENTIAL, async payload => {
      const input = asRecord(payload) ?? {}
      const secret = typeof input.secret === 'string' ? input.secret : ''
      const settings = {
        name: typeof input.name === 'string' && input.name.trim() ? input.name : '默认模型',
        baseUrl: input.baseUrl,
        model: input.model,
        authMode: secret ? 'bearer' : 'none',
        ...(secret ? { secret } : {}),
        ...(asRecord(input.params) ? { params: input.params } : {}),
      }
      const status = await module.status() as { defaultProviderId?: string | null }
      if (status.defaultProviderId) {
        return (module.handlers[AI_IPC.updateProvider] as IpcHandler)({ ...settings, providerId: status.defaultProviderId })
      }
      return (module.handlers[AI_IPC.saveProvider] as IpcHandler)({ ...settings, makeDefault: true })
    })
    register(IPC_CHANNELS.AI_SUGGEST_COMMANDS, async payload => {
      const input = asRecord(payload) ?? {}
      state.document = asRecord(input.document) as DesignSnapshot | null
      state.selection = Array.isArray(input.selection)
        ? input.selection.filter((id): id is string => typeof id === 'string')
        : []
      return (module.handlers[AI_IPC.runTurn] as IpcHandler)({
        text: input.prompt,
        selection: state.selection,
      })
    })
  },
}
