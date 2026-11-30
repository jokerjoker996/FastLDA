import type { WebSearchPort, WebSearchResult } from '@fastlda/ai'

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
    const lower = code.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    if (lower === 'nbsp') return ' '
    if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16))
    if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10))
    return entity
  })
}

function plainText(value: string): string {
  const withoutBlocks = value
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, ' ')
  return decodeXml(withoutBlocks.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function field(item: string, name: string): string {
  const match = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))
  if (!match?.[1]) return ''
  const raw = match[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '')
  return plainText(raw)
}

function validUrl(value: string): string {
  const url = decodeXml(value)
  return /^https?:\/\//i.test(url) ? url : ''
}

export function parseBingRss(xml: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const item = match[1] ?? ''
    const url = validUrl(field(item, 'link'))
    if (!url) continue
    results.push({ title: field(item, 'title') || url, url, snippet: field(item, 'description').slice(0, 500) })
    if (results.length >= Math.max(1, Math.min(limit, 5))) break
  }
  return results
}

export function parseSoHtml(html: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of html.matchAll(/<h3[^>]*class=["'][^"']*res-title[^"']*["'][^>]*>([\s\S]*?)<\/h3>/gi)) {
    const heading = match[1] ?? ''
    const anchor = heading.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i)
    if (!anchor) continue
    const attribute = (name: string): string => anchor[0].match(new RegExp(`${name}=["']([^"']+)["']`, 'i'))?.[1] ?? ''
    const direct = validUrl(attribute('data-mdurl'))
    const href = validUrl(attribute('href'))
    const url = direct || (href && !/^https?:\/\/(?:www\.)?so\.com\/link\//i.test(href) ? href : '')
    if (!url) continue
    const following = html.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 5000)
    const summary = following.match(/<span[^>]*data-result-summary[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ''
    results.push({ title: plainText(anchor[1] ?? '') || url, url, snippet: plainText(summary).slice(0, 500) })
    if (results.length >= Math.max(1, Math.min(limit, 5))) break
  }
  return results
}

function meaningfulTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]{2,}/g) ?? []
  const blocked = new Set(['联网搜索', '网页搜索', '搜索', '查询', '一下', '什么', '怎么', '如何', '为什么', '是什么', '含义', '介绍', '请'])
  const terms = words.filter(word => !blocked.has(word))
  const latin = terms.filter(word => /^[a-z0-9]+$/.test(word))
  return latin.length > 0 ? latin : terms
}

function relevant(results: WebSearchResult[], query: string): WebSearchResult[] {
  const terms = meaningfulTerms(query)
  if (terms.length === 0) return results
  return results.filter(result => {
    const text = `${result.title} ${result.snippet}`.toLowerCase()
    return terms.some(term => text.includes(term))
  })
}

export function createWebSearch(fetchImpl: typeof fetch = fetch): WebSearchPort {
  return {
    async search(query: string, limit = 5): Promise<WebSearchResult[]> {
      const clean = query.trim().slice(0, 300)
      if (!clean) throw new Error('请输入搜索内容')
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15_000)
      try {
        const encoded = encodeURIComponent(clean)
        const providers = [
          { url: `https://www.so.com/s?q=${encoded}`, parse: parseSoHtml },
          { url: `https://www.bing.com/search?q=${encoded}&format=rss`, parse: parseBingRss },
        ]
        let hadResponse = false
        for (const provider of providers) {
          try {
            const response = await fetchImpl(provider.url, {
              headers: { accept: 'text/html,application/xhtml+xml,application/rss+xml,application/xml,text/xml', 'user-agent': 'Mozilla/5.0' },
              signal: controller.signal,
            })
            if (!response.ok) continue
            hadResponse = true
            const results = relevant(provider.parse(await response.text(), limit), clean).slice(0, limit)
            if (results.length > 0) return results
          } catch {
            // 单个来源不可用时尝试下一个；所有来源都失败时统一报告。
          }
        }
        if (hadResponse) throw new Error('未找到与问题相关的可靠搜索结果')
        throw new Error('联网搜索失败，请检查网络或稍后重试')
      } catch (error) {
        if (error instanceof Error && (error.message === '未找到与问题相关的可靠搜索结果' || error.message === '联网搜索失败，请检查网络或稍后重试')) throw error
        throw new Error('联网搜索失败，请检查网络或稍后重试')
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
