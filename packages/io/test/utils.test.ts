/**
 * 纯工具层用例（L1）：sha256 / 确定性 JSON / ZIP 容器。
 *
 * 这些是"全部哈希与包完整性"的地基：一旦 sha256 或 CRC32 写错，
 * 项目包、导出清单、黄金指纹会**同时**失效，而且症状看起来像"文件被改了"。
 */

import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  crc32,
  normalizeForDiffText,
  readZip,
  sha256Hex,
  stableJsonText,
  utf8Decode,
  utf8Encode,
  writeZip,
  ZIP_LIMIT_ERROR
} from '../src/index'

/**
 * UTF-8 字节**手工写死**（不调用被测的 `utf8Encode`，否则等于用实现验实现）：
 * - `快 FastLDA`：'快'=U+5FEB → `E5 BF AB`，其余为 ASCII
 * - `🛩`=U+1F6E9 → `F0 9F 9B A9`（四字节 + 代理对路径）
 */
const QUICK_FASTLDA_UTF8 = new Uint8Array([
  0xe5, 0xbf, 0xab, 0x20, 0x46, 0x61, 0x73, 0x74, 0x4c, 0x44, 0x41
])
const AIRCRAFT_UTF8 = new Uint8Array([0xf0, 0x9f, 0x9b, 0xa9])

describe('sha256（纯 TS 实现）', () => {
  it('FIPS 180-2 / RFC 6234 标准向量全对', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    )
  })

  it('多块填充边界（55/56/64 字节）逐字节正确', () => {
    // 55 字节落在"刚好还要再加一个填充块"的临界点，56 字节需要额外一块——最常见的实现错误
    const hash55 = sha256Hex('a'.repeat(55))
    const hash56 = sha256Hex('a'.repeat(56))
    const hash64 = sha256Hex('a'.repeat(64))
    expect(hash55).toHaveLength(64)
    expect(new Set([hash55, hash56, hash64]).size).toBe(3)
    // 1,000,000 个 'a' 的公开向量（多块 + 长度字段跨 32 位边界）
    expect(sha256Hex('a'.repeat(1_000_000))).toBe(
      'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'
    )
  })

  it('落单代理项替换为 U+FFFD（与 TextEncoder / Buffer 逐字节一致）', () => {
    // 与部件几何对齐后的约定：落单代理项不得按 CESU-8 编成 ED A0 80，而是 U+FFFD = EF BF BD
    expect(utf8Encode('\ud800')).toEqual(new Uint8Array([0xef, 0xbf, 0xbd]))
    expect(utf8Encode('\udc00')).toEqual(new Uint8Array([0xef, 0xbf, 0xbd]))
    expect(utf8Encode('a\ud800b')).toEqual(new Uint8Array([0x61, 0xef, 0xbf, 0xbd, 0x62]))
    // 有效代理对不受影响
    expect(utf8Encode('🛩')).toEqual(AIRCRAFT_UTF8)
    // 因此两包对同一字符串的哈希必然一致
    expect(sha256Hex(utf8Encode('\ud800'))).toBe(sha256Hex('\ufffd'))
  })

  it('对 Uint8Array 与字符串口径一致（手工 UTF-8 字节，不使用被测的编码器）', () => {
    expect(sha256Hex(QUICK_FASTLDA_UTF8)).toBe(sha256Hex('快 FastLDA'))
    // 四字节 / 代理对路径：'🛩' = U+1F6E9
    expect(sha256Hex(AIRCRAFT_UTF8)).toBe(sha256Hex('🛩'))
    // 解码侧同样要还原（BOM 之外的多字节与代理对都不得丢字符）
    expect(utf8Decode(QUICK_FASTLDA_UTF8)).toBe('快 FastLDA')
    expect(utf8Decode(AIRCRAFT_UTF8)).toBe('🛩')
    // 反例：按 UTF-16 码元截断的错误实现（'快'→0xEB）必须得到不同字节串
    const truncated = new Uint8Array([0xeb, 0x20, 0x46, 0x61, 0x73, 0x74, 0x4c, 0x44, 0x41])
    expect(QUICK_FASTLDA_UTF8).not.toEqual(truncated)
    expect(sha256Hex(QUICK_FASTLDA_UTF8)).not.toBe(sha256Hex(truncated))
  })
})

