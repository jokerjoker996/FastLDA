import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createPlanStore } from '../../apps/desktop/src/main/ai/harness/plans'
import { createTerminalManager } from '../../apps/desktop/src/main/ai/harness/terminal'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })
async function root(): Promise<string> { const value = await mkdtemp(join(process.cwd(), 'tmp', 'plan-terminal-')); roots.push(value); return value }

describe('计划交接 · AAA', () => {
  it('AAA: 创建 pending 计划，批准后可读回，拒绝计划不能重新批准', async () => {
    // Arrange
    const store = await createPlanStore(await root())
    const created = await store.create({ sessionId: 's', aiRunId: 'r', title: '测试计划', steps: ['读取', '修改', '验证'], assumptions: [], baseRevision: 3 })
    // Act
    const approved = await store.setStatus(created.id, 'approved')
    const loaded = await store.get(created.id)
    // Assert
    expect(created.status).toBe('pending')
    expect(approved.status).toBe('approved')
    expect(loaded?.steps).toEqual(['读取', '修改', '验证'])
  })

  it('AAA: 已拒绝计划不能直接转入执行', async () => {
    // Arrange
    const store = await createPlanStore(await root())
    const created = await store.create({ sessionId: 's', aiRunId: 'r', title: '拒绝', steps: [], assumptions: [], baseRevision: 0 })
    await store.setStatus(created.id, 'rejected')
    // Act / Assert
    await expect(store.setStatus(created.id, 'approved')).rejects.toThrow('E_PLAN_REJECTED')
  })
})

describe('持久终端 · AAA', () => {
  it('AAA: 同一会话写入命令、增量读取输出并关闭', { timeout: 15_000 }, async () => {
    // Arrange
    const manager = createTerminalManager()
    const terminal = await manager.open({ title: 'test', cwd: await root() })
    // Act
    manager.write(terminal.id, `echo FASTLDA_TERMINAL_${process.pid}\r\n`)
    await new Promise(resolve => setTimeout(resolve, 500))
    const read = await manager.read(terminal.id, 0)
    const list = manager.list()
    await manager.close(terminal.id)
    // Assert
    expect(String(read.output)).toContain(`FASTLDA_TERMINAL_${process.pid}`)
    expect(read.nextOffset).toBeGreaterThan(0)
    expect(list[0]?.status).toBe('running')
    manager.dispose()
  })

  it('AAA: 未知终端返回明确错误，不伪造输出', async () => {
    // Arrange
    const manager = createTerminalManager()
    // Act / Assert
    await expect(manager.read('term_missing', 0)).rejects.toThrow('E_TERMINAL_NOT_FOUND')
    manager.dispose()
  })
})
