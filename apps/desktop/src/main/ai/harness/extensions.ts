/** 本地技能与声明式插件仓库。只处理数据与文件，不知晓 React 或 Electron。 */

import { cp, lstat, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { isAbsolute } from 'node:path'
import type { ToolPermission } from '@fastlda/ai'

export interface SkillDescriptor {
  id: string
  name: string
  description: string
  enabled: boolean
  scope: 'user' | 'workspace'
  path: string
  error?: string
}

export interface PluginToolManifest {
  name: string
  description: string
  kind: 'http' | 'command'
  permission: ToolPermission
  parameters: Record<string, unknown>
  method?: 'GET' | 'POST'
  url?: string
  command?: string
  args?: string[]
  timeoutMs?: number
}

export interface PluginManifest {
  schema: 'fastlda.copilot-plugin/v1'
  id: string
  name: string
  version: string
  description?: string
  tools: PluginToolManifest[]
}

export interface PluginDescriptor {
  id: string
  name: string
  version: string
  description: string
  enabled: boolean
  path: string
  tools: string[]
  error?: string
}

interface ExtensionSettings {
  schema: 'fastlda.copilot.extensions/v1'
  workspaceRoot: string
  disabledSkills: string[]
  disabledPlugins: string[]
  disabledTools: string[]
}

export interface ExtensionSnapshot {
  workspaceRoot: string
  skills: SkillDescriptor[]
  plugins: PluginDescriptor[]
  disabledTools: string[]
}

const MAX_SKILL_BYTES = 512 * 1024
const MAX_SKILL_TREE_BYTES = 16 * 1024 * 1024
const MAX_PLUGIN_BYTES = 256 * 1024
const SAFE_ID = /^[a-z][a-z0-9-]{0,63}$/

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function safeId(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!SAFE_ID.test(normalized)) throw new Error(`标识 ${value || '(空)'} 不合法；请使用小写字母、数字和连字符`)
  return normalized
}

async function readLimited(path: string, maxBytes: number): Promise<string> {
  const info = await stat(path)
  if (!info.isFile() || info.size > maxBytes) throw new Error(`${basename(path)} 超过大小上限或不是普通文件`)
  return readFile(path, 'utf8')
}

async function treeSize(root: string): Promise<number> {
  const info = await lstat(root)
  if (info.isSymbolicLink()) throw new Error('技能目录不能包含符号链接')
  if (info.isFile()) return info.size
  if (!info.isDirectory()) return 0
  let total = 0
  for (const entry of await readdir(root, { withFileTypes: true })) {
    total += await treeSize(join(root, entry.name))
    if (total > MAX_SKILL_TREE_BYTES) throw new Error('技能目录超过 16 MB 上限')
  }
  return total
}

