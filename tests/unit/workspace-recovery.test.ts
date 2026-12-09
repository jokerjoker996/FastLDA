import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createExtensionStore } from '../../apps/desktop/src/main/ai/harness/extensions'
import { workspaceDialogDefaultPath } from '../../apps/desktop/src/main/ai/workspace-dialog'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })

async function root(): Promise<string> {
  const dir = await mkdtemp(join(process.cwd(), 'tmp', 'workspace-recovery-'))
  roots.push(dir)
  return dir
}

describe('失效工作区恢复 · AAA', () => {
  it('AAA: 已删除的历史工作区回退到默认目录，不重新创建测试路径', async () => {
    // Arrange
    const appDataDir = await root()
    const stale = join(appDataDir, 'tmp', 'copilot-harness-FcvAuE', 'workspace')
    await mkdir(join(appDataDir, 'copilot'), { recursive: true })
    const settingsFile = join(appDataDir, 'copilot', 'extensions.json')
    await writeFile(settingsFile, JSON.stringify({ schema: 'fastlda.copilot.extensions/v1', workspaceRoot: stale, disabledSkills: [], disabledPlugins: [], disabledTools: [] }), 'utf8')
    // Act
    const store = await createExtensionStore(appDataDir)
    // Assert
    expect(store.workspaceRoot()).toBe(join(appDataDir, 'copilot', 'workspace'))
    expect((await stat(store.workspaceRoot())).isDirectory()).toBe(true)
    await expect(stat(stale)).rejects.toThrow()
    expect(JSON.parse(await readFile(settingsFile, 'utf8')).workspaceRoot).toBe(store.workspaceRoot())
  })

  it('AAA: 首次显式指定的新工作区可以创建，不误判为历史失效目录', async () => {
    // Arrange
    const appDataDir = await root()
    const preferred = join(appDataDir, 'new-workspace')
    // Act
    const store = await createExtensionStore(appDataDir, preferred)
    // Assert
    expect(store.workspaceRoot()).toBe(preferred)
    expect((await stat(preferred)).isDirectory()).toBe(true)
  })

  it('AAA: 目录对话框使用有效工作区，失效时回退文档目录', async () => {
    // Arrange
    const appDataDir = await root()
    const workspace = join(appDataDir, 'workspace')
    const documents = join(appDataDir, 'documents')
    await mkdir(workspace, { recursive: true })
    await mkdir(documents, { recursive: true })
    const stale = join(appDataDir, 'copilot-harness-FcvAuE', 'workspace')
    // Act / Assert
    await expect(workspaceDialogDefaultPath(workspace, documents, appDataDir)).resolves.toBe(workspace)
    await expect(workspaceDialogDefaultPath(stale, documents, appDataDir)).resolves.toBe(documents)
    await expect(stat(stale)).rejects.toThrow()
  })
})
