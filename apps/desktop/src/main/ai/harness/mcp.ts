/** MCP 2025-06-18 客户端：stdio 与 Streamable HTTP，显式生命周期与有界消息。 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  enabled: boolean
}
export interface McpToolDescriptor {
  name: string
  qualifiedName: string
  description: string
  inputSchema: Record<string, unknown>
  readOnly: boolean
}
export interface McpServerStatus {
  config: McpServerConfig
  connected: boolean
  protocolVersion: string | null
  tools: number
  error: string | null
}
interface McpClient {
  initialize(): Promise<void>
  listTools(): Promise<Record<string, unknown>[]>
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  close(): void
}
interface RpcRequest { method: string; params?: unknown; timeoutMs?: number; signal?: AbortSignal }
interface JsonRpcResponse { jsonrpc?: string; id?: string | number; result?: unknown; error?: { code?: number; message?: string }; method?: string }

const PROTOCOL = '2025-06-18'
const MAX_MESSAGE = 4 * 1024 * 1024
function safeId(value: string): string {
  const id = value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error('E_MCP_ID: 服务器 id 需要小写字母、数字和连字符')
  return id
}
function childEnv(): Record<string, string> {
  const output: Record<string, string> = {}
  for (const key of ['PATH', 'Path', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'HOME', 'USERPROFILE', 'ELECTRON_RUN_AS_NODE']) {
    const value = process.env[key]
    if (value) output[key] = value
  }
  return output
}

class StdioClient implements McpClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private stderrTail = ''
  private sequence = 0
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>()
  constructor(private config: McpServerConfig) {}
  private async start(): Promise<void> {
    if (this.child) return
    if (!this.config.command) throw new Error('E_MCP_CONFIG: stdio 缺少 command')
    this.child = spawn(this.config.command, this.config.args ?? [], { shell: false, windowsHide: true, env: childEnv() })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', chunk => this.read(chunk))
    this.child.stderr?.setEncoding('utf8')
    this.child.stderr?.on('data', chunk => { this.stderrTail = `${this.stderrTail}${String(chunk)}`.slice(-4000) })
    this.child.once('error', error => this.failAll(error))
    this.child.once('close', code => this.failAll(new Error(`E_MCP_CLOSED: MCP 进程已退出（${code ?? 'unknown'}）${this.stderrTail ? `：${this.stderrTail}` : ''}`)))
  }
  private read(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > MAX_MESSAGE && !this.buffer.includes('\n')) { this.failAll(new Error('E_MCP_FRAME: 消息超过 4 MB')); return }
    while (true) {
      const index = this.buffer.indexOf('\n')
      if (index < 0) break
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let message: JsonRpcResponse
      try { message = JSON.parse(line) as JsonRpcResponse } catch { continue }
      if (message.method === 'ping' && message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, result: {} })
      if (message.id === undefined) continue
      const pending = this.pending.get(Number(message.id))
      if (!pending) continue
      this.pending.delete(Number(message.id)); clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(`E_MCP_RPC: ${message.error.message ?? '调用失败'}`))
      else pending.resolve(message.result)
    }
  }
  private send(value: unknown): void {
    if (!this.child) throw new Error('E_MCP_CLOSED')
    this.child.stdin.write(`${JSON.stringify(value)}\n`)
  }
  private failAll(error: Error): void {
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error) }
    this.pending.clear()
  }
  private async request(input: RpcRequest): Promise<unknown> {
    await this.start()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('E_MCP_TIMEOUT: MCP 请求超时')) }, input.timeoutMs ?? 20_000)
      this.pending.set(id, { resolve, reject, timer })
      const abort = (): void => {
        const item = this.pending.get(id)
        if (!item) return
        this.pending.delete(id); clearTimeout(item.timer)
        this.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'user cancelled' } })
        item.reject(new Error('AI_E_CANCELLED: MCP 调用已取消'))
      }
      input.signal?.addEventListener('abort', abort, { once: true })
      try { this.send({ jsonrpc: '2.0', id, method: input.method, ...(input.params === undefined ? {} : { params: input.params }) }) } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error) }
    })
  }
  async initialize(): Promise<void> {
    await this.request({ method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'FastLDA', version: '1.0.0' } } })
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  }
  async listTools(): Promise<Record<string, unknown>[]> {
    const result = await this.request({ method: 'tools/list', params: {} }) as { tools?: Record<string, unknown>[] }
    return Array.isArray(result.tools) ? result.tools : []
  }
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return await this.request({ method: 'tools/call', params: { name, arguments: args }, timeoutMs: 120_000, ...(signal ? { signal } : {}) }) as Record<string, unknown>
  }
  close(): void { this.child?.kill(); this.child = null; this.failAll(new Error('E_MCP_CLOSED')) }
}

class HttpClient implements McpClient {
  private sessionId: string | null = null
  private sequence = 0
  constructor(private config: McpServerConfig, private fetchImpl: typeof fetch) {}
  private async request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (!this.config.url || !/^https?:\/\//.test(this.config.url)) throw new Error('E_MCP_CONFIG: HTTP 地址无效')
    const response = await this.fetchImpl(this.config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL, 'mcp-method': method,
        ...(method === 'tools/call' && typeof params === 'object' && params !== null && typeof (params as { name?: unknown }).name === 'string' ? { 'mcp-name': String((params as { name: string }).name) } : {}),
        ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.sequence, method, params }), ...(signal ? { signal } : {}),
    })
    const session = response.headers.get('mcp-session-id')
    if (session) this.sessionId = session
    const text = await response.text()
    if (!response.ok) throw new Error(`E_MCP_HTTP: HTTP ${response.status}`)
    const data = response.headers.get('content-type')?.includes('text/event-stream')
      ? text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).filter(Boolean).at(-1)
      : text
    if (!data) throw new Error('E_MCP_RESPONSE: 空响应')
    const message = JSON.parse(data) as JsonRpcResponse
    if (message.error) throw new Error(`E_MCP_RPC: ${message.error.message ?? '调用失败'}`)
    return message.result
  }
  async initialize(): Promise<void> {
    await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'FastLDA', version: '1.0.0' } })
    // 初始化通知使用独立 POST；通知不需要读取 JSON 结果。
    if (!this.config.url) return
    await this.fetchImpl(this.config.url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL, 'mcp-method': 'notifications/initialized', ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
  }
  async listTools(): Promise<Record<string, unknown>[]> {
    const result = await this.request('tools/list', {}) as { tools?: Record<string, unknown>[] }
    return Array.isArray(result.tools) ? result.tools : []
  }
  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return await this.request('tools/call', { name, arguments: args }, signal) as Record<string, unknown>
  }
  close(): void { this.sessionId = null }
}

export interface McpRegistry {
  list(): Promise<McpServerStatus[]>
  add(input: unknown): Promise<McpServerStatus[]>
  remove(id: string): Promise<McpServerStatus[]>
  setEnabled(id: string, enabled: boolean): Promise<McpServerStatus[]>
  connect(id: string): Promise<McpServerStatus>
  tools(): McpToolDescriptor[]
  call(qualifiedName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  dispose(): void
}

export async function createMcpRegistry(appDataDir: string, fetchImpl: typeof fetch = fetch): Promise<McpRegistry> {
  const root = join(appDataDir, 'copilot')
  await mkdir(root, { recursive: true })
  const file = join(root, 'mcp.json')
  let configs: McpServerConfig[] = []
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown
    if (Array.isArray(parsed)) configs = parsed.filter(item => typeof item === 'object' && item !== null).map(item => normalizeConfig(item))
  } catch { /* 首次或损坏配置从空清单开始，连接状态另行报告。 */ }
  const clients = new Map<string, McpClient>()
  const cache = new Map<string, McpToolDescriptor[]>()
  const errors = new Map<string, string>()
  const protocols = new Map<string, string>()
  function configOf(id: string): McpServerConfig {
    const config = configs.find(item => item.id === id)
    if (!config) throw new Error(`E_MCP_NOT_FOUND: ${id}`)
    return config
  }
  async function persist(): Promise<void> {
    const temp = `${file}.${Date.now()}.tmp`
    await writeFile(temp, JSON.stringify(configs, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  }
  async function connect(id: string): Promise<McpServerStatus> {
    const config = configOf(id)
    if (!config.enabled) throw new Error('E_MCP_DISABLED: 服务器已停用')
    let stage = 'initialize'
    try {
      let client = clients.get(id)
      if (!client) {
        client = config.transport === 'stdio' ? new StdioClient(config) : new HttpClient(config, fetchImpl)
        clients.set(id, client)
        await client.initialize()
        protocols.set(id, PROTOCOL)
      }
      stage = 'tools/list'
      const tools = await client.listTools()
      cache.set(id, tools.map(tool => {
        const name = typeof tool.name === 'string' ? tool.name : ''
        if (!name) throw new Error('E_MCP_TOOL: 工具缺少名称')
        const annotations = typeof tool.annotations === 'object' && tool.annotations !== null ? tool.annotations as Record<string, unknown> : {}
        return {
          name, qualifiedName: `mcp.${id}.${name}`,
          description: typeof tool.description === 'string' ? tool.description : name,
          inputSchema: typeof tool.inputSchema === 'object' && tool.inputSchema !== null ? tool.inputSchema as Record<string, unknown> : { type: 'object' },
          readOnly: annotations.readOnlyHint === true,
        }
      }))
      errors.delete(id)
    } catch (error) {
      const message = `${stage}: ${error instanceof Error ? error.message : String(error)}`
      errors.set(id, message)
      clients.get(id)?.close(); clients.delete(id); cache.delete(id)
      throw new Error(message)
    }
    const status = (await list()).find(item => item.config.id === id)
    if (!status) throw new Error('E_MCP_NOT_FOUND')
    return status
  }
  async function list(): Promise<McpServerStatus[]> {
    return configs.map(config => ({ config, connected: clients.has(config.id), protocolVersion: protocols.get(config.id) ?? null, tools: cache.get(config.id)?.length ?? 0, error: errors.get(config.id) ?? null }))
  }
  return {
    list,
    async add(input) {
      const config = normalizeConfig(input)
      if (configs.some(item => item.id === config.id)) throw new Error('E_MCP_EXISTS: 服务器 id 已存在')
      configs.push(config); await persist(); return list()
    },
    async remove(id) {
      clients.get(id)?.close(); clients.delete(id); cache.delete(id); errors.delete(id); protocols.delete(id)
      configs = configs.filter(item => item.id !== id); await persist(); return list()
    },
    async setEnabled(id, enabled) {
      const config = configOf(id); config.enabled = enabled
      if (!enabled) { clients.get(id)?.close(); clients.delete(id); cache.delete(id) }
      await persist(); return list()
    },
    connect,
    tools: () => [...cache.values()].flat(),
    async call(qualifiedName, args, signal) {
      const item = [...cache.values()].flat().find(tool => tool.qualifiedName === qualifiedName)
      if (!item) throw new Error('E_MCP_TOOL_NOT_FOUND: 工具尚未发现或服务器未连接')
      const config = configOf(item.qualifiedName.split('.')[1] ?? '')
      if (!clients.has(config.id)) await connect(config.id)
      const result = await clients.get(config.id)!.callTool(item.name, args, signal)
      const text = JSON.stringify(result)
      if (text.length > 200_000) return { content: [{ type: 'text', text: `${text.slice(0, 200_000)}\n[已截断]` }] }
      return result
    },
    dispose() { for (const client of clients.values()) client.close(); clients.clear() },
  }
}

function normalizeConfig(value: unknown): McpServerConfig {
  const input = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'MCP Server'
  const id = safeId(typeof input.id === 'string' && input.id.trim() ? input.id : name)
  const transport = input.transport === 'http' ? 'http' : 'stdio'
  if (transport === 'stdio' && (typeof input.command !== 'string' || !input.command.trim())) throw new Error('E_MCP_CONFIG: stdio 需要 command')
  if (transport === 'http' && (typeof input.url !== 'string' || !/^https?:\/\//.test(input.url))) throw new Error('E_MCP_CONFIG: HTTP 需要 http(s) URL')
  return {
    id, name, transport, enabled: input.enabled !== false,
    ...(typeof input.command === 'string' ? { command: input.command.trim() } : {}),
    ...(Array.isArray(input.args) ? { args: input.args.filter((arg): arg is string => typeof arg === 'string').slice(0, 32) } : {}),
    ...(typeof input.url === 'string' ? { url: input.url.trim() } : {}),
  }
}
