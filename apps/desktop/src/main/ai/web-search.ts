import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type {
  WebImageAttachment,
  WebImageSearchResult,
  WebResearchRequest,
  WebResearchResponse,
  WebSearchPort,
  WebSearchResult,
} from '@fastlda/ai'

const MAX_PAGE_BYTES = 1_500_000
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_PIXELS = 16_000_000
const MAX_IMAGE_EDGE = 4096
const MAX_CONTENT_CHARS = 12_000
const USER_AGENT = 'Mozilla/5.0 (compatible; FastLDA-Research/1.0)'

type LookupAddress = { address: string; family: number }
export interface WebSearchOptions {
  lookup?: (hostname: string) => Promise<LookupAddress[]>
  fetchTimeoutMs?: number
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
    const lower = code.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    if (lower === 'nbsp') return ' '
    try {
      const point = lower.startsWith('#x')
        ? Number.parseInt(lower.slice(2), 16)
        : lower.startsWith('#') ? Number.parseInt(lower.slice(1), 10) : -1
      return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity
    } catch { return entity }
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

function attribute(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  return decodeXml(match?.[1] ?? match?.[2] ?? '').trim()
}

function ipv4Number(value: string): number | null {
  const parts = value.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null
  return parts.reduce((total, part) => total * 256 + Number(part), 0)
}

function privateIp(value: string): boolean {
  const address = value.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1]
  const family = isIP(mapped ?? address)
  if (family === 4 || mapped) {
    const number = ipv4Number(mapped ?? address)
    if (number === null) return true
    const a = Math.floor(number / 16_777_216) % 256
    const b = Math.floor(number / 65_536) % 256
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || b === 0))
      || (a === 198 && (b === 18 || b === 19 || b === 51))
      || (a === 203 && b === 0)
  }
  if (family === 6) {
    return address === '::' || address === '::1'
      || address.startsWith('fc') || address.startsWith('fd')
      || address.startsWith('fe8') || address.startsWith('fe9') || address.startsWith('fea') || address.startsWith('feb')
      || address.startsWith('ff') || address.startsWith('2001:db8:')
  }
  // family=0 是普通域名；是否公开由后续 DNS 全地址检查决定。
  return false
}

function validUrl(value: string): string {
  try {
    const url = new URL(decodeXml(value).trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    if (url.username || url.password) return ''
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')
      || hostname.endsWith('.local') || hostname.endsWith('.internal') || privateIp(hostname)) return ''
    return url.toString()
  } catch { return '' }
}

async function assertPublicWebUrl(value: string, lookup: (hostname: string) => Promise<LookupAddress[]>): Promise<void> {
  const safe = validUrl(value)
  if (!safe) throw new Error('E_WEB_SSRF: 只允许公开 HTTP(S) 地址')
  const hostname = new URL(safe).hostname.replace(/^\[|\]$/g, '')
  if (isIP(hostname)) return
  // 单标签主机名通常指向内网；公共搜索只访问带域名的来源。
  if (!hostname.includes('.')) throw new Error('E_WEB_SSRF: 拒绝单标签主机名')
  const addresses = await lookup(hostname)
  if (addresses.length === 0 || addresses.some(item => privateIp(item.address))) {
    throw new Error('E_WEB_SSRF: 来源解析到非公开地址')
  }
}