function parseSkill(textContent: string, fallbackName: string): { name: string; description: string } {
  const source = textContent.replace(/^\uFEFF/, '')
  if (!source.startsWith('---')) return { name: fallbackName, description: '本地技能（未提供描述）' }
  const end = source.indexOf('\n---', 3)
  if (end < 0) throw new Error('SKILL.md frontmatter 缺少结束分隔线 ---')
  const frontmatter = source.slice(3, end)
  let name = ''
  let description = ''
  for (const line of frontmatter.split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line.trim())
    if (!match) continue
    const value = (match[2] ?? '').trim().replace(/^['"]|['"]$/g, '')
    if (match[1] === 'name') name = value
    if (match[1] === 'description') description = value
  }
  return {
    name: safeId(name || fallbackName),
    description: description.slice(0, 500) || '本地技能（未提供描述）',
  }
}

export function validatePluginManifest(value: unknown): PluginManifest {
  const input = record(value)
  if (!input || input.schema !== 'fastlda.copilot-plugin/v1') throw new Error('插件 schema 必须是 fastlda.copilot-plugin/v1')
  const id = safeId(text(input.id))
  const name = text(input.name)
  const version = text(input.version)
  if (!name || !version) throw new Error('插件必须包含 name 和 version')
  if (!Array.isArray(input.tools) || input.tools.length === 0 || input.tools.length > 32) throw new Error('插件必须声明 1–32 个工具')
  const names = new Set<string>()
  const tools = input.tools.map((raw): PluginToolManifest => {
    const item = record(raw)
    if (!item) throw new Error('插件工具必须是对象')
    const toolName = safeId(text(item.name))
    if (names.has(toolName)) throw new Error(`插件工具重名：${toolName}`)
    names.add(toolName)
    const kind = item.kind === 'http' || item.kind === 'command' ? item.kind : null
    if (!kind) throw new Error(`工具 ${toolName} 的 kind 只支持 http/command`)
    const permission: ToolPermission = item.permission === 'W3' || item.permission === 'W4' ? 'W3' : 'R0'
    const parameters = record(item.parameters) ?? { type: 'object', properties: {} }
    const description = text(item.description, `${name}.${toolName}`).slice(0, 500)
    if (kind === 'http') {
      const url = text(item.url)
      if (!/^https?:\/\//i.test(url)) throw new Error(`HTTP 工具 ${toolName} 需要 http(s) URL`)
      return {
        name: toolName, description, kind, permission, parameters, url,
        method: item.method === 'POST' ? 'POST' : 'GET',
        timeoutMs: typeof item.timeoutMs === 'number' ? item.timeoutMs : 20_000,
      }
    }
    const command = text(item.command)
    if (!command) throw new Error(`命令工具 ${toolName} 缺少 command`)
    return {
      name: toolName, description, kind, permission, parameters, command,
      args: Array.isArray(item.args) ? item.args.filter((arg): arg is string => typeof arg === 'string') : [],
      timeoutMs: typeof item.timeoutMs === 'number' ? item.timeoutMs : 30_000,
    }
  })
  return {
    schema: 'fastlda.copilot-plugin/v1', id, name, version,
    ...(text(input.description) ? { description: text(input.description).slice(0, 500) } : {}),
    tools,
  }
}

export interface ExtensionStore {
  snapshot(): Promise<ExtensionSnapshot>
  workspaceRoot(): string
  setWorkspace(root: string): Promise<void>
  setEnabled(kind: 'skill' | 'plugin' | 'tool', id: string, enabled: boolean): Promise<void>
  installSkill(sourceDirectory: string): Promise<SkillDescriptor>
  installPlugin(sourceFile: string): Promise<PluginDescriptor>
  loadSkill(nameOrId: string): Promise<{ descriptor: SkillDescriptor; content: string }>
  pluginTools(): Promise<{ plugin: PluginManifest; tool: PluginToolManifest; qualifiedName: string }[]>
  promptSection(): Promise<string>
}

export async function createExtensionStore(appDataDir: string, preferredWorkspace?: string): Promise<ExtensionStore> {
  const root = join(appDataDir, 'copilot')
  const skillsRoot = join(root, 'skills')
  const pluginsRoot = join(root, 'plugins')
  const settingsFile = join(root, 'extensions.json')
  await Promise.all([mkdir(skillsRoot, { recursive: true }), mkdir(pluginsRoot, { recursive: true })])
  const directoryExists = async (path: string): Promise<boolean> => stat(path).then(info => info.isDirectory()).catch(() => false)
  const defaultWorkspace = join(root, 'workspace')
  const preferred = preferredWorkspace && isAbsolute(preferredWorkspace) ? resolve(preferredWorkspace) : undefined
  const fallbackWorkspace = preferred ?? defaultWorkspace
  let settings: ExtensionSettings = {
    schema: 'fastlda.copilot.extensions/v1', workspaceRoot: fallbackWorkspace,
    disabledSkills: [], disabledPlugins: [], disabledTools: [],
  }
  let recoveredWorkspace = false
  try {
    const saved = record(JSON.parse(await readFile(settingsFile, 'utf8')))
    if (saved) {
      const savedRoot = typeof saved.workspaceRoot === 'string' && isAbsolute(saved.workspaceRoot) ? resolve(saved.workspaceRoot) : ''
      if (savedRoot && !await directoryExists(savedRoot)) recoveredWorkspace = true
      settings = {
        schema: 'fastlda.copilot.extensions/v1',
        workspaceRoot: savedRoot && await directoryExists(savedRoot) ? savedRoot : fallbackWorkspace,
        disabledSkills: Array.isArray(saved.disabledSkills) ? saved.disabledSkills.filter((x): x is string => typeof x === 'string') : [],
        disabledPlugins: Array.isArray(saved.disabledPlugins) ? saved.disabledPlugins.filter((x): x is string => typeof x === 'string') : [],
        disabledTools: Array.isArray(saved.disabledTools) ? saved.disabledTools.filter((x): x is string => typeof x === 'string') : [],
      }
    }
  } catch {
    // 损坏配置不阻塞应用；下一次显式修改会重建。
  }
  // 失效的历史目录不自动重建；只创建可信的默认目录或用户明确选择的新目录。
  await mkdir(settings.workspaceRoot, { recursive: true })
  if (recoveredWorkspace) await persist()

  async function persist(): Promise<void> {
    const temp = `${settingsFile}.${Date.now()}.tmp`
    await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, settingsFile)
  }

  async function scanSkills(): Promise<SkillDescriptor[]> {
    const roots: { scope: 'user' | 'workspace'; path: string }[] = [
      { scope: 'user', path: skillsRoot },
      { scope: 'workspace', path: join(settings.workspaceRoot, '.agents', 'skills') },
      { scope: 'workspace', path: join(settings.workspaceRoot, '.fastlda', 'skills') },
    ]
    const output: SkillDescriptor[] = []
    for (const source of roots) {
      let entries
      try { entries = await readdir(source.path, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const path = join(source.path, entry.name, 'SKILL.md')
        const id = `${source.scope}:${entry.name}`
        try {
          const content = await readLimited(path, MAX_SKILL_BYTES)
          const parsed = parseSkill(content, entry.name)
          output.push({ id, name: parsed.name, description: parsed.description, enabled: !settings.disabledSkills.includes(id), scope: source.scope, path })
        } catch (error) {
          output.push({ id, name: entry.name, description: '技能读取失败', enabled: false, scope: source.scope, path, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    return output.sort((a, b) => a.id.localeCompare(b.id))
  }

  async function readPlugin(path: string): Promise<{ descriptor: PluginDescriptor; manifest?: PluginManifest }> {
    const fallback = basename(path, '.json')
    try {
      const manifest = validatePluginManifest(JSON.parse(await readLimited(path, MAX_PLUGIN_BYTES)))
      return {
        manifest,
        descriptor: {
          id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description ?? '',
          enabled: !settings.disabledPlugins.includes(manifest.id), path,
          tools: manifest.tools.map(tool => `plugin.${manifest.id}.${tool.name}`),
        },
      }
    } catch (error) {
      return { descriptor: { id: fallback, name: fallback, version: '?', description: '插件读取失败', enabled: false, path, tools: [], error: error instanceof Error ? error.message : String(error) } }
    }
  }

  async function scanPlugins(): Promise<{ descriptor: PluginDescriptor; manifest?: PluginManifest }[]> {
    let entries
    try { entries = await readdir(pluginsRoot, { withFileTypes: true }) } catch { return [] }
    const output = await Promise.all(entries.filter(entry => entry.isFile() && entry.name.endsWith('.json')).map(entry => readPlugin(join(pluginsRoot, entry.name))))
    return output.sort((a, b) => a.descriptor.id.localeCompare(b.descriptor.id))
  }

  return {
    workspaceRoot: () => settings.workspaceRoot,
    async snapshot() {
      const [skills, plugins] = await Promise.all([scanSkills(), scanPlugins()])
      return { workspaceRoot: settings.workspaceRoot, skills, plugins: plugins.map(item => item.descriptor), disabledTools: [...settings.disabledTools] }
    },
    async setWorkspace(root) {
      const target = resolve(root)
      const info = await stat(target)
      if (!info.isDirectory()) throw new Error('工作区必须是已存在的目录')
      settings.workspaceRoot = target
      await persist()
    },
    async setEnabled(kind, id, enabled) {
      const key = kind === 'skill' ? 'disabledSkills' : kind === 'plugin' ? 'disabledPlugins' : 'disabledTools'
      const values = new Set(settings[key])
      if (enabled) values.delete(id)
      else values.add(id)
      settings[key] = [...values]
      await persist()
    },
    async installSkill(sourceDirectory) {
      const source = resolve(sourceDirectory)
      const sourceInfo = await stat(source)
      if (!sourceInfo.isDirectory()) throw new Error('请选择包含 SKILL.md 的技能目录')
      const content = await readLimited(join(source, 'SKILL.md'), MAX_SKILL_BYTES)
      await treeSize(source)
      const parsed = parseSkill(content, basename(source))
      const destination = join(skillsRoot, parsed.name)
      try { await lstat(destination); throw new Error(`技能 ${parsed.name} 已存在，请先移除旧版本`) } catch (error) {
        if (error instanceof Error && error.message.includes('已存在')) throw error
      }
      await cp(source, destination, { recursive: true, force: false, errorOnExist: true, dereference: false })
      const found = (await scanSkills()).find(skill => skill.id === `user:${parsed.name}`)
      if (!found) throw new Error('技能复制后未能通过扫描校验')
      return found
    },
    async installPlugin(sourceFile) {
      const manifest = validatePluginManifest(JSON.parse(await readLimited(resolve(sourceFile), MAX_PLUGIN_BYTES)))
      const target = join(pluginsRoot, `${manifest.id}.json`)
        try { await lstat(target); throw new Error(`插件 ${manifest.id} 已存在，请先移除旧版本`) } catch (error) {
          if (error instanceof Error && error.message.includes('已存在')) throw error
        }
      await writeFile(target, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      const found = (await scanPlugins()).find(item => item.descriptor.id === manifest.id)
      if (!found?.manifest) throw new Error('插件写入后未能通过校验')
      return found.descriptor
    },
    async loadSkill(nameOrId) {
      const matches = (await scanSkills()).filter(skill => skill.enabled && (skill.id === nameOrId || skill.name === nameOrId))
      if (matches.length === 0) throw new Error(`未找到已启用技能：${nameOrId}`)
      if (matches.length > 1) throw new Error(`技能名 ${nameOrId} 有多个来源，请使用完整 id`)
      const descriptor = matches[0]!
      return { descriptor, content: await readLimited(descriptor.path, MAX_SKILL_BYTES) }
    },
    async pluginTools() {
      const plugins = await scanPlugins()
      return plugins.flatMap(item => item.manifest && item.descriptor.enabled
        ? item.manifest.tools.map(tool => ({ plugin: item.manifest!, tool, qualifiedName: `plugin.${item.manifest!.id}.${tool.name}` }))
        : [])
    },
    async promptSection() {
      const [skills, plugins] = await Promise.all([scanSkills(), scanPlugins()])
      const lines = ['## Harness 扩展', `工作区：${settings.workspaceRoot}`, '文件工具默认只允许工作区内路径；不要尝试用 .. 或绝对路径绕过。']
      const enabledSkills = skills.filter(skill => skill.enabled)
      if (enabledSkills.length) {
        lines.push('可用技能（先用 skills.load 按需加载正文，不要假设已读）：')
        lines.push(...enabledSkills.slice(0, 16).map(skill => `- ${skill.name}: ${skill.description}`))
      }
      const enabledPlugins = plugins.filter(plugin => plugin.descriptor.enabled && plugin.manifest)
      if (enabledPlugins.length) lines.push(`可用插件工具：${enabledPlugins.flatMap(plugin => plugin.manifest?.tools.map(tool => `plugin.${plugin.manifest!.id}.${tool.name}`) ?? []).join(', ')}`)
      if (!enabledSkills.length && !enabledPlugins.length) lines.push('当前没有已启用的技能或插件。')
      return lines.join('\n')
    },
  }
}
