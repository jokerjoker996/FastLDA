/** LLM 文本中的唯一 JSON 对象提取与严格解析；纯逻辑、零 I/O。 */

import { sha256Digest } from '../util/sha256'

export type LlmDesignMode = 'auto' | 'design-tree' | 'design-tree-gen'

export interface LlmDesignParseOptions {
  mode?: LlmDesignMode
  maxBytes?: number
  maxDepth?: number
  maxNodes?: number
  maxArrayLength?: number
}

export interface LlmDesignParseResult {
  value: Record<string, unknown>
  schema: string
  sourceFormat: 'llm-text'
  sourceHash: string
  sourceBytes: number
  nodeCount: number
  maxDepth: number
}

export class LlmDesignParseError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly path: string,
    public readonly offset: number,
    public readonly line: number,
    public readonly column: number,
  ) {
    super(`${code}: ${message}（${path || '$'}，第 ${line} 行第 ${column} 列，offset=${offset}）`)
    this.name = 'LlmDesignParseError'
  }
}

interface Limits {
  maxBytes: number
  maxDepth: number
  maxNodes: number
  maxArrayLength: number
}

function limits(options: LlmDesignParseOptions): Limits {
  return {
    maxBytes: options.maxBytes ?? 2 * 1024 * 1024,
    maxDepth: options.maxDepth ?? 32,
    // JSON 标量节点 ≠ 模型部件数；部件数由编译器的 512 上限独立约束。
    maxNodes: options.maxNodes ?? 16_384,
    maxArrayLength: options.maxArrayLength ?? 4096,
  }
}

function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1
  let lineStart = 0
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === '\n') { line += 1; lineStart = index + 1 }
  }
  return { line, column: offset - lineStart + 1 }
}

function raise(text: string, code: string, message: string, path: string, offset: number): never {
  const position = lineColumn(text, offset)
  throw new LlmDesignParseError(code, message, path, offset, position.line, position.column)
}

interface Candidate { start: number; end: number }

/** 字符串感知地找出完整根对象；不把嵌套对象误当第二个根。 */
function candidates(text: string): Candidate[] {
  const result: Candidate[] = []
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (start < 0) {
      if (char === '{') { start = index; depth = 1; inString = false; escaped = false }
      continue
    }
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') { inString = true; continue }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        result.push({ start, end: index + 1 })
        start = -1
      } else if (depth < 0) raise(text, 'E_JSON_PARSE', '对象闭合括号多于起始括号', '$', index)
    }
  }
  if (start >= 0) raise(text, 'E_JSON_INCOMPLETE', '根对象未完整闭合；流式内容必须完成后再解析', '$', text.length)
  return result
}

class StrictJsonParser {
  private nodes = 0
  private depth = 0
  private maxDepthSeen = 0
  constructor(
    private readonly source: string,
    private index: number,
    private readonly end: number,
    private readonly limits: Limits,
  ) {}

  parse(): { value: Record<string, unknown>; nodeCount: number; maxDepth: number } {
    const value = this.value('$')
    this.whitespace()
    if (this.index !== this.end) this.fail('E_JSON_PARSE', '根对象结束后仍有非法内容', '$')
    if (value === null || typeof value !== 'object' || Array.isArray(value)) this.fail('E_JSON_PARSE', '设计树根必须是对象', '$')
    return { value: value as Record<string, unknown>, nodeCount: this.nodes, maxDepth: this.maxDepthSeen }
  }

  private fail(code: string, message: string, path: string): never {
    return raise(this.source, code, message, path, this.index)
  }

  private whitespace(): void {
    while (this.index < this.end && /[ \t\r\n]/.test(this.source[this.index]!)) this.index += 1
  }

  private value(path: string): unknown {
    this.whitespace()
    this.nodes += 1
    if (this.nodes > this.limits.maxNodes) this.fail('E_LLM_TOO_MANY_NODES', `JSON 节点数超过 ${this.limits.maxNodes}`, path)
    const char = this.source[this.index]
    if (char === '{') return this.object(path)
    if (char === '[') return this.array(path)
    if (char === '"') return this.string(path)
    if (char === 't' && this.source.startsWith('true', this.index)) { this.index += 4; return true }
    if (char === 'f' && this.source.startsWith('false', this.index)) { this.index += 5; return false }
    if (char === 'n' && this.source.startsWith('null', this.index)) { this.index += 4; return null }
    return this.number(path)
  }

  private object(path: string): Record<string, unknown> {
    this.enter(path)
    this.index += 1
    const result = Object.create(null) as Record<string, unknown>
    const keys = new Set<string>()
    this.whitespace()
    if (this.source[this.index] === '}') { this.index += 1; this.depth -= 1; return result }
    while (this.index < this.end) {
      this.whitespace()
      const keyOffset = this.index
      if (this.source[this.index] !== '"') this.fail('E_JSON_PARSE', '对象键必须使用双引号；不支持单引号或尾随逗号', path)
      const key = this.string(path)
      const keyPath = `${path}.${key}`
      if (keys.has(key)) {
        this.index = keyOffset
        this.fail('E_JSON_DUPLICATE_KEY', `对象键 ${JSON.stringify(key)} 重复；不允许后值覆盖前值`, keyPath)
      }
      keys.add(key)
      this.whitespace()
      if (this.source[this.index] !== ':') this.fail('E_JSON_PARSE', '对象键后缺少冒号', keyPath)
      this.index += 1
      result[key] = this.value(keyPath)
      this.whitespace()
      const char = this.source[this.index]
      if (char === '}') { this.index += 1; this.depth -= 1; return result }
      if (char !== ',') this.fail('E_JSON_INCOMPLETE', '对象属性之间缺少逗号或闭合括号', path)
      this.index += 1
    }
    this.fail('E_JSON_INCOMPLETE', '对象未闭合', path)
  }

