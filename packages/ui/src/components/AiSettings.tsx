import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'
import { MemorySettings } from './MemorySettings'
import { UsageHistorySettings } from './UsageHistorySettings'
import type { AiCheckpointSummary, AiTerminalSession, McpServerState } from '../ports'

const inputStyle: CSSProperties = {
  width: '100%', boxSizing: 'border-box', background: COLORS.panel,
  border: `1px solid ${COLORS.border}`, borderRadius: 6, color: COLORS.text,
  font: FONT.body, padding: `${SPACE.md}px`, minHeight: 30,
}

export type AiSettingsTab = 'model' | 'memory' | 'sessions' | 'usage' | 'changes' | 'tools' | 'skills' | 'plugins' | 'mcp' | 'terminal' | 'workspace'
const tabs: { id: AiSettingsTab; label: string }[] = [
  { id: 'model', label: '模型' }, { id: 'memory', label: '记忆' }, { id: 'sessions', label: '会话' }, { id: 'usage', label: '历史用量' }, { id: 'changes', label: '变更' },
  { id: 'tools', label: '工具' }, { id: 'skills', label: '技能' }, { id: 'plugins', label: '插件' }, { id: 'mcp', label: 'MCP' }, { id: 'terminal', label: '终端' }, { id: 'workspace', label: '工作区' },
]

