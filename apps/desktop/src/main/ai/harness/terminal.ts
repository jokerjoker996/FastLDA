/** 持久终端：会话跨 AI 回合存在，写入逐项审批，输出有界且增量读取。 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { HarnessToolContext, ToolDefinition, ToolRegistry } from '@fastlda/ai'
import type { ApprovalBroker } from './host-tools'

export interface TerminalStatus {
  id: string
  title: string
  cwd: string
  pid: number | null
  status: 'running' | 'closed' | 'error'
  createdAtMs: number
  droppedChars: number
}
interface Session {
  status: TerminalStatus
  child: ChildProcessWithoutNullStreams
  output: string
}
export interface TerminalManager {
  open(input: { title?: string; cwd: string; shell?: string }): Promise<TerminalStatus>
  write(id: string, data: string): void
  read(id: string, offset?: number): Promise<Record<string, unknown>>
  close(id: string): Promise<void>
  list(): TerminalStatus[]
  dispose(): void
}

function envForChild(): Record<string, string> {
  const output: Record<string, string> = {}
  for (const key of ['PATH', 'Path', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'HOME', 'USERPROFILE', 'ELECTRON_RUN_AS_NODE']) {
    const value = process.env[key]
    if (value) output[key] = value
  }
  return output
}

export function createTerminalManager(): TerminalManager {
  const sessions = new Map<string, Session>()
  function get(id: string): Session {
    const session = sessions.get(id)
    if (!session) throw new Error('E_TERMINAL_NOT_FOUND: 终端不存在或已关闭')
    return session
  }
  return {
    async open(input) {
      const id = `term_${randomUUID().replace(/-/g, '').slice(0, 20)}`
      const shell = input.shell?.trim() || (process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : process.env.SHELL || '/bin/sh')
      const child = spawn(shell, [], { cwd: input.cwd, shell: false, windowsHide: true, env: envForChild() })
      const status: TerminalStatus = { id, title: input.title?.trim() || shell, cwd: input.cwd, pid: child.pid ?? null, status: 'running', createdAtMs: Date.now(), droppedChars: 0 }
      const session: Session = { status, child, output: '' }
      sessions.set(id, session)
      const append = (chunk: unknown): void => {
        const text = String(chunk)
        session.output += text
        if (session.output.length > 200_000) {
          const remove = session.output.length - 200_000
          session.output = session.output.slice(remove)
          status.droppedChars += remove
        }
      }
      child.stdout.on('data', append)
      child.stderr.on('data', append)
      child.once('error', error => { status.status = 'error'; append(error.message) })
      child.once('close', () => { status.status = 'closed' })
      return status
    },
    write(id, data) {
      const session = get(id)
      if (session.status.status !== 'running') throw new Error('E_TERMINAL_CLOSED')
      if (!data || data.length > 16_000) throw new Error('E_TERMINAL_INPUT: 单次输入为空或超过 16000 字符')
      session.child.stdin.write(data)
    },
    async read(id, offset = 0) {
      const session = get(id)
      return {
        id, status: session.status.status, offset: Math.max(0, offset),
        output: session.output.slice(Math.max(0, offset)), nextOffset: session.output.length,
        droppedChars: session.status.droppedChars,
      }
    },
    async close(id) {
      const session = get(id)
      session.status.status = 'closed'
      if (session.child.exitCode !== null) return
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 2000)
        session.child.once('close', () => { clearTimeout(timer); resolve() })
        session.child.kill()
      })
    },
    list: () => [...sessions.values()].map(session => ({ ...session.status })),
    dispose() { for (const session of sessions.values()) session.child.kill(); sessions.clear() },
  }
}

const object = (properties: Record<string, unknown> = {}, required: string[] = []): Record<string, unknown> => ({ type: 'object', additionalProperties: false, properties, required })
const DEFINITIONS: (ToolDefinition & { parameters: Record<string, unknown> })[] = [
  { name: 'terminal.open', permission: 'W3', description: '打开持久终端会话', fields: [], parameters: object({ title: { type: 'string' }, cwd: { type: 'string' }, shell: { type: 'string' } }) },
  { name: 'terminal.write', permission: 'W3', description: '向持久终端写入命令或输入；自动模式直接执行，审批模式逐项审批', fields: [], parameters: object({ id: { type: 'string' }, data: { type: 'string' } }, ['id', 'data']) },
  { name: 'terminal.read', permission: 'R0', description: '读取终端增量输出', fields: [], parameters: object({ id: { type: 'string' }, offset: { type: 'number' } }, ['id']) },
  { name: 'terminal.list', permission: 'R0', description: '列出所有持久终端', fields: [], parameters: object() },
  { name: 'terminal.close', permission: 'W3', description: '关闭指定终端会话', fields: [], parameters: object({ id: { type: 'string' } }, ['id']) },
]

export function createTerminalTools(manager: TerminalManager, approvals: ApprovalBroker, resolveCwd: (cwd: string) => Promise<string>): ToolRegistry {
  return {
    definitions: () => DEFINITIONS.map(({ parameters: _parameters, ...definition }) => definition),
    schemas: context => DEFINITIONS.filter(definition => !(context?.mode === 'plan' && definition.permission !== 'R0') && (!context?.enabledTools || context.enabledTools.includes(definition.name))).map(definition => ({ type: 'function', function: { name: definition.name, description: definition.description, parameters: definition.parameters } })),
    permissionOf: name => DEFINITIONS.find(definition => definition.name === name)?.permission ?? null,
    async execute(caller, name, args, context: HarnessToolContext = { aiRunId: 'direct', sessionId: 'direct', mode: 'approval' }) {
      const definition = DEFINITIONS.find(item => item.name === name)
      if (!definition) return { ok: false, code: 'AI_E_PERMISSION_DENIED', message: `未知终端工具：${name}` }
      try {
        if (context.mode === 'plan' && definition.permission !== 'R0') throw new Error('AI_E_PERMISSION_DENIED: 计划模式不能改变终端状态')
        if (definition.permission !== 'R0' && context.mode !== 'auto' && context.mode !== 'develop') {
          const approved = await approvals.request({ toolName: name, summary: definition.description, args, context })
          if (!approved) throw new Error('AI_E_PERMISSION_DENIED: 用户拒绝了终端操作')
        }
        if (name === 'terminal.open') return { ok: true, result: { terminal: await manager.open({ title: typeof args.title === 'string' ? args.title : undefined, cwd: await resolveCwd(typeof args.cwd === 'string' ? args.cwd : '.'), ...(typeof args.shell === 'string' ? { shell: args.shell } : {}) }) } }
        if (name === 'terminal.write') { manager.write(String(args.id ?? ''), String(args.data ?? '')); return { ok: true, result: { written: true } } }
        if (name === 'terminal.read') return { ok: true, result: await manager.read(String(args.id ?? ''), typeof args.offset === 'number' ? args.offset : 0) }
        if (name === 'terminal.list') return { ok: true, result: { terminals: manager.list() } }
        await manager.close(String(args.id ?? '')); return { ok: true, result: { closed: true } }
      } catch (error) { return { ok: false, code: 'E_TERMINAL_FAILED', message: error instanceof Error ? error.message : String(error) } }
    },
  }
}
