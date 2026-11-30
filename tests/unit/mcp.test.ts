import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMcpRegistry } from '../../apps/desktop/src/main/ai/harness/mcp'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> { const value = await mkdtemp(join(process.cwd(), 'tmp', 'mcp-')); roots.push(value); return value }

const serverSource = String.raw`
let buffer='';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  while (buffer.includes('\n')) {
    const index=buffer.indexOf('\n'); const line=buffer.slice(0,index); buffer=buffer.slice(index+1);
    if (!line.trim()) continue;
    const message=JSON.parse(line);
    if (message.method === 'notifications/initialized') continue;
    let result={};
    if (message.method === 'initialize') result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};
    else if (message.method === 'tools/list') result={tools:[{name:'echo',description:'Echo input',inputSchema:{type:'object',properties:{text:{type:'string'}}},annotations:{readOnlyHint:true}}]};
    else if (message.method === 'tools/call') result={content:[{type:'text',text:'echo:'+message.params.arguments.text}],isError:false};
    else if (message.method === 'ping') result={};
    if (message.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\n');
  }
});
`

describe('标准 MCP 客户端 · AAA', () => {
  it('AAA: 真实 stdio 子进程完成 initialize、tools/list 与 tools/call', { timeout: 30_000 }, async () => {
    // Arrange
    const base = await root()
    const script = join(base, 'server.js')
    await writeFile(script, serverSource)
    const registry = await createMcpRegistry(base)
    await registry.add({ id: 'fixture', name: 'Fixture', transport: 'stdio', command: process.execPath, args: [script], enabled: true })
    // Act
    const status = await registry.connect('fixture')
    const tools = registry.tools()
    const result = await registry.call('mcp.fixture.echo', { text: 'hello' })
    // Assert
    expect(status.connected).toBe(true)
    expect(status.protocolVersion).toBe('2025-06-18')
    expect(tools.map(tool => tool.qualifiedName)).toEqual(['mcp.fixture.echo'])
    expect(result).toMatchObject({ isError: false })
    registry.dispose()
  })

  it('AAA: Streamable HTTP 保留会话头并解析 JSON 响应', async () => {
    // Arrange
    const base = await root()
    const calls: { body: { method?: string; id?: number }; session: string | null }[] = []
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; id?: number }
      const session = new Headers(init?.headers).get('mcp-session-id')
      calls.push({ body, session })
      if (body.method === 'notifications/initialized') return new Response('', { status: 202 })
      const result = body.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
        : body.method === 'tools/list'
          ? { tools: [{ name: 'ping', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
          : { content: [{ type: 'text', text: 'pong' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { headers: { 'content-type': 'application/json', 'mcp-session-id': 'session_1' } })
    }
    const registry = await createMcpRegistry(base, fetchImpl)
    await registry.add({ id: 'http', name: 'HTTP', transport: 'http', url: 'http://localhost/mcp', enabled: true })
    // Act
    await registry.connect('http')
    const result = await registry.call('mcp.http.ping', {})
    // Assert
    expect(result).toMatchObject({ content: [{ text: 'pong' }] })
    expect(calls.some(call => call.body.method === 'tools/call' && call.session === 'session_1')).toBe(true)
    registry.dispose()
  })
})
