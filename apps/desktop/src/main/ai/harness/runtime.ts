/** Harness 主进程组合根：少量入口隐藏扩展、审批和宿主工具细节。 */

import type { HarnessEventSink, HarnessToolContext, WebSearchPort } from '@fastlda/ai'
import { createApprovalBroker } from './approvals'
import { createExtensionStore } from './extensions'
import type { ExtensionSnapshot } from './extensions'
import { createHostTools } from './host-tools'
import type { ApprovalBroker, HostToolRegistry } from './host-tools'
import { createNativeTools } from './native-tools'
import { createCheckpointStore } from './checkpoints'
import type { CheckpointStore } from './checkpoints'
import { createSessionStore } from './sessions'
import type { SessionStore } from './sessions'
import { createMcpRegistry } from './mcp'
import type { McpRegistry } from './mcp'
import { createPlanStore } from './plans'
import type { PlanStore } from './plans'
import { createTerminalManager, createTerminalTools } from './terminal'
import type { TerminalManager } from './terminal'
import { guardedPath } from './host-tools'

export interface HarnessRuntimeOptions {
  appDataDir: string
  preferredWorkspace?: string
  emit: HarnessEventSink
  webSearch?: WebSearchPort
  fetchImpl?: typeof fetch
}

export interface HarnessCapabilities extends ExtensionSnapshot {
  tools: { name: string; description: string; permission: string; enabled: boolean }[]
}

export interface HarnessRuntime {
  tools: HostToolRegistry
  sessions: SessionStore
  checkpoints: CheckpointStore
  mcp: McpRegistry
  plans: PlanStore
  terminal: TerminalManager
  restoreCheckpoint(input: { id?: string; runId?: string }, sessionId: string): Promise<unknown>
  capabilities(): Promise<HarnessCapabilities>
  instructions(context: HarnessToolContext): Promise<string>
  approve(approvalId: string, approved: boolean): boolean
  requestApproval: ApprovalBroker['request']
  resolveNative(callId: string, result: unknown): boolean
  setWorkspace(root: string): Promise<HarnessCapabilities>
  setEnabled(kind: 'skill' | 'plugin' | 'tool', id: string, enabled: boolean): Promise<HarnessCapabilities>
  installSkill(sourceDirectory: string): Promise<HarnessCapabilities>
  installPlugin(sourceFile: string): Promise<HarnessCapabilities>
  dispose(): void
}

