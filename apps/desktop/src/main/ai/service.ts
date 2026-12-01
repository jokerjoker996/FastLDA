/**
 * 主进程 AI 组合根（**不 import electron**，因此可以在纯 node 下测试）
 *
 * 装配清单（对应 04 §4.1 的架构图）：
 * ```
 * SecretManager  ← SecretBackendPort（Electron safeStorage，由 index.ts 注入）
 * ProviderStore  ← ConfigFilePort（ai-providers.json，原子写）
 * ModelClient    ← FetchLike / ClockPort / TimerPort（只有主进程出网）
 * ToolRegistry   ← DesignLookupPort（只读）+ CommandGatewayPort（唯一写路径）
 * AiService      ← 以上全部 + 策略
 * IpcHandlers    ← AiService（载荷校验 + 脱敏）
 * ScadAdapter    ← ScadRunnerPort（spawn 由主进程实现）
 * ```
 * 启动顺序要求：**必须在 `app.whenReady()` 之后**构造（`safeStorage` 的前置条件）。
 */

import {
  createAiPolicy,
  createAiService,
  createDefaultCommandCatalog,
  createModelClient,
  createProviderStore,
  createSafeLogger,
  createScadAdapter,
  createSecretManager,
  createToolRegistry,
} from '@fastlda/ai'
import type {
  AiPolicy,
  AiService,
  CommandGatewayPort,
  DesignLookupPort,
  ParamRangePort,
  RecentOperation,
  SafeLogRecord,
  ScadAdapter,
  ScadInspectPort,
  ScadRunnerPort,
  SecretBackendPort,
  ViewCapturePort,
  HarnessEventSink,
  HarnessToolContext,
  ToolRegistry,
} from '@fastlda/ai'
import { createAiPaths, dayStampOf } from './paths'
import type { AiPaths } from './paths'
import { createEncryptedSecretFiles, createJsonConfigFile, ensureDirectory } from './file-ports'
import { createNodePorts } from './node-ports'
import { createAiIpcHandlers } from './ipc-handlers'
import type { AiIpcHandlerDeps, IpcHandler } from './ipc-handlers'
import { appendFile } from 'node:fs/promises'
import { createWebSearch } from './web-search'
import type { PlanStore } from './harness/plans'

export interface MainAiModuleOptions {
  /** `app.getPath('userData')` 的父级应用数据目录（**不读全局**，由调用方传入） */
  appDataDir: string
  /** 桌面宿主的真实应用版本，不来自模型输入。 */
  appVersion?: string
  /** 密钥后端：`createSafeStorageBackend()`（必须在 app ready 之后调用） */
  secretBackend: SecretBackendPort
  /** 统一命令系统入口（`CommandBus` 的 preview/applyPreview/rejectPreview） */
  gateway: CommandGatewayPort
  /** 只读设计快照 */
  lookup: DesignLookupPort
  ranges?: ParamRangePort
  scadRunner?: ScadRunnerPort
  scadInspect?: ScadInspectPort
  view?: ViewCapturePort
  policy?: Partial<AiPolicy>
  fetchImpl?: typeof fetch
  hash?: (text: string) => string
  recentOperations?: () => RecentOperation[]
  logSink?: (record: SafeLogRecord) => void
  /** 关掉文件日志（测试用） */
  disableFileLog?: boolean
  /** 由渲染进程的命令总线创建预览；主进程只生成并校验命令。 */
  deferPreview?: boolean
  /** 可选宿主工具：文件、shell、技能、插件等。 */
  hostTools?: ToolRegistry
  onEvent?: HarnessEventSink
  /** 当前技能/插件的渐进式发现摘要。 */
  harnessInstructions?: (context: HarnessToolContext) => string | Promise<string>
  plans?: PlanStore
}

export interface MainAiModule {
  paths: AiPaths
  service: AiService
  handlers: Record<string, IpcHandler>
  handlerDeps: AiIpcHandlerDeps
  scad: ScadAdapter | null
  /** 当前状态（给主窗口首屏用；不含密钥） */
  status(): Promise<unknown>
  /** 退出前调用：清掉临时密钥 */
  dispose(): Promise<void>
}