function publishedAt(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

function sourceOf(value: string): string | undefined {
  try { return new URL(value).hostname.toLowerCase() } catch { return undefined }
}

function isPostUrl(value: string): boolean {
  const host = sourceOf(value) ?? ''
  let path = ''
  try { path = new URL(value).pathname.toLowerCase() } catch { return false }
  return /(^|\.)(reddit\.com|news\.ycombinator\.com|zhihu\.com|quora\.com|stackoverflow\.com|stackexchange\.com|tieba\.baidu\.com)$/.test(host)
    || /(^|\.)(discourse|forum|forums)\./.test(host)
    || /\/(?:thread|threads|post|posts|questions|item|comments|topic|topics)(?:\/|$)/.test(path)
}

function withMetadata(result: WebSearchResult): WebSearchResult {
  return { ...result, kind: isPostUrl(result.url) ? 'post' : 'web', ...(sourceOf(result.url) ? { source: sourceOf(result.url) } : {}) }
}

function uniqueResults(results: WebSearchResult[], limit: number): WebSearchResult[] {
  const seen = new Set<string>()
  return results.filter(result => {
    if (!validUrl(result.url) || seen.has(result.url)) return false
    seen.add(result.url)
    return true
  }).slice(0, limit)
}

function uniqueImages(results: WebImageSearchResult[], limit: number): WebImageSearchResult[] {
  const seen = new Set<string>()
  return results.filter(result => {
    if (!validUrl(result.imageUrl) || !validUrl(result.sourcePage) || seen.has(result.imageUrl)) return false
    seen.add(result.imageUrl)
    return true
  }).slice(0, limit)
}

export function parseBingRss(xml: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const item = match[1] ?? ''
    const url = validUrl(field(item, 'link'))
    if (!url) continue
    const date = publishedAt(field(item, 'pubDate'))
    results.push({
      title: field(item, 'title') || url,
      url,
      snippet: field(item, 'description').slice(0, 500),
      ...(date ? { publishedAt: date } : {}),
    })
  }
  return uniqueResults(results, limit)
}

export function parseBingHtml(html: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of html.matchAll(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)) {
    const block = match[1] ?? ''
    const anchor = block.match(/<h2[^>]*>\s*<a\b[^>]*>[\s\S]*?<\/a>\s*<\/h2>/i)?.[0]
      ?? block.match(/<a\b[^>]*>[\s\S]*?<\/a>/i)?.[0] ?? ''
    const url = validUrl(attribute(anchor, 'href'))
    if (!url) continue
    const title = plainText(anchor.replace(/<a\b[^>]*>|<\/a>/gi, '')) || url
    const snippet = plainText(block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '').slice(0, 500)
    results.push({ title, url, snippet })
  }
  return uniqueResults(results, limit)
}