export async function createHarnessRuntime(options: HarnessRuntimeOptions): Promise<HarnessRuntime> {
  const extensions = await createExtensionStore(options.appDataDir, options.preferredWorkspace)
  const sessions = await createSessionStore(options.appDataDir)
  const checkpoints = await createCheckpointStore(options.appDataDir)
  const plans = await createPlanStore(options.appDataDir)
  const approvals = createApprovalBroker(options.emit)
  const host = createHostTools({ extensions, approvals, checkpoints, ...(options.webSearch ? { webSearch: options.webSearch } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
  const native = createNativeTools({ emit: options.emit, approvals })
  const mcp = await createMcpRegistry(options.appDataDir, options.fetchImpl ?? fetch)
  const mcpTools: HostToolRegistry = {
    refresh: async () => undefined,
    definitions: () => [
      { name: 'mcp.servers', permission: 'R0', description: '列出 MCP 服务器、协议版本与连接状态', fields: [] },
      { name: 'mcp.connect', permission: 'W3', description: '连接并发现指定 MCP 服务器的工具', fields: [] },
      ...mcp.tools().map(tool => ({ name: tool.qualifiedName, permission: tool.readOnly ? 'R0' as const : 'W3' as const, description: tool.description, fields: [] })),
    ],
    schemas: context => [
      { type: 'function' as const, function: { name: 'mcp.servers', description: '列出 MCP 服务器、协议版本与连接状态', parameters: { type: 'object', properties: {} } } },
      ...(context?.mode === 'plan' ? [] : [{ type: 'function' as const, function: { name: 'mcp.connect', description: '连接并发现指定 MCP 服务器的工具', parameters: { type: 'object', properties: { serverId: { type: 'string' } }, required: ['serverId'] } } }]),
      ...mcp.tools().filter(tool => !(context?.mode === 'plan' && !tool.readOnly) && (!context?.enabledTools || context.enabledTools.includes(tool.qualifiedName))).map(tool => ({ type: 'function' as const, function: { name: tool.qualifiedName, description: tool.description, parameters: tool.inputSchema } })),
    ],
    permissionOf: name => name === 'mcp.servers' ? 'R0' : name === 'mcp.connect' ? 'W3' : mcp.tools().find(tool => tool.qualifiedName === name)?.readOnly ? 'R0' : name.startsWith('mcp.') ? 'W3' : null,
    execute: async (caller, name, args, context = { aiRunId: 'direct', sessionId: 'direct', mode: 'approval' }) => {
      if (caller !== 'model') return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: 'MCP 工具只能由 harness 调用' }
      try {
        if (name === 'mcp.servers') return { ok: true, result: { servers: await mcp.list() } }
        const descriptor = mcp.tools().find(tool => tool.qualifiedName === name)
        const readOnly = descriptor?.readOnly === true
        if (context.mode === 'plan' && name !== 'mcp.servers' && !readOnly) throw new Error('AI_E_PERMISSION_DENIED: 计划模式不能启动或修改 MCP 状态')
        if (name === 'mcp.connect' || !readOnly) {
          const approved = await approvals.request({ toolName: name, summary: name === 'mcp.connect' ? `连接 MCP：${String(args.serverId ?? '')}` : `调用 MCP 工具：${name}`, args, context })
          if (!approved) throw new Error('AI_E_PERMISSION_DENIED: 用户拒绝了 MCP 操作')
        }
        if (name === 'mcp.connect') return { ok: true, result: { server: await mcp.connect(String(args.serverId ?? '')) } }
        if (!descriptor) throw new Error('E_MCP_TOOL_NOT_FOUND: 请先发现并连接服务器')
        return { ok: true, result: await mcp.call(name, args, context.signal as AbortSignal | undefined) }
      } catch (error) { return { ok: false, code: error instanceof Error && error.message.startsWith('AI_E_') ? 'AI_E_PERMISSION_DENIED' : 'E_MCP_FAILED', message: error instanceof Error ? error.message : String(error) } }
    },
  }
  const terminal = createTerminalManager()
  const terminalTools = createTerminalTools(terminal, approvals, async cwd => (await guardedPath(extensions.workspaceRoot(), cwd)).target)
  const tools: HostToolRegistry = {
    definitions: () => [...host.definitions(), ...native.definitions(), ...mcpTools.definitions(), ...terminalTools.definitions()],
    schemas: context => [...host.schemas(context), ...native.schemas(context), ...mcpTools.schemas(context), ...terminalTools.schemas(context)],
    execute: (caller, name, args, context) => native.permissionOf(name)
      ? native.execute(caller, name, args, context)
      : mcpTools.permissionOf(name) ? mcpTools.execute(caller, name, args, context)
        : terminalTools.permissionOf(name) ? terminalTools.execute(caller, name, args, context) : host.execute(caller, name, args, context),
    permissionOf: name => native.permissionOf(name) ?? mcpTools.permissionOf(name) ?? terminalTools.permissionOf(name) ?? host.permissionOf(name),
    refresh: host.refresh,
  }
  await tools.refresh()
  const capabilities = async (): Promise<HarnessCapabilities> => {
    await tools.refresh()
    const snapshot = await extensions.snapshot()
    return {
      ...snapshot,
      tools: tools.definitions().map(tool => ({
        name: tool.name, description: tool.description, permission: tool.permission,
        enabled: !snapshot.disabledTools.includes(tool.name),
      })),
    }
  }
  return {
    tools,
    sessions,
    checkpoints,
    mcp,
    plans,
    terminal,
    restoreCheckpoint: (input, sessionId) => tools.execute('model', 'checkpoints.restore', input, {
      aiRunId: `user_restore_${Date.now()}`, sessionId, mode: 'approval',
    }),
    capabilities,
    instructions: async () => { await tools.refresh(); return extensions.promptSection() },
    approve: approvals.resolve,
    requestApproval: request => approvals.request(request),
    resolveNative: native.resolve,
    dispose: () => { approvals.dispose(); mcp.dispose(); terminal.dispose() },
    async setWorkspace(root) { await extensions.setWorkspace(root); return capabilities() },
    async setEnabled(kind, id, enabled) { await extensions.setEnabled(kind, id, enabled); await tools.refresh(); return capabilities() },
    async installSkill(source) { await extensions.installSkill(source); return capabilities() },
    async installPlugin(source) { await extensions.installPlugin(source); return capabilities() },
  }
}