export function AiSettings({ onClose, initialTab = 'model' }: { onClose: () => void; initialTab?: AiSettingsTab }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [tab, setTab] = useState<AiSettingsTab>(initialTab)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const capabilities = snap.ai.capabilities

  useEffect(() => { void store.refreshAiCapabilities() }, [store])
  useEffect(() => {
    if (tab === 'sessions') void store.refreshAiSessions()
    if (tab === 'changes') void store.refreshAiCheckpoints()
    if (tab === 'mcp') void store.refreshMcpServers()
  }, [store, tab])

  const save = async (): Promise<void> => {
    const configure = store.ports.ai?.configure
    if (!configure || busy) return
    setBusy(true); setMessage('')
    try {
      const result = await configure({ baseUrl: baseUrl.trim(), model: model.trim(), secret })
      if (result.ok) { setSecret(''); setMessage('模型配置已保存。建议再运行一次连接测试。'); await store.refreshAiCapabilities() }
      else setMessage(result.message)
    } finally { setBusy(false) }
  }
  const test = async (): Promise<void> => {
    if (!store.ports.ai?.testConnection || busy) return
    setBusy(true); setMessage('正在用最小请求测试连接…')
    try {
      const result = await store.ports.ai.testConnection()
      setMessage(`${result.ok ? '连接正常' : '连接失败'}：${result.message}${result.code ? `（${result.code}）` : ''}`)
    } finally { setBusy(false) }
  }

  return (
    <section aria-label="Copilot 设置" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto', background: COLORS.panel }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `${SPACE.md}px ${SPACE.lg}px`, borderBottom: `1px solid ${COLORS.border}` }}>
        <strong style={{ font: FONT.panelTitle }}>能力中心</strong>
        <Btn label="完成" tone="accent" onClick={onClose} />
      </div>
      <div role="tablist" style={{ display: 'flex', gap: SPACE.xs, padding: SPACE.md, borderBottom: `1px solid ${COLORS.border}`, overflowX: 'auto' }}>
        {tabs.map(item => <Btn key={item.id} label={item.label} active={tab === item.id} onClick={() => setTab(item.id)} />)}
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: SPACE.lg }}>
        {tab === 'model' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md }}>
            <Field label="OpenAI 兼容 API 地址" hint="例如 https://host/v1；密钥只进入主进程加密存储。">
              <input aria-label="API 地址" placeholder="https://api.example.com/v1" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} style={inputStyle} />
            </Field>
            <Field label="模型名称"><input aria-label="模型名称" placeholder="模型 ID" value={model} onChange={event => setModel(event.target.value)} style={inputStyle} /></Field>
            <Field label="API 密钥"><input aria-label="API 密钥" placeholder="本地无密钥服务可留空" type="password" autoComplete="off" value={secret} onChange={event => setSecret(event.target.value)} style={inputStyle} /></Field>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: SPACE.xs }}>
              <Btn label={busy ? '处理中…' : '保存并使用'} tone="accent" disabled={busy || !baseUrl.trim() || !model.trim()} onClick={() => void save()} />
              <Btn label="测试连接" disabled={busy || !store.ports.ai?.testConnection} onClick={() => void test()} />
            </div>
            {message ? <div style={{ font: FONT.body, color: message.includes('失败') ? COLORS.error : COLORS.textDim, whiteSpace: 'pre-wrap' }}>{message}</div> : null}
            <Note text="思考档位在主面板按会话选择；服务不支持时会在活动轨迹中显示真实错误，不会静默改写结果。" />
          </div>
        ) : null}

        {tab === 'memory' ? <MemorySettings /> : null}

        {tab === 'sessions' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
            {snap.ai.sessions.map(session => <div key={session.id} style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 7 }}><div style={{ flex: 1, minWidth: 0 }}><div style={{ font: FONT.body, overflowWrap: 'anywhere' }}>{session.title}</div><div style={{ font: FONT.aux, color: COLORS.textFaint }}>{session.messageCount} 条消息 · {new Date(session.updatedAtMs).toLocaleString()}</div></div><Btn label="打开" onClick={() => { void store.loadAiSession(session.id); onClose() }} /></div>)}
            {snap.ai.sessions.length === 0 ? <Loading text="还没有可恢复的历史会话" /> : null}
          </div>
        ) : null}

        {tab === 'usage' ? <UsageHistorySettings /> : null}

        {tab === 'changes' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md }}>
            {[...new Set(snap.ai.checkpoints.map(item => item.runId))].map(runId => {
              const items = snap.ai.checkpoints.filter(item => item.runId === runId)
              return <section key={runId} style={{ border: `1px solid ${COLORS.border}`, borderRadius: 7, overflow: 'hidden' }}><div style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, padding: SPACE.md, background: COLORS.panelAlt }}><code style={{ flex: 1, overflowWrap: 'anywhere' }}>{runId}</code><Btn label="恢复整组" tone="danger" onClick={() => void store.restoreAiCheckpoint({ runId })} /></div>{items.map(item => <CheckpointRow key={item.id} item={item} onRestore={() => void store.restoreAiCheckpoint({ id: item.id })} />)}</section>
            })}
            {snap.ai.checkpoints.length === 0 ? <Loading text="还没有文件变更检查点" /> : null}
          </div>
        ) : null}

        {tab === 'tools' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
            <Note text="工具可用性与动作审批是两件事。关闭工具只让模型看不到它；批准一次操作不会自动永久放开。" />
            {capabilities?.tools.map(tool => <ToggleRow key={tool.name} title={tool.name} description={`${tool.permission} · ${tool.description}`} checked={tool.enabled} onChange={enabled => void store.setAiExtension('tool', tool.name, enabled)} />)}
            {!capabilities ? <Loading /> : capabilities.tools.length === 0 ? <Loading text="没有发现宿主工具" /> : null}
          </div>
        ) : null}

        {tab === 'skills' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
            <Btn label="从本地目录安装 SKILL.md" tone="accent" onClick={() => void store.installAiSkill()} />
            <Note text="支持通用 Agent Skills。只加载名称和描述，模型调用 skills.load 时才读取正文；导入不会执行脚本。" />
            {capabilities?.skills.map(skill => <ToggleRow key={skill.id} title={skill.name} description={`${skill.scope} · ${skill.error ?? skill.description}`} checked={skill.enabled} disabled={Boolean(skill.error)} onChange={enabled => void store.setAiExtension('skill', skill.id, enabled)} />)}
            {capabilities?.skills.length === 0 ? <Loading text="尚未安装技能。可安装包含 SKILL.md 的目录，或在工作区 .agents/skills 下创建。" /> : null}
          </div>
        ) : null}

        {tab === 'plugins' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
            <Btn label="安装声明式插件 JSON" tone="accent" onClick={() => void store.installAiPlugin()} />
            <Note text="插件可声明 HTTP 或命令工具，使用 plugin.<id>.<tool> 命名空间。实验版不直接加载未知 JavaScript。" />
            {capabilities?.plugins.map(plugin => <ToggleRow key={plugin.id} title={`${plugin.name} · ${plugin.version}`} description={plugin.error ?? `${plugin.tools.length} 个工具 · ${plugin.description || '本地插件'}`} checked={plugin.enabled} disabled={Boolean(plugin.error)} onChange={enabled => void store.setAiExtension('plugin', plugin.id, enabled)} />)}
            {capabilities?.plugins.length === 0 ? <Loading text="尚未安装插件。插件清单格式见 docs/COPILOT_HARNESS.md。" /> : null}
          </div>
        ) : null}

        {tab === 'mcp' ? <McpSettings /> : null}
        {tab === 'terminal' ? <TerminalSettings /> : null}

        {tab === 'workspace' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md }}>
            <Field label="当前工作区" hint="文件工具只允许此目录内路径；自开发模式会把这里作为代码项目根。">
              <div style={{ ...inputStyle, font: FONT.numeric, wordBreak: 'break-all' }}>{capabilities?.workspaceRoot ?? '正在读取…'}</div>
            </Field>
            <Btn label="选择工作区目录" tone="accent" onClick={() => void store.setAiWorkspace()} />
            <Note text="要升级 FastLDA 自身，请选择 FastLDA 仓库根目录。命令行的 cwd 会受限，但这不是 OS 级沙箱；shell、依赖安装和 Git 写操作仍需审批。" />
          </div>
        ) : null}
      </div>
    </section>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactNode {
  return <label style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm, font: FONT.body, color: COLORS.textDim }}>{label}{children}{hint ? <span style={{ font: FONT.aux, color: COLORS.textFaint, lineHeight: 1.5 }}>{hint}</span> : null}</label>
}

