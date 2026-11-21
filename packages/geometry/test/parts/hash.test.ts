/**
 * 哈希口径用例（交换校验 2026-11-20 提出的一致性要求）。
 *
 * 两包各有一份**纯 TS 的 SHA-256**（我这份在 `src/shared/hash.ts`，05 的在 `packages/io/src/hash.ts`）。
 * 两包口径不一致的后果不是"报个错"：资产 `contentHash`、项目包清单、golden 指纹会**同时**失效，
 * 而症状看起来像"文件被改了"。所以这里用三种**程序可判定**的手段把它钉死：
 *
 * 1. **公开测试向量**：与 05 的 `test/utils.test.ts` 使用**同一批** FIPS 180-2 向量（含 56 字节的
 *    补齐边界）。两份实现只要各自通过同一批向量，就都是标准 SHA-256，输出必然一致。
 * 2. **字节级入口等式**：`sha256Bytes(utf8Bytes(x)) === sha256Hex(x)`，保证新旧入口同源。
 * 3. **与 `TextEncoder` 逐字节一致**：05 的 `utf8Encode` 用 `TextEncoder`，我的是手写 UTF-8。
 *    这里对**每个样例**断言 `utf8Bytes(x)` 与 `TextEncoder.encode(x)` 的字节完全相同——
 *    落单代理项（lone surrogate）就是这条断言抓出来的真实分歧点。
 *
 * 说明：`TextEncoder` 不在 ES2022 的 lib 里（本包 `"types": []`、`lib: ["ES2022"]`），
 * 因此按 05 的写法从 `globalThis` 上取，避免为了一个测试引入 DOM lib 或 @types/node。
 */

import { describe, expect, it } from 'vitest'
import {
  paramsHash,
  sha256Bytes,
  sha256BytesTag,
  sha256Hex,
  sha256Tag,
  stableStringify,
  toByteArray,
  utf8Bytes,
  sha256Digest,
  isSha256Digest
} from '../../src/shared/hash.js'

interface TextEncoderLike {
  encode(input: string): Uint8Array
}

function makeEncoder(): TextEncoderLike {
  const holder = globalThis as { TextEncoder?: new () => TextEncoderLike }
  if (!holder.TextEncoder) {
    // 不静默跳过：拿不到 TextEncoder 就无法证明与 05 的字节级一致，必须显式失败。
    throw new Error('运行环境缺少 TextEncoder：无法校验与 05 的 UTF-8 口径一致性')
  }
  return new holder.TextEncoder()
}

/** 补齐边界样例：55/56/63/64 是 SHA-256 最经典的四个出错长度（0x80 + 长度域是否跨块）。 */
const PADDING_BOUNDARY_LENGTHS = [0, 1, 55, 56, 63, 64, 119, 120, 127, 128]

const SAMPLES: string[] = [
  '',
  'abc',
  // FIPS 180-2 第三个向量：恰好 56 字节，强制再开一个分块
  'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
  '旋翼 🚁 Ø800 涵道',
  '\u0000\u0001\u007f',
  // 落单代理项：TextEncoder 编成 U+FFFD（EF BF BD），CESU-8 会编成 3 字节代理形式
  '\ud800',
  '\udc00',
  'a\ud800b',
  '\ud83d',
  ...PADDING_BOUNDARY_LENGTHS.map((n) => 'a'.repeat(n))
]

describe('SHA-256 公开向量（与 05 使用同一批）', () => {
  it('空串 / abc / 56 字节 FIPS 向量', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    )
  })

  it('输出恒为 64 位小写 hex，无前缀', () => {
    for (const sample of SAMPLES) {
      const hex = sha256Hex(sample)
      expect(hex).toMatch(/^[0-9a-f]{64}$/)
      expect(hex.startsWith('sha256:')).toBe(false)
    }
  })

  it('确定性：同输入同输出', () => {
    for (const sample of SAMPLES) {
      expect(sha256Hex(sample)).toBe(sha256Hex(sample))
    }
  })
})

describe('前缀口径：无前缀 hex + 调用方加前缀', () => {
  it('sha256Tag = "sha256:" + sha256Hex（与 05 的 sha256Tag 同形）', () => {
    for (const sample of SAMPLES) {
      expect(sha256Tag(sample)).toBe(`sha256:${sha256Hex(sample)}`)
      expect(sha256Tag(sample)).toMatch(/^sha256:[0-9a-f]{64}$/)
    }
  })

  it('字符串入口与字节入口同源', () => {
    for (const sample of SAMPLES) {
      expect(sha256Bytes(utf8Bytes(sample))).toBe(sha256Hex(sample))
      expect(sha256BytesTag(utf8Bytes(sample))).toBe(sha256Tag(sample))
    }
  })

  it('sha256Digest 与 05 公共面同名同值，isSha256Digest 只接受无前缀以外的前缀形式', () => {
    for (const sample of SAMPLES) {
      expect(sha256Digest(sample)).toBe(sha256Tag(sample))
      expect(sha256Digest(sample)).toBe(`sha256:${sha256Hex(sample)}`)
      expect(isSha256Digest(sha256Digest(sample))).toBe(true)
    }
    // 裸 hex、大写 hex、长度不对都必须是 false —— 格式漂移要在调用方入口就被挡住
    expect(isSha256Digest(sha256Hex('abc'))).toBe(false)
    expect(isSha256Digest(`sha256:${sha256Hex('abc').toUpperCase()}`)).toBe(false)
    expect(isSha256Digest('sha256:abc')).toBe(false)
    expect(isSha256Digest(undefined)).toBe(false)
  })
})

