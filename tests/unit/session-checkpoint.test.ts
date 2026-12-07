import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createSessionStore } from '../../apps/desktop/src/main/ai/harness/sessions'
import { createCheckpointStore } from '../../apps/desktop/src/main/ai/harness/checkpoints'
import { createExtensionStore } from '../../apps/desktop/src/main/ai/harness/extensions'
import { createHostTools } from '../../apps/desktop/src/main/ai/harness/host-tools'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> {
  const value = await mkdtemp(join(process.cwd(), 'tmp', 'session-checkpoint-'))
  roots.push(value)
  return value
}

describe('会话恢复 · AAA', () => {
  it('AAA: 保存、列表、最新恢复保持消息，运行中状态不进入恢复记录', async () => {
    // Arrange
    const store = await createSessionStore(await root())
    // Act
    await store.save({ id: 'session_test', title: '求解器升级', mode: 'develop', reasoningEffort: 'high', messages: [{ id: 'm1', role: 'user', text: '测试' }], activities: [], attachments: [], busy: true, pendingApproval: { id: 'not-restored' } })
    const list = await store.list()
    const latest = await store.latest()
    // Assert
    expect(list[0]).toMatchObject({ id: 'session_test', title: '求解器升级', messageCount: 1 })
    expect(latest?.messages[0]).toEqual({ id: 'm1', role: 'user', text: '测试' })
    expect(latest).not.toHaveProperty('busy')
    expect(latest).not.toHaveProperty('pendingApproval')
  })

  it('AAA: 会话 id 路径穿越被拒绝', async () => {
    // Arrange
    const store = await createSessionStore(await root())
    // Act / Assert
    await expect(store.load('../outside')).rejects.toThrow('E_SESSION_ID')
  })
})

describe('检查点与统一差异 · AAA', () => {
  it('AAA: 文件写入和编辑按 run 记录，整组恢复回到原始内容', async () => {
    // Arrange
    const base = await root()
    const workspace = join(base, 'workspace')
    const extensions = await createExtensionStore(base, workspace)
    const checkpoints = await createCheckpointStore(base)
    const tools = createHostTools({ extensions, checkpoints, approvals: { request: async () => true } })
    await writeFile(join(workspace, 'a.txt'), 'alpha\nbeta\n')
    // Act: 同一 run 连续两次修改
    await tools.execute('model', 'files.edit', { path: 'a.txt', oldText: 'alpha', newText: 'one' }, { aiRunId: 'run_1', sessionId: 's', mode: 'auto' })
    await tools.execute('model', 'files.edit', { path: 'a.txt', oldText: 'beta', newText: 'two' }, { aiRunId: 'run_1', sessionId: 's', mode: 'auto' })
    expect(await readFile(join(workspace, 'a.txt'), 'utf8')).toBe('one\ntwo\n')
    const listed = await checkpoints.list('run_1')
    const detail = await checkpoints.get(listed[0]!.id)
    await tools.execute('model', 'checkpoints.restore', { runId: 'run_1' }, { aiRunId: 'run_restore', sessionId: 's', mode: 'approval' })
    // Assert
    expect(listed).toHaveLength(2)
    expect(detail?.diff).toContain('@@')
    expect(detail?.diff).toContain('+two')
    expect(await readFile(join(workspace, 'a.txt'), 'utf8')).toBe('alpha\nbeta\n')
  })

  it('AAA: 新建文件的 before=null 可在恢复时删除，反向检查点仍保留', async () => {
    // Arrange
    const base = await root()
    const workspace = join(base, 'workspace')
    const extensions = await createExtensionStore(base, workspace)
    const checkpoints = await createCheckpointStore(base)
    const tools = createHostTools({ extensions, checkpoints, approvals: { request: async () => true } })
    // Act
    await tools.execute('model', 'files.write', { path: 'new.txt', content: 'new' }, { aiRunId: 'run_new', sessionId: 's', mode: 'auto' })
    const created = (await checkpoints.list('run_new'))[0]!
    const detail = await checkpoints.get(created.id)
    await tools.execute('model', 'checkpoints.restore', { id: created.id }, { aiRunId: 'run_restore', sessionId: 's', mode: 'approval' })
    // Assert
    expect(detail?.before).toBeNull()
    await expect(readFile(join(workspace, 'new.txt'), 'utf8')).rejects.toThrow()
    expect((await checkpoints.list('run_restore')).length).toBe(1)
  })
})


describe('会话管理 · AAA', () => {
  it('AAA: 置顶排序、重命名、复制、删除和 Step 5 档位都能跨实例恢复', async () => {
    // Arrange
    const base = await root()
    const store = await createSessionStore(base)
    await store.save({ id: 'session_a', title: '普通任务', mode: 'approval', messages: [{ role: 'user', text: 'A' }], activities: [], attachments: [] })
    await store.save({ id: 'session_b', title: '复杂任务', mode: 'develop', reasoningEffort: 'xhigh', project: '低空研究', task: '构型评估', messages: [{ role: 'user', text: 'B' }], activities: [], attachments: [] })
    // Act
    await store.rename('session_a', '已命名任务')
    await store.setPinned('session_a', true)
    const duplicate = await store.duplicate('session_b', 'session_b_copy')
    const reopened = await createSessionStore(base)
    const list = await reopened.list()
    // Assert
    expect(list[0]).toMatchObject({ id: 'session_a', title: '已命名任务', pinned: true })
    expect(list.find(item => item.id === 'session_b')).toMatchObject({ project: '低空研究', task: '构型评估' })
    expect(duplicate.messages).toHaveLength(1)
    expect(duplicate.id).toBe('session_b_copy')
    expect(duplicate.reasoningEffort).toBe('xhigh')
    expect((await reopened.load('session_b'))?.title).toBe('复杂任务')
    expect(await reopened.remove('session_b_copy')).toBe(true)
    expect(await reopened.load('session_b_copy')).toBeNull()
    await expect(reopened.remove('session_b_copy')).resolves.toBe(false)
  })
})