describe('确定性 JSON', () => {
  it('键顺序不影响输出（键名排序）', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }))
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })

  it('数组顺序保持不变（不做重排）', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]')
  })

  it('浮点尾巴被量化掉（0.1+0.2 → 0.3）', () => {
    expect(canonicalJson({ v: 0.1 + 0.2 })).toBe('{"v":0.3}')
    expect(canonicalJson({ v: 1.0000000000004 })).toBe('{"v":1}')
  })

  it('非有限数直接报错（不允许 NaN 悄悄变成 null）', () => {
    expect(() => canonicalJson({ v: Number.NaN })).toThrow(TypeError)
    expect(() => canonicalJson({ v: Infinity })).toThrow(TypeError)
  })

  it('可读序列化以换行结尾且缩进 2 空格', () => {
    const text = stableJsonText({ b: 1, a: [1, 2] })
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain('\n  "a": [')
  })

  it('normalizeForDiff 剔除易变字段（appVersion / createdAtMs）', () => {
    const a = normalizeForDiffText({ meta: { name: 'x', appVersion: '1.0.0', createdAtMs: 1 }, n: 1 })
    const b = normalizeForDiffText({ meta: { name: 'x', appVersion: '9.9.9', createdAtMs: 2 }, n: 1 })
    expect(a).toBe(b)
  })
})

describe('ZIP 容器（store 方式）', () => {
  const entries = [
    { path: 'design.json', data: '{"schema":"fastlda.design/v1"}' },
    { path: 'assets/a.bin', data: new Uint8Array([1, 2, 3, 4, 5]) },
    { path: 'meta.json', data: '{"ok":true}' }
  ]

  it('写入后可完整读回，且 CRC32 自洽', () => {
    const zip = writeZip(entries)
    const read = readZip(zip)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.entries.map((entry) => entry.path)).toEqual(['design.json', 'assets/a.bin', 'meta.json'])
    const text = new TextDecoder().decode(read.entries[0]?.data)
    expect(text).toBe('{"schema":"fastlda.design/v1"}')
    expect(crc32(new TextEncoder().encode('abc'))).toBe(0x352441c2)
  })

  it('同一输入产生逐字节相同的包（DT4 确定性）', () => {
    const a = writeZip(entries)
    const b = writeZip(entries)
    expect(a).toEqual(b)
  })

  it('拒绝写入不安全路径（绝对路径 / .. / 反斜杠）', () => {
    expect(() => writeZip([{ path: '../evil.txt', data: 'x' }])).toThrow(/E_ZIP_UNSAFE_PATH/)
    expect(() => writeZip([{ path: '/abs.txt', data: 'x' }])).toThrow(/E_ZIP_UNSAFE_PATH/)
    expect(() => writeZip([{ path: 'a\\b.txt', data: 'x' }])).toThrow(/E_ZIP_UNSAFE_PATH/)
    expect(() => writeZip([{ path: 'C:/x.txt', data: 'x' }])).toThrow(/E_ZIP_UNSAFE_PATH/)
  })

  /** 读取中央目录起点（EOCD 无注释时固定位于末尾 22 字节） */
  function centralOffsetOf(zip: Uint8Array): number {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    return view.getUint32(zip.byteLength - 22 + 16, true)
  }

  it('解包侧拦住 zip-slip（中央目录条目名被篡改成 ../evil.txt）', () => {
    const zip = writeZip([{ path: 'assetsx.bin', data: 'hello' }])
    const patched = new Uint8Array(zip)
    const evil = '../evil.txt'
    const nameAt = centralOffsetOf(patched) + 46
    for (let i = 0; i < evil.length; i += 1) patched[nameAt + i] = evil.charCodeAt(i)
    const read = readZip(patched)
    expect(read.ok).toBe(false)
    expect(read.issues.some((issue) => issue.code === 'E_ZIP_UNSAFE_PATH')).toBe(true)
  })

  it('CRC 不符判失败（篡改内容）', () => {
    const zip = writeZip([{ path: 'a.bin', data: new Uint8Array([9, 9, 9]) }])
    const patched = new Uint8Array(zip)
    // 本地头 30 字节 + 文件名 5 字节后是数据
    patched[30 + 5] = 0x42
    const read = readZip(patched)
    expect(read.ok).toBe(false)
    expect(read.issues.some((issue) => issue.code === 'E_ZIP_CRC')).toBe(true)
  })

  it('截断的包判失败（不是 ZIP）', () => {
    const zip = writeZip(entries)
    const read = readZip(zip.subarray(0, 20))
    expect(read.ok).toBe(false)
    expect(read.issues[0]?.code).toBe('E_ZIP_TRUNCATED')
  })

  it('条目数/体积上限生效（防压缩炸弹）', () => {
    const zip = writeZip(entries)
    const read = readZip(zip, { maxEntries: 1, maxEntryBytes: 1024, maxTotalBytes: 4096 })
    expect(read.ok).toBe(false)
    expect(read.issues[0]?.code).toBe(ZIP_LIMIT_ERROR)
  })

  it('不支持的压缩方法判失败（不静默跳过）', () => {
    const zip = writeZip([{ path: 'a.bin', data: 'x' }])
    const patched = new Uint8Array(zip)
    patched[centralOffsetOf(patched) + 10] = 8 // 中央目录 method 字段 = deflate
    const read = readZip(patched)
    expect(read.ok).toBe(false)
    expect(read.issues.some((issue) => issue.code === 'E_ZIP_UNSUPPORTED')).toBe(true)
  })
})
