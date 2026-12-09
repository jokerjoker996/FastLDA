import { describe, expect, it } from 'vitest'
import {
  createWebSearch,
  parseBingHtml,
  parseBingImages,
  parseBingRss,
  parseCommonsImages,
  parseDuckDuckGoHtml,
  parseHackerNews,
  parseRedditPosts,
  parseSoHtml,
} from '../../apps/desktop/src/main/ai/web-search'

const rss = `<?xml version="1.0"?><rss><channel>
<item><title>NACA &amp; wing</title><link>https://example.com/naca?a=1&amp;b=2</link><description><![CDATA[<b>Wing</b> geometry &amp; reference]]></description></item>
<item><title>Invalid</title><link>javascript:alert(1)</link><description>ignored</description></item>
</channel></rss>`
const soHtml = `<ul class="result"><li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=redirect" data-mdurl="https://example.com/naca-2412"><em>NACA 2412</em> 翼型</a></h3><p><span data-result-summary>末两位表示相对<em>厚度</em>。</span></p></li></ul>`
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

function imageHtml(imageUrl = 'https://images.example.com/joby.png'): string {
  const metadata = JSON.stringify({ murl: imageUrl, purl: 'https://example.com/joby-s4', t: 'Joby S4 aircraft', desc: 'Public photo' }).replace(/"/g, '&quot;')
  return `<html><a class="iusc" m="${metadata}"><img></a></html>`
}

describe('Copilot 联网搜索 · parser', () => {
  it('只提取安全链接、标题和纯文本摘要', () => {
    expect(parseBingRss(rss)).toEqual([{ title: 'NACA & wing', url: 'https://example.com/naca?a=1&b=2', snippet: 'Wing geometry & reference' }])
  })

  it('搜索页面优先使用原始链接并移除标记', () => {
    expect(parseSoHtml(soHtml)).toEqual([{ title: 'NACA 2412 翼型', url: 'https://example.com/naca-2412', snippet: '末两位表示相对厚度。' }])
  })

  it('解析 Bing HTML 与 DuckDuckGo 的真实结果链接', () => {
    expect(parseBingHtml('<li class="b_algo"><h2><a href="https://example.com/joby">Joby S4</a></h2><p>Aircraft specifications</p></li>')).toMatchObject([{ url: 'https://example.com/joby', snippet: 'Aircraft specifications' }])
    expect(parseDuckDuckGoHtml(`<a class="result__a" href="https://duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.com/s4')}">S4</a><a class="result__snippet">eVTOL</a>`)).toMatchObject([{ url: 'https://example.com/s4', snippet: 'eVTOL' }])
  })

  it('解析 Bing 图片的 imageUrl/sourcePage，不把来源页冒充图片', () => {
    const [image] = parseBingImages(imageHtml())
    expect(image).toMatchObject({ title: 'Joby S4 aircraft', imageUrl: 'https://images.example.com/joby.png', sourcePage: 'https://example.com/joby-s4', source: 'example.com' })
    expect(image?.imageUrl).not.toBe(image?.sourcePage)
  })

  it('解析 Commons 已知尺寸和发布时间，未知时间不猜测', () => {
    const known = parseCommonsImages(JSON.stringify({ query: { pages: { 1: { title: 'File:Joby.jpg', imageinfo: [{ url: 'https://upload.wikimedia.org/joby.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Joby.jpg', width: 640, height: 480, extmetadata: { DateTime: { value: '2024-01-02T03:04:05Z' } } }] } } } }))
    expect(known[0]).toMatchObject({ width: 640, height: 480, publishedAt: '2024-01-02T03:04:05.000Z' })
    const unknown = parseCommonsImages(JSON.stringify({ query: { pages: { 1: { title: 'File:Joby.jpg', imageinfo: [{ url: 'https://upload.wikimedia.org/joby.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Joby.jpg' }] } } } }))
    expect(unknown[0]?.publishedAt).toBeUndefined()
  })

  it('帖子提供方返回真实帖子永久链接和已抓取的自正文', () => {
    const hn = parseHackerNews(JSON.stringify({ hits: [{ objectID: '123', title: 'Joby discussion', story_text: 'Actual post body', created_at: '2024-01-01T00:00:00Z' }] }))
    expect(hn[0]).toMatchObject({ kind: 'post', url: 'https://news.ycombinator.com/item?id=123', publishedAt: '2024-01-01T00:00:00.000Z' })
    const reddit = parseRedditPosts(JSON.stringify({ data: { children: [{ data: { title: 'S4 owners', permalink: '/r/eVTOL/comments/abc/s4/', selftext: 'Reddit body', created_utc: 1_700_000_000 } }] } }))
    expect(reddit[0]).toMatchObject({ kind: 'post', url: 'https://www.reddit.com/r/eVTOL/comments/abc/s4/', content: 'Reddit body', contentStatus: 'fetched' })
  })
})

describe('Copilot 联网搜索 · 回退与正文', () => {
  it('对查询编码、限制数量，并保留不含查询词的可核验结果', async () => {
    const calls: string[] = []
    const unrelated = rss.replace(/NACA &amp; wing/g, '视频网站').replace(/Wing/g, 'Video')
    const search = createWebSearch((async (url: string) => {
      calls.push(url)
      return new Response(unrelated, { headers: { 'content-type': 'application/rss+xml' } })
    }) as typeof fetch)
    const results = await search.search('NACA 2412 & 机翼', 1)
    expect(results).toHaveLength(1)
    expect(results[0]?.title).toBe('视频网站')
    expect(calls[0]).toContain('format=rss')
    expect(calls[0]).toContain(encodeURIComponent('NACA 2412 & 机翼'))
  })

  it('首路 HTTP 失败后只前进到下一路 Bing HTML', async () => {
    const calls: string[] = []
    const search = createWebSearch((async (url: string) => {
      calls.push(url)
      if (calls.length === 1) return new Response('unavailable', { status: 503 })
      return new Response('<li class="b_algo"><h2><a href="https://example.com/fallback">Fallback</a></h2><p>Real result</p></li>')
    }) as typeof fetch)
    await expect(search.search('fallback query', 1)).resolves.toMatchObject([{ url: 'https://example.com/fallback', snippet: 'Real result' }])
    expect(calls).toHaveLength(2)
  })

  it('固定提供方允许同域有限重定向，例如 www.bing.com 到 cn.bing.com', async () => {
    const calls: string[] = []
    const search = createWebSearch((async (url: string) => {
      calls.push(url)
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: url.replace('www.bing.com', 'cn.bing.com') } })
      return new Response(imageHtml())
    }) as typeof fetch)
    const response = await search.research?.({ query: 'Joby S4', kind: 'image', limit: 1 })
    expect(response?.images).toHaveLength(1)
    expect(calls[1]).toContain('cn.bing.com')
  })

  it('帖子检索从 HN 回退到 Reddit，不伪造帖子', async () => {
    const search = createWebSearch((async (url: string) => {
      if (url.includes('hn.algolia.com')) return new Response('blocked', { status: 403 })
      if (url.includes('reddit.com')) return new Response(JSON.stringify({ data: { children: [{ data: { title: 'S4', permalink: '/r/eVTOL/comments/abc/s4/', selftext: 'post' } }] } }))
      throw new Error('不应访问额外提供方')
    }) as typeof fetch)
    const response = await search.research?.({ query: 'Joby', kind: 'post', includeContent: true })
    expect(response?.results).toMatchObject([{ url: 'https://www.reddit.com/r/eVTOL/comments/abc/s4/', contentStatus: 'fetched' }])
  })

  it('正文来自后续真实页面请求，限量且发布时间必须有来源', async () => {
    const calls: string[] = []
    const search = createWebSearch((async (url: string) => {
      calls.push(url)
      if (url.includes('bing.com/search')) return new Response(rss)
      if (url.startsWith('https://example.com/naca')) return new Response(`<html><head><meta property="article:published_time" content="2024-02-03T04:05:06Z"></head><body><article><p>Actual article body ${'x'.repeat(1000)}</p></article></body></html>`, { headers: { 'content-type': 'text/html' } })
      throw new Error('unexpected URL')
    }) as typeof fetch, { lookup: publicDns })
    const response = await search.research?.({ query: 'NACA', kind: 'web', limit: 1, includeContent: true, maxContentChars: 500 })
    expect(response?.results[0]).toMatchObject({ contentStatus: 'fetched', contentTruncated: true, publishedAt: '2024-02-03T04:05:06.000Z', source: 'example.com', kind: 'web' })
    expect(response?.results[0]?.content).toHaveLength(500)
    expect(calls).toHaveLength(2)
  })

  it('一次检索最多抓取前三篇正文，其余结果只保留摘要', async () => {
    const many = `<rss><channel>${Array.from({ length: 5 }, (_, index) => `<item><title>Result ${index}</title><link>https://example.com/${index}</link><description>Summary ${index}</description></item>`).join('')}</channel></rss>`
    const articleCalls: string[] = []
    const search = createWebSearch((async (url: string) => {
      if (url.includes('bing.com/search')) return new Response(many)
      articleCalls.push(url)
      return new Response('<article>Actual body</article>')
    }) as typeof fetch, { lookup: publicDns })
    const response = await search.research?.({ query: 'bounded', kind: 'web', limit: 5, includeContent: true })
    expect(response?.results).toHaveLength(5)
    expect(articleCalls).toHaveLength(3)
    expect(response?.results.slice(0, 3).every(result => result.contentStatus === 'fetched')).toBe(true)
    expect(response?.results[3]?.contentStatus).toBeUndefined()
  })

  it('正文目标 DNS 到私网时不发起目标请求，保留真实摘要并标 unavailable', async () => {
    const calls: string[] = []
    const search = createWebSearch((async (url: string) => {
      calls.push(url)
      return new Response(rss)
    }) as typeof fetch, { lookup: async () => [{ address: '127.0.0.1', family: 4 }] })
    const response = await search.research?.({ query: 'NACA', includeContent: true, limit: 1 })
    expect(response?.results[0]?.contentStatus).toBe('unavailable')
    expect(response?.results[0]?.content).toBeUndefined()
    expect(calls).toHaveLength(1)
  })

  it('all 可分别取得文字与图片元数据；单路失败不抹掉另一路', async () => {
    const search = createWebSearch((async (url: string) => {
      if (url.includes('/images/search')) return new Response(imageHtml())
      if (url.includes('format=rss')) return new Response(rss)
      throw new Error('offline')
    }) as typeof fetch)
    const response = await search.research?.({ query: 'Joby S4', kind: 'all', limit: 1 })
    expect(response?.results).toHaveLength(1)
    expect(response?.images).toHaveLength(1)
    expect(response?.notices.join(' ')).toContain('未下载或发送图片像素')
  })
})

