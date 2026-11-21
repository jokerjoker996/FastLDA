/**
 * 纯 TypeScript SHA-256（**零依赖、零 I/O**：06 §4.1 R-A/R-B）。
 *
 * 为什么不用 `node:crypto`：`packages/io` 是内核包，必须在纯 `node`
 * （`tests/kernel-node/run.mjs`）与渲染进程里都能跑；一旦 import `node:crypto`，
 * 浏览器侧就不可用，且内核纯度脚本会直接判失败。sha256 只有几十行，
 * 比引依赖（以及随之而来的 `engines` / 许可审批）成本低得多。
 *
 * 正确性锚点：`test/sha256.test.ts` 使用 FIPS 180-2 / RFC 6234 的标准向量，
 * 以及 55/56/64 字节这三个**填充边界**（最容易写错的分支）。
 */

import { utf8Encode } from './bytes'

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const HEX = '0123456789abcdef';

function rotr(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/** 计算 sha256 摘要（32 字节）。 */
export function sha256Bytes(input: Uint8Array): Uint8Array {
  const bitLength = input.length * 8;
  // 填充：0x80 + 若干 0 + 64 位大端长度，总长补齐到 64 的整数倍
  const paddedLength = (((input.length + 8) >>> 6) + 1) << 6;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(input);
  buffer[input.length] = 0x80;
  // 长度高 32 位（消息长度 > 512 MB 时才非零，这里仍然写全，避免"罕见路径不测"）
  buffer[paddedLength - 8] = (bitLength / 0x100000000) >>> 24;
  buffer[paddedLength - 7] = (bitLength / 0x100000000) >>> 16;
  buffer[paddedLength - 6] = (bitLength / 0x100000000) >>> 8;
  buffer[paddedLength - 5] = (bitLength / 0x100000000) >>> 0;
  buffer[paddedLength - 4] = bitLength >>> 24;
  buffer[paddedLength - 3] = bitLength >>> 16;
  buffer[paddedLength - 2] = bitLength >>> 8;
  buffer[paddedLength - 1] = bitLength;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] =
        (((buffer[j] as number) << 24) |
          ((buffer[j + 1] as number) << 16) |
          ((buffer[j + 2] as number) << 8) |
          (buffer[j + 3] as number)) >>>
        0;
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] as number;
      const w2 = w[i - 2] as number;
      const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
      w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + (K[i] as number) + (w[i] as number)) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i += 1) {
    const word = words[i] as number;
    out[i * 4] = word >>> 24;
    out[i * 4 + 1] = word >>> 16;
    out[i * 4 + 2] = word >>> 8;
    out[i * 4 + 3] = word;
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += HEX[(bytes[i] as number) >>> 4] + HEX[(bytes[i] as number) & 0x0f];
  }
  return out;
}

/** `sha256:<hex>` 形式（与 01/05 的 `contentHash` / `docHash` 字段口径一致）。 */
export function sha256Digest(data: Uint8Array | string): string {
  return `sha256:${toHex(sha256Bytes(typeof data === 'string' ? utf8Encode(data) : data))}`;
}

export function sha256Hex(data: Uint8Array | string): string {
  return toHex(sha256Bytes(typeof data === 'string' ? utf8Encode(data) : data));
}

/** 逐段哈希（等价于把各段拼接后一次哈希）；用于"边写边算摘要"。 */
export function sha256HexOfParts(parts: readonly (Uint8Array | string)[]): string {
  let total = 0;
  const encoded = parts.map((part) => {
    const bytes = typeof part === 'string' ? utf8Encode(part) : part;
    total += bytes.length;
    return bytes;
  });
  const merged = new Uint8Array(total);
  let at = 0;
  for (const bytes of encoded) {
    merged.set(bytes, at);
    at += bytes.length;
  }
  return toHex(sha256Bytes(merged));
}

/** 校验 `sha256:<hex>` / `<hex>` 字符串形态（报告与清单里的哈希一律走它）。 */
export function isSha256Digest(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const hex = value.startsWith('sha256:') ? value.slice(7) : value;
  return /^[0-9a-f]{64}$/.test(hex);
}
