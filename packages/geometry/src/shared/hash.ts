/**
 * 确定性摘要：规范化 JSON + SHA-256。
 *
 * 用途（02 §4.3 R6 / 01 D15）：
 * - `paramsHash = sha256(canonicalJSON(params) + generatorVersion)` —— **运行时派生，不落盘**；
 * - 资产 `contentHash` 由 05 从文件字节算出后传入，本包不读文件。
 *
 * 为什么自己实现而不是用 `node:crypto` / `crypto.subtle`：
 * geometry 是纯逻辑包，必须零 Node/DOM 依赖且可在任意运行时（含渲染进程与纯 node 直跑）
 * 得到**同一个值**。SHA-256 是定长、无随机、无平台差异的算法，适合作为唯一实现点。
 */

/** 键排序后的确定性 JSON；`undefined` 值被丢弃，`NaN/Infinity` 显式记为字符串以防静默丢值。 */
export function stableStringify(value: unknown): string {
  return stringifyValue(value, new Set())
}

function stringifyValue(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'number') {
    const n = value as number
    if (Number.isNaN(n)) return '"__NaN__"'
    if (n === Infinity) return '"__Infinity__"'
    if (n === -Infinity) return '"__-Infinity__"'
    if (Object.is(n, -0)) return '0'
    return JSON.stringify(n)
  }
  if (t === 'string' || t === 'boolean') return JSON.stringify(value)
  if (t === 'undefined' || t === 'function' || t === 'symbol') return 'null'
  if (Array.isArray(value)) {
    const parts = value.map((item) => stringifyValue(item, seen))
    return `[${parts.join(',')}]`
  }
  const obj = value as Record<string, unknown>
  if (seen.has(obj)) {
    throw new Error('stableStringify: 检测到循环引用')
  }
  seen.add(obj)
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const key of keys) {
    const v = obj[key]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(key)}:${stringifyValue(v, seen)}`)
  }
  seen.delete(obj)
  return `{${parts.join(',')}}`
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

/** UTF-8 编码（不依赖 `TextEncoder`，保证在无 DOM/无 Node 环境同样可用）。 */
export function utf8Bytes(text: string): number[] {
  const out: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000
        i += 1
      }
    }
    // 与 WHATWG `TextEncoder` 对齐：**落单的代理项**替换为 U+FFFD，而不是编成 CESU-8。
    // 05 的 `utf8Encode` 用的是 `TextEncoder`；若这里编成 3 字节代理形式，
    // 两包对同一字符串会算出不同的 sha256，golden 比对看起来会像"文件被改了"。
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd
    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      )
    }
  }
  return out
}

/** 把任意 `ArrayLike<number>`（含 `Uint8Array`）规整成普通 number 数组，逐字节取低 8 位。 */
export function toByteArray(input: ArrayLike<number>): number[] {
  const out: number[] = new Array<number>(input.length)
  for (let i = 0; i < input.length; i += 1) {
    const value = input[i]
    out[i] = typeof value === 'number' && Number.isFinite(value) ? value & 0xff : 0
  }
  return out
}

/** `sha256:<64 位小写 hex>` 形式的字节版（资产文件字节哈希用这个）。 */
export function sha256BytesTag(input: ArrayLike<number>): string {
  return `sha256:${sha256Bytes(input)}`
}

/**
 * SHA-256 over **raw bytes**，返回小写十六进制（64 字符，**不带前缀**）。
 *
 * 与 05 的口径逐条对齐（交换校验 2026-11-20 的请求）：
 * - 本函数 ≡ 05 的 `sha256Hex(bytes: Uint8Array)` —— **无前缀**，前缀由调用方加；
 * - `sha256BytesTag(bytes)` ≡ 05 的 `sha256Tag(bytes)` —— `sha256:<64 位小写 hex>`；
 * - `sha256Hex(text)` / `sha256Tag(text)` 是等价的字符串入口（内部先做 UTF-8）。
 *
 * 资产 `contentHash`（02 §5.1"模型资产 = 文件字节哈希"）必须喂**文件字节**，
 * 不要把二进制读成字符串再哈希——那会因替换字符而与真实字节哈希不一致。
 */
export function sha256Bytes(input: ArrayLike<number>): string {
  const bytes = toByteArray(input)
  const bitLen = bytes.length * 8
  const withPad = bytes.slice()
  withPad.push(0x80)
  while (withPad.length % 64 !== 56) withPad.push(0)
  const hi = Math.floor(bitLen / 4294967296)
  const lo = bitLen >>> 0
  withPad.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff)
  withPad.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff)

  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const w = new Array<number>(64).fill(0)

  for (let chunk = 0; chunk < withPad.length; chunk += 64) {
    for (let i = 0; i < 16; i += 1) {
      const base = chunk + i * 4
      w[i] =
        (((withPad[base] ?? 0) << 24) |
          ((withPad[base + 1] ?? 0) << 16) |
          ((withPad[base + 2] ?? 0) << 8) |
          (withPad[base + 3] ?? 0)) >>>
        0
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0
      const w2 = w[i - 2] ?? 0
      const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0
      const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0
    }

    let a = h[0] ?? 0
    let b = h[1] ?? 0
    let c = h[2] ?? 0
    let d = h[3] ?? 0
    let e = h[4] ?? 0
    let f = h[5] ?? 0
    let g = h[6] ?? 0
    let hh = h[7] ?? 0

    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0
      const ch = ((e & f) ^ (~e & g)) >>> 0
      const temp1 = (hh + S1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      const temp2 = (S0 + maj) >>> 0

      hh = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h[0] = ((h[0] ?? 0) + a) >>> 0
    h[1] = ((h[1] ?? 0) + b) >>> 0
    h[2] = ((h[2] ?? 0) + c) >>> 0
    h[3] = ((h[3] ?? 0) + d) >>> 0
    h[4] = ((h[4] ?? 0) + e) >>> 0
    h[5] = ((h[5] ?? 0) + f) >>> 0
    h[6] = ((h[6] ?? 0) + g) >>> 0
    h[7] = ((h[7] ?? 0) + hh) >>> 0
  }

  let hex = ''
  for (let i = 0; i < 8; i += 1) {
    hex += ((h[i] ?? 0) >>> 0).toString(16).padStart(8, '0')
  }
  return hex
}

/** 字符串入口：等价于 `sha256Bytes(utf8Bytes(text))`，返回**无前缀**小写 hex。 */
export function sha256Hex(text: string): string {
  return sha256Bytes(utf8Bytes(text))
}

/** `sha256:` 前缀形式，与 01 `contentHash`、05 的 `sha256Tag` 取值格式一致。 */
export function sha256Tag(text: string): string {
  return sha256BytesTag(utf8Bytes(text))
}

/**
 * 与 05（交换校验）公共面 `packages/io/src/util/sha256.ts` 的**同名别名**：
 * `sha256Digest(text) ≡ sha256Tag(text) ≡ 'sha256:' + sha256Hex(text)`。
 *
 * 保留两个名字是刻意的：几何侧内部一直用 `sha256Tag`（与 02 报告的措辞一致），
 * 而跨包集成统一用 `sha256Digest` 就能和 05 一一对上，调用方不必做名字映射。
 * 按 05 的口径：`sha256Hex`/`sha256Bytes` **无前缀**，前缀只由 `sha256Digest`/`sha256Tag` 加。
 */
export function sha256Digest(text: string): string {
  return sha256Tag(text)
}

/** 校验"是否是合法的 `sha256:<64 位小写 hex>`"，避免 contentHash 格式在两包之间漂移。 */
export function isSha256Digest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value)
}

/**
 * 几何缓存键（01 D15：`paramsHash` 不落盘，只是运行时派生缓存键）。
 * 显式包含 `type / templateId / generatorVersion / params` 四项，任一变化即失效。
 */
export function paramsHash(input: {
  type: string
  templateId: string
  generatorVersion: string
  params: Record<string, unknown>
}): string {
  return sha256Tag(
    stableStringify({
      type: input.type,
      templateId: input.templateId,
      generatorVersion: input.generatorVersion,
      params: input.params
    })
  )
}