export function parseSoHtml(html: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of html.matchAll(/<h3[^>]*class=["'][^"']*res-title[^"']*["'][^>]*>([\s\S]*?)<\/h3>/gi)) {
    const heading = match[1] ?? ''
    const anchor = heading.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i)
    if (!anchor) continue
    const direct = validUrl(attribute(anchor[0], 'data-mdurl'))
    const href = validUrl(attribute(anchor[0], 'href'))
    const url = direct || (href && !/^https?:\/\/(?:www\.)?so\.com\/link\//i.test(href) ? href : '')
    if (!url) continue
    const following = html.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 5000)
    const summary = following.match(/<span[^>]*data-result-summary[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ''
    results.push({ title: plainText(anchor[1] ?? '') || url, url, snippet: plainText(summary).slice(0, 500) })
  }
  return uniqueResults(results, limit)
}

export function parseDuckDuckGoHtml(html: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = []
  for (const match of html.matchAll(/<a\b[^>]*class=["'][^"']*result__a[^"']*["'][^>]*>[\s\S]*?<\/a>/gi)) {
    const anchor = match[0]
    let target = attribute(anchor, 'href')
    try {
      const parsed = new URL(target, 'https://duckduckgo.com')
      target = parsed.searchParams.get('uddg') ?? target
    } catch { /* validUrl 会拒绝无效地址。 */ }
    const url = validUrl(target)
    if (!url) continue
    const following = html.slice((match.index ?? 0) + anchor.length, (match.index ?? 0) + anchor.length + 5000)
    const snippet = following.match(/<a\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)?.[1]
      ?? following.match(/<div\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? ''
    results.push({ title: plainText(anchor) || url, url, snippet: plainText(snippet).slice(0, 500) })
  }
  return uniqueResults(results, limit)
}

export function parseWikipedia(json: string, limit = 5, host = 'en.wikipedia.org'): WebSearchResult[] {
  try {
    const root = JSON.parse(json) as { query?: { search?: { title?: unknown; pageid?: unknown; snippet?: unknown }[] } }
    const results = (root.query?.search ?? []).flatMap(item => {
      const pageId = typeof item.pageid === 'number' ? item.pageid : null
      if (pageId === null) return []
      return [{
        title: typeof item.title === 'string' && item.title.trim() ? item.title : `Wikipedia ${pageId}`,
        url: `https://${host}/?curid=${pageId}`,
        snippet: plainText(typeof item.snippet === 'string' ? item.snippet : '').slice(0, 500),
      }]
    })
    return uniqueResults(results, limit)
  } catch { return [] }
}

export function parseHackerNews(json: string, limit = 5): WebSearchResult[] {
  try {
    const root = JSON.parse(json) as { hits?: { objectID?: unknown; title?: unknown; story_title?: unknown; story_text?: unknown; url?: unknown; created_at?: unknown }[] }
    const results = (root.hits ?? []).flatMap(hit => {
      const id = typeof hit.objectID === 'string' && /^\d+$/.test(hit.objectID) ? hit.objectID : ''
      if (!id) return []
      const title = typeof hit.story_title === 'string' && hit.story_title.trim() ? hit.story_title : typeof hit.title === 'string' ? hit.title : ''
      const date = publishedAt(typeof hit.created_at === 'string' ? hit.created_at : '')
      return [{
        title: title || `Hacker News ${id}`,
        url: `https://news.ycombinator.com/item?id=${id}`,
        snippet: plainText(typeof hit.story_text === 'string' ? hit.story_text : typeof hit.url === 'string' ? hit.url : '').slice(0, 500),
        kind: 'post' as const,
        source: 'news.ycombinator.com',
        ...(date ? { publishedAt: date } : {}),
      }]
    })
    return uniqueResults(results, limit)
  } catch { return [] }
}

export function parseRedditPosts(json: string, limit = 5): WebSearchResult[] {
  try {
    const root = JSON.parse(json) as { data?: { children?: { data?: { title?: unknown; permalink?: unknown; selftext?: unknown; created_utc?: unknown } }[] } }
    const results = (root.data?.children ?? []).flatMap(child => {
      const post = child.data ?? {}
      const permalink = typeof post.permalink === 'string' ? post.permalink : ''
      if (!/^\/r\/[^/]+\/comments\/[a-z0-9]+(?:\/|$)/i.test(permalink)) return []
      const url = validUrl(new URL(permalink, 'https://www.reddit.com').toString())
      if (!url) return []
      const content = typeof post.selftext === 'string' ? post.selftext.trim() : ''
      const date = typeof post.created_utc === 'number' && Number.isFinite(post.created_utc) ? new Date(post.created_utc * 1000).toISOString() : undefined
      return [{
        title: typeof post.title === 'string' && post.title.trim() ? post.title : url,
        url,
        snippet: content.replace(/\s+/g, ' ').slice(0, 500),
        kind: 'post' as const,
        source: 'www.reddit.com',
        ...(date ? { publishedAt: date } : {}),
        ...(content ? { content, contentStatus: 'fetched' as const } : {}),
      }]
    })
    return uniqueResults(results, limit)
  } catch { return [] }
}

export function parseBingImages(html: string, limit = 5): WebImageSearchResult[] {
  const results: WebImageSearchResult[] = []
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const anchor = match[0]
    if (!/\biusc\b/i.test(anchor)) continue
    const raw = attribute(anchor, 'm')
    if (!raw) continue
    try {
      const data = JSON.parse(raw) as { murl?: unknown; purl?: unknown; t?: unknown; desc?: unknown }
      const imageUrl = validUrl(typeof data.murl === 'string' ? data.murl : '')
      const sourcePage = validUrl(typeof data.purl === 'string' ? data.purl : '')
      if (!imageUrl || !sourcePage) continue
      results.push({
        title: typeof data.t === 'string' && data.t.trim() ? plainText(data.t).slice(0, 300) : sourcePage,
        imageUrl, sourcePage,
        ...(typeof data.desc === 'string' && data.desc.trim() ? { snippet: plainText(data.desc).slice(0, 500) } : {}),
        ...(sourceOf(sourcePage) ? { source: sourceOf(sourcePage) } : {}),
      })
    } catch { /* 单条损坏不阻断其他真实结果。 */ }
  }
  return uniqueImages(results, limit)
}

export function parseCommonsImages(json: string, limit = 5): WebImageSearchResult[] {
  try {
    const root = JSON.parse(json) as { query?: { pages?: Record<string, {
      title?: unknown
      imageinfo?: { url?: unknown; descriptionurl?: unknown; width?: unknown; height?: unknown; extmetadata?: Record<string, { value?: unknown }> }[]
    }> } }
    const results = Object.values(root.query?.pages ?? {}).flatMap(page => {
      const info = page.imageinfo?.[0]
      const imageUrl = validUrl(typeof info?.url === 'string' ? info.url : '')
      const sourcePage = validUrl(typeof info?.descriptionurl === 'string' ? info.descriptionurl : '')
      if (!imageUrl || !sourcePage) return []
      const description = info?.extmetadata?.ImageDescription?.value
      const date = publishedAt(info?.extmetadata?.DateTimeOriginal?.value ?? info?.extmetadata?.DateTime?.value)
      const width = typeof info?.width === 'number' && Number.isFinite(info.width) ? Math.trunc(info.width) : undefined
      const height = typeof info?.height === 'number' && Number.isFinite(info.height) ? Math.trunc(info.height) : undefined
      return [{
        title: plainText(typeof description === 'string' ? description : typeof page.title === 'string' ? page.title : sourcePage).slice(0, 300) || sourcePage,
        imageUrl, sourcePage,
        ...(sourceOf(sourcePage) ? { source: sourceOf(sourcePage) } : {}),
        ...(date ? { publishedAt: date } : {}),
        ...(width && width > 0 ? { width } : {}),
        ...(height && height > 0 ? { height } : {}),
      }]
    })
    return uniqueImages(results, limit)
  } catch { return [] }
}

async function readBytes(response: Response, maxBytes: number, truncate: boolean): Promise<{ bytes: Uint8Array; truncated: boolean; tooLarge: boolean }> {
  const declared = Number(response.headers?.get('content-length') ?? 0)
  if (declared > maxBytes && !truncate) return { bytes: new Uint8Array(), truncated: false, tooLarge: true }
  if (response.body) {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    let truncated = false
    let ended = false
    try {
      while (total < maxBytes) {
        const next = await reader.read()
        if (next.done) { ended = true; break }
        const chunk = next.value ?? new Uint8Array()
        const remaining = maxBytes - total
        chunks.push(chunk.byteLength > remaining ? chunk.slice(0, remaining) : chunk)
        total += Math.min(chunk.byteLength, remaining)
        if (chunk.byteLength > remaining) { truncated = true; break }
      }
      // 恰好读满上限时再读一次，区分“刚好等于上限”和“实际还有数据”。
      if (!ended && !truncated && total === maxBytes) {
        const next = await reader.read()
        truncated = !next.done
      }
      if (truncated) {
        if (!truncate) return { bytes: new Uint8Array(), truncated: false, tooLarge: true }
        await reader.cancel().catch(() => undefined)
      }
    } finally { reader.releaseLock() }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return { bytes, truncated, tooLarge: false }
  }
  const bytes = new TextEncoder().encode(await response.text())
  if (bytes.byteLength > maxBytes && !truncate) return { bytes: new Uint8Array(), truncated: false, tooLarge: true }
  return { bytes: bytes.slice(0, maxBytes), truncated: bytes.byteLength > maxBytes, tooLarge: false }
}

async function readText(response: Response, maxBytes = MAX_PAGE_BYTES): Promise<{ text: string; truncated: boolean }> {
  const result = await readBytes(response, maxBytes, true)
  return { text: new TextDecoder().decode(result.bytes), truncated: result.truncated }
}

async function providerText(fetchImpl: typeof fetch, initialUrl: string, timeoutMs: number): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const providerDomain = (url: string): string => {
    const host = new URL(url).hostname.toLowerCase()
    return ['bing.com', 'duckduckgo.com', 'so.com', 'wikipedia.org', 'wikimedia.org', 'reddit.com', 'algolia.com']
      .find(domain => host === domain || host.endsWith(`.${domain}`)) ?? host
  }
  const expectedDomain = providerDomain(initialUrl)
  let current = initialUrl
  try {
    for (let redirect = 0; redirect <= 3; redirect += 1) {
      const response = await fetchImpl(current, {
        headers: { accept: 'text/html,application/xhtml+xml,application/rss+xml,application/xml,text/xml,application/json', 'user-agent': USER_AGENT },
        signal: controller.signal,
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw new Error('E_WEB_REDIRECT: 搜索提供方重定向缺少目标')
        const next = new URL(location, current)
        if (providerDomain(next.toString()) !== expectedDomain || !validUrl(next.toString())) throw new Error('E_WEB_REDIRECT: 搜索提供方试图跳转到其他域')
        await response.body?.cancel().catch(() => undefined)
        current = next.toString()
        continue
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return (await readText(response)).text
    }
    throw new Error('E_WEB_REDIRECT: 搜索提供方重定向次数过多')
  } finally { clearTimeout(timer) }
}

async function publicResponse(
  fetchImpl: typeof fetch,
  initialUrl: string,
  lookup: (hostname: string) => Promise<LookupAddress[]>,
  timeoutMs: number,
  accept: string,
): Promise<{ response: Response; finalUrl: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let current = initialUrl
  try {
    for (let redirect = 0; redirect <= 3; redirect += 1) {
      await assertPublicWebUrl(current, lookup)
      const response = await fetchImpl(current, {
        headers: { accept, 'user-agent': USER_AGENT },
        signal: controller.signal,
        redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw new Error('E_WEB_REDIRECT: 重定向缺少目标')
        current = new URL(location, current).toString()
        continue
      }
      if (response.url) await assertPublicWebUrl(response.url, lookup)
      return { response, finalUrl: response.url || current }
    }
    throw new Error('E_WEB_REDIRECT: 重定向次数过多')
  } finally { clearTimeout(timer) }
}

function articleText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|form|nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ')
  const main = cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
    ?? cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]
    ?? cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1]
    ?? cleaned
  return plainText(main.replace(/<\/(?:p|div|section|article|h[1-6]|li)>/gi, '. ')).replace(/(?:\.\s*){2,}/g, '. ').trim()
}

function articlePublishedAt(html: string): string | undefined {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = attribute(match[0], 'property') || attribute(match[0], 'name') || attribute(match[0], 'itemprop')
    if (/^(?:article:published_time|datePublished|publishdate|date)$/i.test(key)) {
      const date = publishedAt(attribute(match[0], 'content'))
      if (date) return date
    }
  }
  for (const match of html.matchAll(/<time\b[^>]*>/gi)) {
    const date = publishedAt(attribute(match[0], 'datetime'))
    if (date) return date
  }
  return undefined
}

async function enrichResult(
  result: WebSearchResult,
  fetchImpl: typeof fetch,
  lookup: (hostname: string) => Promise<LookupAddress[]>,
  timeoutMs: number,
  includeContent: boolean,
  maxContentChars: number,
): Promise<WebSearchResult> {
  const base = withMetadata(result)
  if (!includeContent) {
    const { content: _content, contentStatus: _status, contentTruncated: _truncated, ...summary } = base
    return summary
  }
  if (base.content) {
    return { ...base, content: base.content.slice(0, maxContentChars), contentTruncated: base.content.length > maxContentChars || base.contentTruncated }
  }
  try {
    const { response, finalUrl } = await publicResponse(fetchImpl, base.url, lookup, timeoutMs, 'text/html,application/xhtml+xml,text/plain')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const contentType = response.headers?.get('content-type') ?? ''
    if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) throw new Error('非正文资源')
    const page = await readText(response)
    const content = articleText(page.text)
    if (!content) throw new Error('正文为空')
    const safeFinal = validUrl(finalUrl) || base.url
    const published = articlePublishedAt(page.text) ?? base.publishedAt
    return {
      ...base,
      url: safeFinal,
      kind: isPostUrl(safeFinal) ? 'post' : 'web',
      ...(sourceOf(safeFinal) ? { source: sourceOf(safeFinal) } : {}),
      ...(published ? { publishedAt: published } : {}),
      content: content.slice(0, maxContentChars),
      contentStatus: 'fetched',
      contentTruncated: content.length > maxContentChars || page.truncated,
    }
  } catch {
    return { ...base, contentStatus: 'unavailable' }
  }
}

function u32(bytes: Uint8Array, offset: number, little = false): number {
  if (little) return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
}

function imageDimensions(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg' | 'image/webp'): { width: number; height: number } | null {
  if (mime === 'image/png') {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10]
    if (bytes.length < 24 || signature.some((value, index) => bytes[index] !== value)) return null
    return { width: u32(bytes, 16), height: u32(bytes, 20) }
  }
  if (mime === 'image/webp') {
    if (bytes.length < 30 || String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF' || String.fromCharCode(...bytes.slice(8, 12)) !== 'WEBP') return null
    const chunk = String.fromCharCode(...bytes.slice(12, 16))
    if (chunk === 'VP8X') return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return { width: (bytes[26]! | (bytes[27]! << 8)) & 0x3fff, height: (bytes[28]! | (bytes[29]! << 8)) & 0x3fff }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    return null
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset += 1; continue }
    const marker = bytes[offset + 1]!
    offset += 2
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) return null
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!
    if (length < 2 || offset + length > bytes.length) return null
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 7) {
      return { height: (bytes[offset + 3]! << 8) | bytes[offset + 4]!, width: (bytes[offset + 5]! << 8) | bytes[offset + 6]! }
    }
    offset += length
  }
  return null
}