describe('与 05 的 UTF-8 口径逐字节一致（TextEncoder）', () => {
  it('utf8Bytes(x) 与 TextEncoder.encode(x) 字节完全相同', () => {
    const encoder = makeEncoder()
    for (const sample of SAMPLES) {
      const mine = utf8Bytes(sample)
      const reference = Array.from(encoder.encode(sample))
      expect(mine).toEqual(reference)
    }
  })

  it('因此 sha256Bytes(TextEncoder 字节) === sha256Hex(字符串)', () => {
    const encoder = makeEncoder()
    for (const sample of SAMPLES) {
      expect(sha256Bytes(encoder.encode(sample))).toBe(sha256Hex(sample))
    }
  })

  it('落单代理项按 U+FFFD 编码，而不是 CESU-8 代理形式', () => {
    // U+FFFD 的 UTF-8 是 EF BF BD；CESU-8 的 \ud800 会是 ED A0 80。
    expect(utf8Bytes('\ud800')).toEqual([0xef, 0xbf, 0xbd])
    expect(utf8Bytes('\udc00')).toEqual([0xef, 0xbf, 0xbd])
    expect(utf8Bytes('a\ud800b')).toEqual([0x61, 0xef, 0xbf, 0xbd, 0x62])
    // 合法代理对（U+1F681 🚁）仍是 4 字节 F0 9F 9A 81，不受影响
    expect(utf8Bytes('\ud83d\ude81')).toEqual([0xf0, 0x9f, 0x9a, 0x81])
  })

  it('因此落单代理项与 U+FFFD 同哈希（与 05 的用例一一对应）', () => {
    expect(sha256Hex('\ud800')).toBe(sha256Hex('\ufffd'))
    expect(sha256Hex('\udc00')).toBe(sha256Hex('\ufffd'))
    expect(sha256Hex('a\ud800b')).toBe(sha256Hex('a\ufffdb'))
  })

  it('UTF-8 编码后的字节长度符合规范（中文 3 字节 / emoji 4 字节 / Ø 2 字节）', () => {
    expect(utf8Bytes('旋').length).toBe(3)
    expect(utf8Bytes('🚁').length).toBe(4)
    // 'Ø' 是 U+00D8，落在 2 字节区间；再跟 3 个 ASCII 数字 → 2 + 3 = 5
    expect(utf8Bytes('Ø800').length).toBe(5)
  })
})

describe('字节入口（资产文件字节哈希用）', () => {
  it('接受 Uint8Array 与普通数组，结果一致', () => {
    const bytes = [0x61, 0x62, 0x63]
    expect(sha256Bytes(new Uint8Array(bytes))).toBe(sha256Hex('abc'))
    expect(sha256Bytes(bytes)).toBe(sha256Hex('abc'))
    expect(sha256BytesTag(new Uint8Array(bytes))).toBe(sha256Tag('abc'))
  })

  it('逐字节取低 8 位，非有限值按 0 处理（不产生 NaN 传播）', () => {
    expect(toByteArray([256 + 0x41, -1, Number.NaN])).toEqual([0x41, 0xff, 0])
  })

  it('空字节序列等于空串的哈希', () => {
    expect(sha256Bytes([])).toBe(sha256Hex(''))
  })
})

describe('确定性 JSON（缓存键的前置条件）', () => {
  it('键序不影响结果', () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe(stableStringify({ a: 2, b: 1 }))
  })

  it('undefined 被丢弃，NaN/Infinity 显式标记（不静默丢值）', () => {
    expect(stableStringify({ a: 1, b: undefined })).toBe('{"a":1}')
    expect(stableStringify(Number.NaN)).toBe('"__NaN__"')
    expect(stableStringify(Number.POSITIVE_INFINITY)).toBe('"__Infinity__"')
  })

  it('paramsHash 对四项输入任一变化都失效，同输入稳定', () => {
    const base = {
      type: 'rot',
      templateId: 'fastlda.rot.prop',
      generatorVersion: '1.0.0',
      params: { diameter: 800, bladeCount: 2 }
    }
    const hash = paramsHash(base)
    expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(paramsHash({ ...base })).toBe(hash)
    expect(paramsHash({ ...base, params: { diameter: 801, bladeCount: 2 } })).not.toBe(hash)
    expect(paramsHash({ ...base, generatorVersion: '1.0.1' })).not.toBe(hash)
    expect(paramsHash({ ...base, templateId: 'fastlda.rot.disk' })).not.toBe(hash)
    expect(paramsHash({ ...base, type: 'prop' })).not.toBe(hash)
  })
})
