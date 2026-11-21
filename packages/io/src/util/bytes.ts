/**
 * 字节工具（纯 TS，**不用 `Buffer` / `TextEncoder`**）。
 *
 * 内核要同时跑在纯 `node`（L1b）、Electron 主进程与渲染进程：`Buffer` 只在 Node 侧存在，
 * `TextEncoder` 在旧版 happy-dom/受限环境里不一定可用，因此这里给一份可控实现。
 */

/**
 * UTF-8 编码（**输出与 WHATWG `TextEncoder` / Node `Buffer.from(str,'utf8')` 逐字节一致**）。
 *
 * 关键点：**落单代理项**（lone surrogate，如 `'\ud800'`、`'\udc00'`）一律替换为 U+FFFD（`EF BF BD`）。
 * 若按 CESU-8 把代理项当普通码点编成 3 字节（`ED A0 80`），同一字符串在不同实现里会得到不同字节，
 * 两包的 sha256 就会对不上——部件几何 2026 实测发现的分歧，现已双向对齐。
 */
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
        i += 1
      } else {
        code = 0xfffd // 高代理项后面没有低代理项 → U+FFFD
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd // 落单的低代理项 → U+FFFD
    }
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
  return new Uint8Array(out)
}

/** UTF-8 解码（非法序列按替换字符处理，绝不抛异常）。 */
export function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] as number;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if (b0 >= 0xc0 && b0 < 0xe0) {
      const b1 = bytes[i + 1] ?? 0;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if (b0 >= 0xe0 && b0 < 0xf0) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    } else if (b0 >= 0xf0) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      const b3 = bytes[i + 3] ?? 0;
      const code = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const astral = code - 0x10000;
      if (astral >= 0 && astral <= 0xfffff) {
        out += String.fromCharCode(0xd800 + (astral >> 10), 0xdc00 + (astral & 0x3ff));
      }
      i += 4;
    } else {
      out += '\uFFFD';
      i += 1;
    }
  }
  return out;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

export function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] as number) |
      ((bytes[offset + 1] as number) << 8) |
      ((bytes[offset + 2] as number) << 16) |
      ((bytes[offset + 3] as number) << 24)) >>>
    0
  );
}

export function readUint16LE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] as number) | ((bytes[offset + 1] as number) << 8)) >>> 0;
}

export function writeUint32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

export function writeUint16LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

export function readFloat32LE(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
  return view.getFloat32(0, true);
}

export function readFloat64LE(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
  return view.getFloat64(0, true);
}

/** ASCII/UTF-8 头部比较（STL/GLB/STEP 嗅探用）。 */
export function startsWithBytes(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if ((bytes[i] as number) !== (prefix.charCodeAt(i) & 0xff)) return false;
  }
  return true;
}

/** 以 `0x00` 结尾的定长字符串（STL 头、ZIP 文件名）。 */
export function readCString(bytes: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const limit = Math.min(offset + length, bytes.length);
  while (end < limit && bytes[end] !== 0) end += 1;
  return utf8Decode(bytes.subarray(offset, end));
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * base64 编解码：仅用于"小载荷走 JSON 通道"（preview.png、ui.json 之类）。
 * 大文件一律走 Uint8Array / ArrayBuffer，**不做 base64**（体积膨胀 33%，05 §4.2 已排除）。
 */
export function base64Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] as number;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : BASE64_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : BASE64_ALPHABET[b2 & 0x3f];
  }
  return out;
}

export function base64Decode(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i] ?? 'A');
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c2 = BASE64_ALPHABET.indexOf(clean[i + 2] ?? 'A');
    const c3 = BASE64_ALPHABET.indexOf(clean[i + 3] ?? 'A');
    out.push((c0 << 2) | (c1 >> 4));
    if (clean[i + 2] !== '=' && c2 >= 0) out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    if (clean[i + 3] !== '=' && c3 >= 0) out.push(((c2 & 0x03) << 6) | c3);
  }
  return new Uint8Array(out);
}