function Note({ text }: { text: string }): ReactNode {
  return <div style={{ padding: SPACE.md, borderRadius: 6, background: COLORS.panelAlt, color: COLORS.textDim, font: FONT.aux, lineHeight: 1.6 }}>{text}</div>
}

function Loading({ text = '正在读取能力清单…' }: { text?: string }): ReactNode {
  return <div style={{ padding: SPACE.lg, textAlign: 'center', color: COLORS.textFaint, font: FONT.body }}>{text}</div>
}

function ToggleRow({ title, description, checked, disabled, onChange }: { title: string; description: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }): ReactNode {
  return (
    <label style={{ display: 'flex', alignItems: 'flex-start', gap: SPACE.md, padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 7, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.65 : 1 }}>
      <input type="checkbox" aria-label={title} checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} style={{ accentColor: COLORS.accent, marginTop: 2 }} />
      <span style={{ minWidth: 0 }}><span style={{ display: 'block', color: COLORS.text, font: FONT.body, overflowWrap: 'anywhere' }}>{title}</span><span style={{ display: 'block', marginTop: 2, color: COLORS.textDim, font: FONT.aux, lineHeight: 1.45 }}>{description}</span></span>
    </label>
  )
}


function CheckpointRow({ item, onRestore }: { item: AiCheckpointSummary; onRestore: () => void }): ReactNode {
  const store = useEditorStore()
  const [diff, setDiff] = useState('')
  const [open, setOpen] = useState(false)
  const toggle = async (): Promise<void> => {
    const next = !open
    setOpen(next)
    if (next && !diff) setDiff((await store.ports.ai?.getCheckpoint?.(item.id))?.diff ?? '差异不可用')
  }
  return <div style={{ padding: SPACE.md, borderTop: `1px solid ${COLORS.border}` }}><div style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm }}><div style={{ flex: 1, minWidth: 0 }}><div style={{ font: FONT.body, overflowWrap: 'anywhere' }}>{item.path}</div><div style={{ font: FONT.aux, color: COLORS.textFaint }}>+{item.additions} / −{item.deletions} · {item.operation}</div></div><Btn label={open ? '收起' : 'Diff'} onClick={() => void toggle()} /><Btn label="恢复" tone="danger" onClick={onRestore} /></div>{open ? <pre style={{ maxHeight: 300, overflow: 'auto', padding: SPACE.md, background: COLORS.panelAlt, font: FONT.aux, whiteSpace: 'pre-wrap' }}>{diff || '正在读取…'}</pre> : null}</div>
}


