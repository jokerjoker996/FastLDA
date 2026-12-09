import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createApprovalBroker } from '../../apps/desktop/src/main/ai/harness/approvals'
import { createExtensionStore, validatePluginManifest } from '../../apps/desktop/src/main/ai/harness/extensions'
import { createHostTools } from '../../apps/desktop/src/main/ai/harness/host-tools'
import type { HarnessMode, HarnessRunEvent } from '@fastlda/ai'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })

async function fixture() {
  const root = await mkdtemp(join(process.cwd(), 'tmp', 'copilot-harness-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  const extensions = await createExtensionStore(root, workspace)
  return { root, workspace, extensions }
}
const context = (mode: HarnessMode, signal?: AbortSignal) => ({ aiRunId: 'run_test', sessionId: 'session_test', mode, ...(signal ? { signal } : {}) })

describe('Copilot harness · P0 权限与工作区', () => {
  it('AAA: 计划模式不暴露写工具，直接调用也被拒绝且零副作用', async () => {
    // Arrange
    const { workspace, extensions } = await fixture()
    const tools = createHostTools({ extensions, approvals: { request: async () => true } })
    // Act
    const names = tools.schemas(context('plan')).map(item => item.function.name)
    const result = await tools.execute('model', 'files.write', { path: 'forbidden.txt', content: 'x' }, context('plan'))
    // Assert
    expect(names).not.toContain('files.write')
    expect(names).not.toContain('shell.run')
    expect(result.ok).toBe(false)
    await expect(readFile(join(workspace, 'forbidden.txt'), 'utf8')).rejects.toThrow()
  })

  it('AAA: 审批 Promise 未批准前不写文件，批准一次后才执行', async () => {
    // Arrange
    const { workspace, extensions } = await fixture()
    const events: HarnessRunEvent[] = []
    const broker = createApprovalBroker(event => events.push(event))
    const tools = createHostTools({ extensions, approvals: broker })
    // Act
    const pending = tools.execute('model', 'files.write', { path: 'approved.txt', content: 'allowed' }, context('approval'))
    await new Promise(resolveImmediate => setImmediate(resolveImmediate))
    const request = events.find(event => event.type === 'approval.requested')
    expect(request).toBeDefined()
    await expect(readFile(join(workspace, 'approved.txt'), 'utf8')).rejects.toThrow()
    expect(broker.resolve(request!.approvalId!, true)).toBe(true)
    const result = await pending
    // Assert
    expect(result.ok).toBe(true)
    expect(await readFile(join(workspace, 'approved.txt'), 'utf8')).toBe('allowed')
    expect(broker.resolve(request!.approvalId!, true)).toBe(false)
    broker.dispose()
  })

  it('AAA: 自动模式可写工作区，但 ../ 穿越仍被硬性拒绝', async () => {
    // Arrange
    const { root, workspace, extensions } = await fixture()
    const tools = createHostTools({ extensions, approvals: { request: async () => { throw new Error('不应请求审批') } } })
    // Act
    const inside = await tools.execute('model', 'files.write', { path: 'note.md', content: 'inside' }, context('auto'))
    const outside = await tools.execute('model', 'files.write', { path: '../escape.md', content: 'outside' }, context('auto'))
    // Assert
    expect(inside.ok).toBe(true)
    expect(await readFile(join(workspace, 'note.md'), 'utf8')).toBe('inside')
    expect(outside.ok).toBe(false)
    await expect(readFile(join(root, 'escape.md'), 'utf8')).rejects.toThrow()
  })

  it('AAA: 精确编辑遇到多处匹配时拒绝，原文件保持不变', async () => {
    // Arrange
    const { workspace, extensions } = await fixture()
    const path = join(workspace, 'code.ts')
    await writeFile(path, 'const value = 1\n// value\n')
    const tools = createHostTools({ extensions, approvals: { request: async () => true } })
    // Act
    const result = await tools.execute('model', 'files.edit', { path: 'code.ts', oldText: 'value', newText: 'replacement' }, context('approval'))
    // Assert
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('E_EDIT_AMBIGUOUS')
    expect(await readFile(path, 'utf8')).toBe('const value = 1\n// value\n')
  })

  it('AAA: 取消等待中的审批会结束调用且不产生文件', async () => {
    // Arrange
    const { workspace, extensions } = await fixture()
    const broker = createApprovalBroker(() => undefined)
    const tools = createHostTools({ extensions, approvals: broker })
    const controller = new AbortController()
    // Act
    const pending = tools.execute('model', 'files.write', { path: 'cancelled.txt', content: 'x' }, context('approval', controller.signal))
    await new Promise(resolveImmediate => setImmediate(resolveImmediate))
    controller.abort()
    const result = await pending
    // Assert
    expect(result.ok).toBe(false)
    await expect(readFile(join(workspace, 'cancelled.txt'), 'utf8')).rejects.toThrow()
    broker.dispose()
  })
})

describe('Copilot harness · 通用扩展', () => {
  it('AAA: 安装标准 SKILL.md，按需加载，停用后不可再加载', async () => {
    // Arrange
    const { root, extensions } = await fixture()
    const source = join(root, 'source-skill')
    await mkdir(source)
    await writeFile(join(source, 'SKILL.md'), '---\nname: demo-skill\ndescription: 测试技能\n---\n\n必须读取项目说明。\n')
    // Act
    const installed = await extensions.installSkill(source)
    const loaded = await extensions.loadSkill('demo-skill')
    await extensions.setEnabled('skill', installed.id, false)
    // Assert
    expect(installed.enabled).toBe(true)
    expect(loaded.content).toContain('必须读取项目说明')
    await expect(extensions.loadSkill('demo-skill')).rejects.toThrow('未找到')
  })

  it('AAA: 非法插件类型被拒绝，合法 HTTP 工具进入独立命名空间', async () => {
    // Arrange
    const valid = { schema: 'fastlda.copilot-plugin/v1', id: 'demo', name: 'Demo', version: '1.0.0', tools: [{ name: 'lookup', kind: 'http', permission: 'R0', description: '查询', url: 'https://example.com?q={{query}}', parameters: { type: 'object' } }] }
    // Act
    const manifest = validatePluginManifest(valid)
    // Assert
    expect(manifest.tools[0]?.name).toBe('lookup')
    expect(() => validatePluginManifest({ ...valid, tools: [{ ...valid.tools[0], kind: 'javascript' }] })).toThrow('kind')
  })
})

describe('Copilot harness · P1 运行控制', () => {
  it('AAA: shell 自动模式不请求审批，审批模式仍逐项确认', async () => {
    // Arrange
    const { extensions } = await fixture()
    const automatic = createHostTools({ extensions, approvals: { request: async () => { throw new Error('自动模式不应请求审批') } } })
    let requests = 0
    const approval = createHostTools({ extensions, approvals: { request: async () => { requests += 1; return false } } })
    // Act
    const allowed = await automatic.execute('model', 'shell.run', { command: 'node -e "console.log(1)"', timeoutMs: 5000 }, context('auto'))
    const denied = await approval.execute('model', 'shell.run', { command: 'echo should-not-run' }, context('approval'))
    // Assert
    expect(allowed.ok).toBe(true)
    expect(requests).toBe(1)
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.code).toBe('AI_E_PERMISSION_DENIED')
  })

  it('AAA: 工作区绝对路径在边界内可用，边界外被拒绝', async () => {
    // Arrange
    const { workspace, extensions } = await fixture()
    const tools = createHostTools({ extensions, approvals: { request: async () => true } })
    await writeFile(join(workspace, 'inside.txt'), 'ok')
    // Act
    const inside = await tools.execute('model', 'files.read', { path: resolve(workspace, 'inside.txt') }, context('approval'))
    const outside = await tools.execute('model', 'files.read', { path: resolve(workspace, '..', 'outside.txt') }, context('approval'))
    // Assert
    expect(inside.ok).toBe(true)
    expect(outside.ok).toBe(false)
    if (outside.ok === false) expect(outside.code).toBe('E_WORKSPACE_BOUNDARY')
  })
})
