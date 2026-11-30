import { describe, expect, it } from 'vitest'
import { createWebSearch, parseBingRss, parseSoHtml } from '../../apps/desktop/src/main/ai/web-search'

const rss = `<?xml version="1.0"?><rss><channel>
<item><title>NACA &amp; wing</title><link>https://example.com/naca?a=1&amp;b=2</link><description><![CDATA[<b>Wing</b> geometry &amp; reference]]></description></item>
<item><title>Invalid</title><link>javascript:alert(1)</link><description>ignored</description></item>
</channel></rss>`

const soHtml = `<ul class="result"><li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=redirect" data-mdurl="https://example.com/naca-2412"><em>NACA 2412</em> 翼型</a></h3><p><span data-result-summary>末两位表示相对<em>厚度</em>。</span></p></li></ul>`

describe('Copilot 联网搜索', () => {
  it('只提取安全链接、标题和纯文本摘要', () => {
    expect(parseBingRss(rss)).toEqual([{
      title: 'NACA & wing',
      url: 'https://example.com/naca?a=1&b=2',
      snippet: 'Wing geometry & reference',
    }])
  })

  it('搜索页面优先使用原始链接并移除标记', () => {
    expect(parseSoHtml(soHtml)).toEqual([{
      title: 'NACA 2412 翼型',
      url: 'https://example.com/naca-2412',
      snippet: '末两位表示相对厚度。',
    }])
  })

  it('对查询编码并限制结果数量', async () => {
    let requested = ''
    const search = createWebSearch((async (url: string) => {
      requested = url
      return { ok: true, text: async () => rss } as Response
    }) as typeof fetch)
    await expect(search.search('NACA 2412 & 机翼', 1)).resolves.toHaveLength(1)
    expect(requested).toContain('format=rss')
    expect(requested).toContain(encodeURIComponent('NACA 2412 & 机翼'))
  })

  it('丢弃与查询无关的结果', async () => {
    const unrelated = rss.replace(/NACA &amp; wing/g, '视频网站').replace(/Wing/g, 'Video')
    const search = createWebSearch((async () => ({ ok: true, text: async () => unrelated }) as Response) as typeof fetch)
    await expect(search.search('NACA 2412')).rejects.toThrow('可靠')
  })

  it('失败时不返回伪造结果', async () => {
    const search = createWebSearch((async () => ({ ok: false, text: async () => '' }) as Response) as typeof fetch)
    await expect(search.search('test')).rejects.toThrow('联网搜索失败')
  })
})