function McpSettings(): ReactNode {
  const store = useEditorStore()
  const servers = useEditor().ai.mcpServers
  const [name, setName] = useState('本地工具')
  const [id, setId] = useState('local-tools')
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio')
  const [command, setCommand] = useState('node')
  const [args, setArgs] = useState('server.js')
  const [url, setUrl] = useState('http://127.0.0.1:3000/mcp')
  const [message, setMessage] = useState('')
  const add = async (): Promise<void> => {
    const config: McpServerState['config'] = {
      id: id.trim(), name: name.trim() || id.trim(), transport, enabled: true,
      ...(transport === 'stdio' ? { command: command.trim(), args: args.split(/\s+/).filter(Boolean) } : { url: url.trim() }),
    }
    await store.addMcpServer(config)
    setMessage('配置已保存。点击“连接”执行 initialize 和 tools/list。')
  }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: SPACE.sm }}>
      <input aria-label="MCP 名称" value={name} onChange={event => setName(event.target.value)} style={inputStyle} />
      <input aria-label="MCP ID" value={id} onChange={event => setId(event.target.value)} style={inputStyle} />
      <select aria-label="MCP 传输" value={transport} onChange={event => setTransport(event.target.value as 'stdio' | 'http')} style={inputStyle}><option value="stdio">stdio</option><option value="http">Streamable HTTP</option></select>
      {transport === 'stdio' ? <><input aria-label="MCP 命令" value={command} onChange={event => setCommand(event.target.value)} style={inputStyle} /><input aria-label="MCP 参数" value={args} onChange={event => setArgs(event.target.value)} style={inputStyle} /></> : <input aria-label="MCP URL" value={url} onChange={event => setUrl(event.target.value)} style={{ ...inputStyle, gridColumn: '1 / -1' }} />}
    </div>
    <Btn label="添加服务器" tone="accent" onClick={() => void add()} />
    {message ? <div style={{ font: FONT.aux, color: COLORS.textDim }}>{message}</div> : null}
    {servers.map(server => <div key={server.config.id} style={{ padding: SPACE.md, border: `1px solid ${COLORS.border}`, borderRadius: 7 }}><div style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm }}><strong style={{ flex: 1 }}>{server.config.name}</strong><Btn label={server.connected ? '重新发现' : '连接'} tone="accent" disabled={!server.config.enabled} onClick={() => void store.connectMcpServer(server.config.id)} /><Btn label="移除" tone="danger" onClick={() => void store.removeMcpServer(server.config.id)} /></div><div style={{ font: FONT.aux, color: server.error ? COLORS.error : COLORS.textDim, marginTop: SPACE.xs }}>{server.error ?? `${server.config.transport} · ${server.protocolVersion ?? '未连接'} · ${server.tools} 个工具`}</div><label style={{ display: 'flex', gap: SPACE.sm, marginTop: SPACE.sm, font: FONT.aux }}><input type="checkbox" aria-label={`启用 ${server.config.name}`} checked={server.config.enabled} onChange={event => void store.setMcpServerEnabled(server.config.id, event.target.checked)} />启用</label></div>)}
    {servers.length === 0 ? <Loading text="尚未配置 MCP 服务器" /> : null}
  </div>
}


function TerminalSettings(): ReactNode {
  const store = useEditorStore()
  const [terminals, setTerminals] = useState<AiTerminalSession[]>([])
  const [selected, setSelected] = useState('')
  const [output, setOutput] = useState('')
  const [offset, setOffset] = useState(0)
  const [input, setInput] = useState('')
  const refresh = async (): Promise<void> => {
    const list = await store.ports.ai?.listTerminals?.() ?? []
    setTerminals(list)
    if (!selected && list[0]) setSelected(list[0].id)
  }
  useEffect(() => { void refresh() }, [])
  const read = async (id = selected, from = offset): Promise<void> => {
    if (!id) return
    const result = await store.ports.ai?.readTerminal?.(id, from)
    if (result) { setOutput(previous => from === 0 ? result.output : `${previous}${result.output}`); setOffset(result.nextOffset) }
  }
  const open = async (): Promise<void> => {
    const terminal = await store.ports.ai?.openTerminal?.('Copilot Terminal')
    if (terminal) { setSelected(terminal.id); setOutput(''); setOffset(0); await refresh() }
  }
  const send = async (): Promise<void> => {
    if (!selected || !input) return
    const data = `${input}\r\n`
    setInput('')
    if (await store.ports.ai?.writeTerminal?.(selected, data)) {
      await new Promise(resolve => setTimeout(resolve, 250))
      await read()
    }
  }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
    <div style={{ display: 'flex', gap: SPACE.xs }}><Btn label="打开终端" tone="accent" onClick={() => void open()} /><Btn label="刷新" onClick={() => void read()} /><select aria-label="终端会话" value={selected} onChange={event => { setSelected(event.target.value); setOutput(''); setOffset(0); void read(event.target.value, 0) }} style={{ ...inputStyle, flex: 1 }}>{terminals.map(terminal => <option key={terminal.id} value={terminal.id}>{terminal.title} · {terminal.status}</option>)}</select></div>
    <pre aria-label="终端输出" style={{ minHeight: 220, maxHeight: 360, overflow: 'auto', margin: 0, padding: SPACE.md, background: '#111827', color: '#d1fae5', font: FONT.aux, whiteSpace: 'pre-wrap' }}>{output || '—'}</pre>
    <div style={{ display: 'flex', gap: SPACE.xs }}><input aria-label="终端输入" value={input} onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void send() } }} style={{ ...inputStyle, flex: 1 }} /><Btn label="发送" disabled={!selected || !input} onClick={() => void send()} /><Btn label="关闭" tone="danger" disabled={!selected} onClick={() => { if (selected) void store.ports.ai?.closeTerminal?.(selected).then(() => refresh()) }} /></div>
  </div>
}