describe('Copilot 联网搜索 · 图片附件与资源限制', () => {
  it('真实 PNG 字节通过 MIME、魔数和尺寸检查后成为附件', async () => {
    const search = createWebSearch((async (url: string) => {
      if (url.includes('/images/search')) return new Response(imageHtml())
      if (url === 'https://images.example.com/joby.png') return new Response(onePixelPng, { headers: { 'content-type': 'image/png' } })
      throw new Error('unexpected URL')
    }) as typeof fetch, { lookup: publicDns })
    const response = await search.research?.({ query: 'Joby S4 图片', kind: 'image', attachImages: true, limit: 1 })
    expect(response?.images[0]?.attachment).toMatchObject({ mime: 'image/png', width: 1, height: 1, bytes: onePixelPng.length, imageUrl: 'https://images.example.com/joby.png', sourcePage: 'https://example.com/joby-s4' })
    expect(response?.images[0]?.attachment?.dataBase64).toBe(onePixelPng.toString('base64'))
  })

  it('像素超限只保留元数据，不返回附件', async () => {
    const huge = new Uint8Array(33)
    huge.set([137, 80, 78, 71, 13, 10, 26, 10])
    new DataView(huge.buffer).setUint32(16, 5000)
    new DataView(huge.buffer).setUint32(20, 5000)
    const search = createWebSearch((async (url: string) => {
      if (url.includes('/images/search')) return new Response(imageHtml())
      return new Response(huge, { headers: { 'content-type': 'image/png' } })
    }) as typeof fetch, { lookup: publicDns })
    const response = await search.research?.({ query: 'Joby 图片', kind: 'image', attachImages: true, limit: 1 })
    expect(response?.images[0]?.attachment).toBeUndefined()
    expect(response?.notices.join(' ')).toContain('未看到图片像素')
  })

  it('声明字节超限和错误 MIME 均不进入模型附件', async () => {
    const headerCases: Record<string, string>[] = [{ 'content-type': 'image/png', 'content-length': String(6 * 1024 * 1024) }, { 'content-type': 'text/html' }]
    for (const headers of headerCases) {
      const search = createWebSearch((async (url: string) => {
        if (url.includes('/images/search')) return new Response(imageHtml())
        return new Response(onePixelPng, { headers })
      }) as typeof fetch, { lookup: publicDns })
      const response = await search.research?.({ query: 'Joby 图片', kind: 'image', attachImages: true, limit: 1 })
      expect(response?.images[0]?.attachment).toBeUndefined()
    }
  })

  it('图片域名解析到私网时不发起图片 HTTP 请求', async () => {
    const calls: string[] = []
    const search = createWebSearch((async (url: string) => {
      calls.push(url)
      return new Response(imageHtml())
    }) as typeof fetch, { lookup: async () => [{ address: '10.0.0.8', family: 4 }] })
    const response = await search.research?.({ query: 'Joby 图片', kind: 'image', attachImages: true, limit: 1 })
    expect(response?.images[0]?.attachment).toBeUndefined()
    expect(calls.some(url => url === 'https://images.example.com/joby.png')).toBe(false)
  })

  it('所有提供方失败时如实报错，不返回伪造结果', async () => {
    const search = createWebSearch((async () => new Response('', { status: 503 })) as typeof fetch)
    await expect(search.search('test')).rejects.toThrow('联网搜索失败')
  })
})
