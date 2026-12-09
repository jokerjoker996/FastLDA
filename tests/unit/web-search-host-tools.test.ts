import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createExtensionStore } from '../../apps/desktop/src/main/ai/harness/extensions'
import { createHostTools } from '../../apps/desktop/src/main/ai/harness/host-tools'
import type { WebSearchPort } from '@fastlda/ai'

const roots: string[] = []
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })

async function fixture(webSearch: WebSearchPort) {
  const root = await mkdtemp(join(process.cwd(), 'tmp', 'web-search-host-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  const extensions = await createExtensionStore(root, workspace)
  return createHostTools({ extensions, approvals: { request: async () => true }, webSearch })
}

const context = { aiRunId: 'run_web', sessionId: 'session_web', mode: 'approval' as const }

describe('web.search 宿主工具', () => {
  it('转发 kind/limit/includeContent/attachImages，并把附件与文本元数据分开', async () => {
    let received: unknown
    const tools = await fixture({
      search: async () => [],
      research: async request => {
        received = request
        return {
          results: [], notices: ['actual attachment'],
          images: [{
            title: 'Joby S4', imageUrl: 'https://images.example.com/s4.png', sourcePage: 'https://example.com/s4',
            attachment: { title: 'Joby S4', imageUrl: 'https://images.example.com/s4.png', sourcePage: 'https://example.com/s4', mime: 'image/png', width: 1, height: 1, bytes: 3, dataBase64: 'AAAA' },
          }],
        }
      },
    })
    const outcome = await tools.execute('model', 'web.search', { query: 'Joby S4 图片', kind: 'image', limit: 3, attachImages: true }, context)
    expect(received).toMatchObject({ query: 'Joby S4 图片', kind: 'image', limit: 3, includeContent: false, attachImages: true })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.result.images).toEqual([{ title: 'Joby S4', imageUrl: 'https://images.example.com/s4.png', sourcePage: 'https://example.com/s4' }])
      expect(outcome.result.imageAttachments).toHaveLength(1)
      expect(JSON.stringify(outcome.result.images)).not.toContain('AAAA')
    }
  })

  it('拒绝当前设计、部件 ID、路径和密钥查询，且不调用检索端口', async () => {
    let calls = 0
    const tools = await fixture({ search: async () => { calls += 1; return [] } })
    for (const query of ['当前设计直径多少', '检索 rot_000001', '搜索 api_key=secret-value', '搜索 C:\\private\\design.fastlda']) {
      const outcome = await tools.execute('model', 'web.search', { query }, context)
      expect(outcome).toMatchObject({ ok: false, code: 'E_WEB_PRIVACY' })
    }
    expect(calls).toBe(0)
  })

  it('旧端口只返回摘要，图片请求明确报告不支持而不伪造', async () => {
    const tools = await fixture({ search: async () => [{ title: 'Real', url: 'https://example.com', snippet: 'summary' }] })
    const images = await tools.execute('model', 'web.search', { query: 'Joby 图片', kind: 'image' }, context)
    expect(images.ok).toBe(true)
    if (images.ok) expect(images.result.notices?.toString()).toContain('未伪造图片结果')
  })
})