export async function createMainAiModule(options: MainAiModuleOptions): Promise<MainAiModule> {
  const paths = createAiPaths(options.appDataDir)
  const ports = createNodePorts(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl })

  // 目录准备好（失败只降级：不阻塞设计功能）
  await ensureDirectory(paths.root)
  await ensureDirectory(paths.secretsDir)
  if (options.disableFileLog !== true) {
    await ensureDirectory(paths.logsDir)
  }

  const fileSink =
    options.disableFileLog === true ? undefined : createFileLogSink(paths)
  const sink = (record: SafeLogRecord): void => {
    options.logSink?.(record)
    fileSink?.(record)
  }

  const logger = createSafeLogger({ clock: ports.clock, sink, maxRecords: 500 })

  const secretManager = createSecretManager({
    backend: options.secretBackend,
    files: createEncryptedSecretFiles({
      secretsDir: paths.secretsDir,
      secretFileOf: (providerId) => paths.secretFile(providerId),
    }),
    logger,
  })

  const providerStore = createProviderStore({
    file: createJsonConfigFile(paths.providersFile),
    clock: ports.clock,
    ids: ports.ids,
    logger,
  })

  const client = createModelClient({
    fetch: ports.fetch,
    clock: ports.clock,
    timers: ports.timers,
    logger,
    aborter: ports.aborter,
  })

  const catalog = createDefaultCommandCatalog()
  const policy = createAiPolicy(options.policy ?? {})

  const designTools = createToolRegistry({
    lookup: options.lookup,
    gateway: options.gateway,
    catalog,
    policy,
    ...(options.ranges === undefined ? {} : { ranges: options.ranges }),
    ...(options.view === undefined ? {} : { view: options.view }),
  })
  const tools = options.hostTools ? combineRegistries(designTools, options.hostTools) : designTools

  const service = createAiService({
    providers: providerStore,
    secrets: secretManager,
    client,
    tools,
    catalog,
    lookup: options.lookup,
    gateway: options.gateway,
    policy,
    clock: ports.clock,
    ids: ports.ids,
    logger,
    appVersion: options.appVersion ?? '0.0.0-development',
    webSearch: createWebSearch(options.fetchImpl ?? fetch),
    ...(options.ranges === undefined ? {} : { ranges: options.ranges }),
    ...(options.recentOperations === undefined ? {} : { recentOperations: options.recentOperations }),
    ...(options.deferPreview === undefined ? {} : { deferPreview: options.deferPreview }),
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
    ...(options.harnessInstructions === undefined ? {} : { harnessInstructions: options.harnessInstructions }),
    ...(options.plans === undefined ? {} : { plans: options.plans }),
  })

  const scad =
    options.scadRunner === undefined
      ? null
      : createScadAdapter({
          runner: options.scadRunner,
          clock: ports.clock,
          ids: ports.ids,
          logger,
          ...(options.hash === undefined ? {} : { hash: options.hash }),
          ...(options.scadInspect === undefined ? {} : { inspect: options.scadInspect }),
        })

  const handlerDeps: AiIpcHandlerDeps = {
    service,
    ...(scad === null ? {} : { scad }),
    clearEphemeralSecrets: () => secretManager.clearEphemeral(),
  }

  const handlers = createAiIpcHandlers(handlerDeps)

  // 启动记录只写结构性事实：**不写任何绝对路径**（04 §5.8 禁止记录用户文件绝对路径）
  logger.log({ event: 'ai.module.ready', timestampMs: ports.clock.now(), fileLog: options.disableFileLog !== true })

  return {
    paths,
    service,
    handlers,
    handlerDeps,
    scad,
    status: () => service.getStatus(),
    dispose: async () => {
      secretManager.clearEphemeral()
      logger.log({ event: 'ai.module.disposed', timestampMs: ports.clock.now() })
    },
  }
}

/**
 * 按天轮转的脱敏 JSONL 日志。
 * 写日志失败**不得**影响 AI 或设计功能：所有错误吞掉（04 §4.5 降级矩阵）。
 */
function createFileLogSink(paths: AiPaths): (record: SafeLogRecord) => void {
  return (record) => {
    try {
      const filePath = paths.logFile(dayStampOf(record.timestampMs))
      void appendFile(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 }).catch(() => undefined)
    } catch {
      // 忽略：日志失败不得影响 AI 或设计功能
    }
  }
}

function dayStampFromMs(timestampMs: number): string {
  const date = new Date(timestampMs)
  const year = date.getFullYear().toString().padStart(4, '0')
  const month = (date.getMonth() + 1).toString().padStart(2, '0')
  const day = date.getDate().toString().padStart(2, '0')
  return `${year}${month}${day}`
}


function combineRegistries(design: ToolRegistry, host: ToolRegistry): ToolRegistry {
  return {
    definitions: () => [...design.definitions(), ...host.definitions()],
    schemas: context => [...design.schemas(context), ...host.schemas(context)],
    execute: (caller, name, args, context) => design.permissionOf(name)
      ? design.execute(caller, name, args, context)
      : host.execute(caller, name, args, context),
    permissionOf: name => design.permissionOf(name) ?? host.permissionOf(name),
  }
}