async function attachImage(
  image: WebImageSearchResult,
  fetchImpl: typeof fetch,
  lookup: (hostname: string) => Promise<LookupAddress[]>,
  timeoutMs: number,
): Promise<WebImageAttachment | null> {
  try {
    const { response } = await publicResponse(fetchImpl, image.imageUrl, lookup, timeoutMs, 'image/png,image/jpeg,image/webp')
    if (!response.ok) return null
    const declared = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
    if (declared !== 'image/png' && declared !== 'image/jpeg' && declared !== 'image/webp') return null
    const data = await readBytes(response, MAX_IMAGE_BYTES, false)
    if (data.tooLarge || data.bytes.length === 0) return null
    const dimensions = imageDimensions(data.bytes, declared)
    if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0
      || dimensions.width > MAX_IMAGE_EDGE || dimensions.height > MAX_IMAGE_EDGE
      || dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) return null
    return {
      title: image.title,
      imageUrl: image.imageUrl,
      sourcePage: image.sourcePage,
      mime: declared,
      width: dimensions.width,
      height: dimensions.height,
      bytes: data.bytes.byteLength,
      dataBase64: Buffer.from(data.bytes).toString('base64'),
    }
  } catch { return null }
}

function searchFailure(hadResponse: boolean): Error {
  return new Error(hadResponse ? '未找到可靠搜索结果' : '联网搜索失败，请检查网络或稍后重试')
}