  private array(path: string): unknown[] {
    this.enter(path)
    this.index += 1
    const result: unknown[] = []
    this.whitespace()
    if (this.source[this.index] === ']') { this.index += 1; this.depth -= 1; return result }
    while (this.index < this.end) {
      if (result.length >= this.limits.maxArrayLength) this.fail('E_LLM_ARRAY_TOO_LARGE', `数组长度超过 ${this.limits.maxArrayLength}`, path)
      result.push(this.value(`${path}[${result.length}]`))
      this.whitespace()
      const char = this.source[this.index]
      if (char === ']') { this.index += 1; this.depth -= 1; return result }
      if (char !== ',') this.fail('E_JSON_INCOMPLETE', '数组元素之间缺少逗号或闭合括号', path)
      this.index += 1
    }
    this.fail('E_JSON_INCOMPLETE', '数组未闭合', path)
  }

  private enter(path: string): void {
    this.depth += 1
    this.maxDepthSeen = Math.max(this.maxDepthSeen, this.depth)
    if (this.depth > this.limits.maxDepth) this.fail('E_LLM_TOO_DEEP', `JSON 深度超过 ${this.limits.maxDepth}`, path)
  }

  private string(path: string): string {
    this.index += 1
    let result = ''
    while (this.index < this.end) {
      const char = this.source[this.index]!
      this.index += 1
      if (char === '"') return result
      if (char === '\\') {
        const escaped = this.source[this.index]
        this.index += 1
        const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
        if (escaped in simple) { result += simple[escaped]; continue }
        if (escaped === 'u') {
          const hex = this.source.slice(this.index, this.index + 4)
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) this.fail('E_JSON_PARSE', 'Unicode 转义必须包含 4 位十六进制', path)
          result += String.fromCharCode(Number.parseInt(hex, 16))
          this.index += 4
          continue
        }
        this.fail('E_JSON_PARSE', `不支持的字符串转义 \\${String(escaped)}`, path)
      } else {
        if (char.charCodeAt(0) < 0x20) this.fail('E_JSON_PARSE', '字符串包含未转义控制字符', path)
        result += char
      }
    }
    this.fail('E_JSON_INCOMPLETE', '字符串未闭合', path)
  }

  private number(path: string): number {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.source.slice(this.index, this.end))
    if (!match) this.fail('E_JSON_PARSE', '无法识别 JSON 值；不支持单引号、NaN 或 Infinity', path)
    this.index += match[0].length
    const value = Number(match[0])
    if (!Number.isFinite(value)) this.fail('E_JSON_PARSE', '数值超出有限范围', path)
    return value
  }
}

/** 提取并严格解析一个 LLM 设计树候选；不修复非法 JSON，不修改文件。 */
export function parseLlmDesignText(text: string, options: LlmDesignParseOptions = {}): LlmDesignParseResult {
  if (typeof text !== 'string' || text.trim().length === 0) raise('', 'E_LLM_EMPTY', '没有可解析的文本', '$', 0)
  const limit = limits(options)
  const sourceBytes = new TextEncoder().encode(text).byteLength
  if (sourceBytes > limit.maxBytes) raise(text, 'E_LLM_TEXT_TOO_LARGE', `输入 ${sourceBytes} 字节，超过 ${limit.maxBytes} 字节上限`, '$', 0)
  const found = candidates(text)
  if (found.length === 0) raise(text, 'E_LLM_EMPTY', '没有找到完整的 JSON 根对象', '$', 0)
  if (found.length !== 1) raise(text, 'E_LLM_MULTIPLE_JSON', `检测到 ${found.length} 个根对象；一次输入只能包含一个`, '$', found[1]?.start ?? 0)
  const parsed = new StrictJsonParser(text, found[0]!.start, found[0]!.end, limit).parse()
  const schema = parsed.value.schema
  if (typeof schema !== 'string') raise(text, 'E_SCHEMA', '根对象缺少字符串 schema', 'schema', found[0]!.start)
  const expected = options.mode === 'design-tree' ? 'fastlda.design-tree/v1' : options.mode === 'design-tree-gen' ? 'fastlda.design-tree-gen/v1' : null
  if (expected && schema !== expected) raise(text, 'E_SCHEMA', `当前入口需要 ${expected}，实际为 ${schema}`, 'schema', found[0]!.start)
  if (!expected && schema !== 'fastlda.design-tree/v1' && schema !== 'fastlda.design-tree-gen/v1' && schema !== 'fastlda.design/v1') raise(text, 'E_SCHEMA', `不支持的设计树 schema：${schema}`, 'schema', found[0]!.start)
  return {
    value: parsed.value, schema, sourceFormat: 'llm-text', sourceHash: sha256Digest(text), sourceBytes,
    nodeCount: parsed.nodeCount, maxDepth: parsed.maxDepth,
  }
}

export function tryParseLlmDesignText(text: string, options: LlmDesignParseOptions = {}):
  | { ok: true; value: LlmDesignParseResult }
  | { ok: false; error: LlmDesignParseError } {
  try { return { ok: true, value: parseLlmDesignText(text, options) } }
  catch (error) {
    if (error instanceof LlmDesignParseError) return { ok: false, error }
    throw error
  }
}