export function createWebSearch(fetchImpl: typeof fetch = fetch, options: WebSearchOptions = {}): WebSearchPort {
  const lookup = options.lookup ?? (async (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }))
  const timeoutMs = Math.max(1000, Math.min(options.fetchTimeoutMs ?? 10_000, 20_000))

  async function textSearch(query: string, kind: 'web' | 'post', limit: number, includeContent: boolean, maxContentChars: number): Promise<WebSearchResult[]> {
    const encoded = encodeURIComponent(query)
    const general: { url: string; parse: (text: string) => WebSearchResult[] }[] = [
      { url: `https://www.bing.com/search?q=${encoded}&format=rss&count=${limit}`, parse: text => parseBingRss(text, limit) },
      { url: `https://www.bing.com/search?q=${encoded}&count=${limit}`, parse: text => parseBingHtml(text, limit) },
      { url: `https://html.duckduckgo.com/html/?q=${encoded}`, parse: text => parseDuckDuckGoHtml(text, limit) },
      { url: `https://www.so.com/s?q=${encoded}`, parse: text => parseSoHtml(text, limit) },
      { url: `https://${/[\u4e00-\u9fff]/.test(query) ? 'zh' : 'en'}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encoded}&srlimit=${limit}&format=json&utf8=1&origin=*`, parse: text => parseWikipedia(text, limit, `${/[\u4e00-\u9fff]/.test(query) ? 'zh' : 'en'}.wikipedia.org`) },
    ]
    const post: { url: string; parse: (text: string) => WebSearchResult[] }[] = [
      { url: `https://hn.algolia.com/api/v1/search?query=${encoded}&tags=story&hitsPerPage=${limit}`, parse: text => parseHackerNews(text, limit) },
      { url: `https://www.reddit.com/search.json?q=${encoded}&limit=${limit}&sort=relevance`, parse: text => parseRedditPosts(text, limit) },
      ...general,
    ]
    let hadResponse = false
    for (const provider of kind === 'post' ? post : general) {
      try {
        const text = await providerText(fetchImpl, provider.url, timeoutMs)
        hadResponse = true
        const parsed = uniqueResults(provider.parse(text), limit).filter(result => kind !== 'post' || result.kind === 'post' || isPostUrl(result.url))
        if (parsed.length === 0) continue
        return Promise.all(parsed.map((result, index) => enrichResult(result, fetchImpl, lookup, timeoutMs, includeContent && index < 3, maxContentChars)))
      } catch {
        // 每个公开端点只访问一次；失败或空结果进入下一路，不做紧密重试。
      }
    }
    throw searchFailure(hadResponse)
  }

  async function imageSearch(query: string, limit: number, attachImages: boolean): Promise<{ images: WebImageSearchResult[]; notices: string[] }> {
    const encoded = encodeURIComponent(query)
    const providers = [
      { url: `https://www.bing.com/images/search?q=${encoded}&form=HDRSC2&first=1&count=${limit}`, parse: (text: string) => parseBingImages(text, limit) },
      { url: `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encoded}&gsrnamespace=6&gsrlimit=${limit}&prop=imageinfo&iiprop=url%7Csize%7Cextmetadata&format=json&origin=*`, parse: (text: string) => parseCommonsImages(text, limit) },
    ]
    let hadResponse = false
    for (const provider of providers) {
      try {
        const text = await providerText(fetchImpl, provider.url, timeoutMs)
        hadResponse = true
        const images = uniqueImages(provider.parse(text), limit)
        if (images.length === 0) continue
        if (!attachImages) return { images, notices: ['图片结果仅含真实元数据；未下载或发送图片像素。'] }
        const attachments = await Promise.all(images.slice(0, 2).map(image => attachImage(image, fetchImpl, lookup, timeoutMs)))
        const enriched = images.map((image, index) => attachments[index] ? { ...image, attachment: attachments[index]! } : image)
        const count = attachments.filter(Boolean).length
        return {
          images: enriched,
          notices: [count > 0
            ? `已实际下载并通过安全检查 ${count} 张图片；只有 attachment 中的图片可作为多模态附件。`
            : '图片下载或安全检查未通过，仅保留真实图片元数据，模型未看到图片像素。'],
        }
      } catch {
        // 图片提供方失败时只回退一次到 Wikimedia Commons。
      }
    }
    throw searchFailure(hadResponse)
  }

  async function research(request: WebResearchRequest): Promise<WebResearchResponse> {
    const query = typeof request.query === 'string' ? request.query.trim().slice(0, 300) : ''
    if (!query) throw new Error('请输入搜索内容')
    const kind = request.kind ?? 'web'
    const limit = Math.max(1, Math.min(Math.trunc(request.limit ?? 5), 10))
    const maxContentChars = Math.max(500, Math.min(Math.trunc(request.maxContentChars ?? 6000), MAX_CONTENT_CHARS))
    const includeContent = request.includeContent === true
    const notices: string[] = []
    if (kind === 'all') {
      const [text, images] = await Promise.allSettled([
        textSearch(query, 'web', limit, includeContent, maxContentChars),
        imageSearch(query, limit, request.attachImages === true),
      ])
      if (text.status === 'rejected' && images.status === 'rejected') throw searchFailure(false)
      if (text.status === 'rejected') notices.push('文字检索未完成；本次只返回实际取得的图片结果。')
      if (images.status === 'rejected') notices.push('图片检索未完成；本次只返回实际取得的文字结果。')
      if (images.status === 'fulfilled') notices.push(...images.value.notices)
      return {
        results: text.status === 'fulfilled' ? text.value : [],
        images: images.status === 'fulfilled' ? images.value.images : [],
        notices,
      }
    }
    if (kind === 'image') {
      const response = await imageSearch(query, limit, request.attachImages === true)
      return { results: [], images: response.images, notices: response.notices }
    }
    return {
      results: await textSearch(query, kind, limit, includeContent, maxContentChars),
      images: [],
      notices,
    }
  }

  return {
    research,
    async search(query: string, limit = 5): Promise<WebSearchResult[]> {
      const response = await research({ query, kind: 'web', limit: Math.min(limit, 5), includeContent: false })
      return response.results
    },
  }
}
