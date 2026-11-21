/**
 * 极简 ZIP 读写（**store 方式、零依赖、可确定性复现**）。
 *
 * 为什么自己写而不是引 `fflate`：`fflate` 不在 06 §2.5 的运行时依赖白名单内，
 * 引它要走 L1 变更审批 + 许可清单更新；而项目包只需要"多文件装进一个容器 + 逐文件哈希"，
 * store 方式（不压缩）已经满足，且 CRC32/EOCD 各几十行，可单测、可逐字节复现（DT4）。
 *
 * 安全要求（05 §5.7 B / CHK-FILE-04，AC-08/AC-09）——**解包侧全部强制**：
 * - 拒绝绝对路径、`..`、反斜杠、盘符、NUL；
 * - 拒绝符号链接与目录条目之外的特殊类型；
 * - 限制单项体积（默认 50 MB）与总解压体积（默认 1 GB）；
 * - 拒绝不支持的压缩方法（含 deflate：本项目**从不**写出 deflate，读到即报错并说明）；
 * - 校验 CRC32（截断/篡改的包必须报错，不能"能读出来就算过"）。
 */

import {
  concatBytes,
  readCString,
  readUint16LE,
  readUint32LE,
  utf8Encode,
  writeUint16LE,
  writeUint32LE
} from './bytes'

// ───────────── CRC32 ─────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = ((crc >>> 8) ^ (CRC_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ───────────── 写入 ─────────────

export interface ZipEntryInput {
  /** 包内相对路径（POSIX 分隔符，不允许 `..` / 绝对路径） */
  path: string;
  data: Uint8Array | string;
}

export interface ZipWriteOptions {
  /** DOS 时间戳；默认固定 1980-01-01 00:00，保证同输入同字节（DT4） */
  dosTime?: number;
  dosDate?: number;
}

/** 固定 1980-01-01 00:00:00 的 DOS 时间/日期（ZIP 纪元下界） */
const DEFAULT_DOS_TIME = 0;
const DEFAULT_DOS_DATE = (0 << 9) | (1 << 5) | 1;

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;

export function isSafeZipEntryPath(path: string): boolean {
  if (path.length === 0 || path.length > 255) return false;
  if (path.startsWith('/') || path.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  if (path.includes('\\')) return false;
  if (path.includes('\0')) return false;
  if (path.endsWith('/')) return false; // 本项目不写目录条目，读到时按"不支持"处理
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return false;
  }
  return true;
}

export function writeZip(entries: readonly ZipEntryInput[], options: ZipWriteOptions = {}): Uint8Array {
  const dosTime = options.dosTime ?? DEFAULT_DOS_TIME;
  const dosDate = options.dosDate ?? DEFAULT_DOS_DATE;

  const seen = new Set<string>();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    if (!isSafeZipEntryPath(entry.path)) {
      throw new Error(`E_ZIP_UNSAFE_PATH: 非法的包内路径 ${JSON.stringify(entry.path)}`);
    }
    if (seen.has(entry.path)) {
      throw new Error(`E_ZIP_DUPLICATE_ENTRY: 包内路径重复 ${entry.path}`);
    }
    seen.add(entry.path);

    const data = typeof entry.data === 'string' ? utf8Encode(entry.data) : entry.data;
    const nameBytes = utf8Encode(entry.path);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    writeUint32LE(local, 0, ZIP_LOCAL_SIG);
    writeUint16LE(local, 4, 20); // version needed: 2.0
    writeUint16LE(local, 6, 0); // flags：不带 UTF-8 标志位，路径用 ASCII 安全字符
    writeUint16LE(local, 8, 0); // method: store
    writeUint16LE(local, 10, dosTime);
    writeUint16LE(local, 12, dosDate);
    writeUint32LE(local, 14, crc);
    writeUint32LE(local, 18, data.length);
    writeUint32LE(local, 22, data.length);
    writeUint16LE(local, 26, nameBytes.length);
    writeUint16LE(local, 28, 0); // extra length
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    writeUint32LE(central, 0, ZIP_CENTRAL_SIG);
    writeUint16LE(central, 4, 20); // version made by（MS-DOS 主机，避免 unix 权限位/符号链接歧义）
    writeUint16LE(central, 6, 20);
    writeUint16LE(central, 8, 0);
    writeUint16LE(central, 10, 0);
    writeUint16LE(central, 12, dosTime);
    writeUint16LE(central, 14, dosDate);
    writeUint32LE(central, 16, crc);
    writeUint32LE(central, 20, data.length);
    writeUint32LE(central, 24, data.length);
    writeUint16LE(central, 28, nameBytes.length);
    writeUint16LE(central, 30, 0); // extra
    writeUint16LE(central, 32, 0); // comment
    writeUint16LE(central, 34, 0); // disk start
    writeUint16LE(central, 36, 0); // internal attrs
    writeUint32LE(central, 38, 0); // external attrs：**不写 unix 模式位**，符号链接无从表达
    writeUint32LE(central, 42, offset);
    central.set(nameBytes, 46);

    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }

  const localBytes = concatBytes(locals);
  const centralBytes = concatBytes(centrals);
  const eocd = new Uint8Array(22);
  writeUint32LE(eocd, 0, ZIP_EOCD_SIG);
  writeUint16LE(eocd, 4, 0);
  writeUint16LE(eocd, 6, 0);
  writeUint16LE(eocd, 8, entries.length);
  writeUint16LE(eocd, 10, entries.length);
  writeUint32LE(eocd, 12, centralBytes.length);
  writeUint32LE(eocd, 16, localBytes.length);
  writeUint16LE(eocd, 20, 0);

  return concatBytes([localBytes, centralBytes, eocd]);
}

// ───────────── 读取 ─────────────

export interface ZipReadLimits {
  /** 单项解压后上限（05：50 MB） */
  maxEntryBytes: number;
  /** 总解压后上限（05：1 GB） */
  maxTotalBytes: number;
  maxEntries: number;
}

export const DEFAULT_ZIP_LIMITS: ZipReadLimits = {
  maxEntryBytes: 50 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxEntries: 512
};

export interface ZipEntry {
  path: string;
  data: Uint8Array;
  crc32: number;
}

export interface ZipReadIssue {
  code: 'E_ZIP_TRUNCATED' | 'E_ZIP_UNSAFE_PATH' | 'E_ZIP_UNSUPPORTED' | 'E_ZIP_LIMIT' | 'E_ZIP_CRC' | 'E_ZIP_DUPLICATE_ENTRY';
  message: string;
  path?: string;
}

export type ZipReadResult =
  | { ok: true; entries: ZipEntry[]; issues: ZipReadIssue[] }
  | { ok: false; entries: []; issues: ZipReadIssue[] };

export const ZIP_LIMIT_ERROR = 'E_ZIP_LIMIT';

/** 找到 EOCD（末尾可能带注释，最多 64 KB）。 */
function findEocd(bytes: Uint8Array): number {
  const minAt = Math.max(0, bytes.length - 22 - 0xffff);
  for (let at = bytes.length - 22; at >= minAt; at -= 1) {
    if (readUint32LE(bytes, at) === ZIP_EOCD_SIG) return at;
  }
  return -1;
}

/**
 * 解析 ZIP。**任何可疑输入都进 issues 而不是抛异常**：调用方（主进程）要把
 * `E_ZIP_LIMIT` / `CHK-FILE-04` 变成可读错误码返回给用户（AC-08/AC-09）。
 */
export function readZip(
  bytes: Uint8Array,
  limits: ZipReadLimits = DEFAULT_ZIP_LIMITS
): ZipReadResult {
  const issues: ZipReadIssue[] = [];
  const eocdAt = findEocd(bytes);
  if (eocdAt < 0) {
    return {
      ok: false,
      entries: [],
      issues: [{ code: 'E_ZIP_TRUNCATED', message: '找不到 ZIP 目录尾记录（EOCD），文件可能被截断或不是 ZIP' }]
    };
  }

  const entryCount = readUint16LE(bytes, eocdAt + 10);
  const centralSize = readUint32LE(bytes, eocdAt + 12);
  const centralOffset = readUint32LE(bytes, eocdAt + 16);

  if (entryCount > limits.maxEntries) {
    return {
      ok: false,
      entries: [],
      issues: [
        {
          code: 'E_ZIP_LIMIT',
          message: `包内条目数 ${entryCount} 超过上限 ${limits.maxEntries}（防压缩炸弹）`
        }
      ]
    };
  }
  if (centralOffset + centralSize > bytes.length) {
    return {
      ok: false,
      entries: [],
      issues: [{ code: 'E_ZIP_TRUNCATED', message: '中央目录越界，包已损坏' }]
    };
  }

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let cursor = centralOffset;
  let totalBytes = 0;

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > bytes.length || readUint32LE(bytes, cursor) !== ZIP_CENTRAL_SIG) {
      return {
        ok: false,
        entries: [],
        issues: [{ code: 'E_ZIP_TRUNCATED', message: `第 ${index + 1} 条中央目录记录损坏` }]
      };
    }
    const flags = readUint16LE(bytes, cursor + 8);
    const method = readUint16LE(bytes, cursor + 10);
    const crc = readUint32LE(bytes, cursor + 16);
    const compSize = readUint32LE(bytes, cursor + 20);
    const uncompSize = readUint32LE(bytes, cursor + 24);
    const nameLen = readUint16LE(bytes, cursor + 28);
    const extraLen = readUint16LE(bytes, cursor + 30);
    const commentLen = readUint16LE(bytes, cursor + 32);
    const externalAttrs = readUint32LE(bytes, cursor + 38);
    const localOffset = readUint32LE(bytes, cursor + 42);
    const name = readCString(bytes, cursor + 46, nameLen);

    cursor += 46 + nameLen + extraLen + commentLen;

    if ((flags & 0x1) !== 0) {
      issues.push({
        code: 'E_ZIP_UNSUPPORTED',
        message: '不支持加密的 ZIP 条目',
        path: name
      });
      continue;
    }
    if (method !== 0) {
      issues.push({
        code: 'E_ZIP_UNSUPPORTED',
        message: `不支持的压缩方法 ${method}（本项目只写 store 方式；请用本应用重新导出项目包）`,
        path: name
      });
      continue;
    }
    // 符号链接（unix 模式位 0xA000）：直接拒绝（05 §5.7 B）
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    if ((unixMode & 0xf000) === 0xa000) {
      issues.push({ code: 'E_ZIP_UNSAFE_PATH', message: '包内含符号链接条目，已拒绝', path: name });
      continue;
    }
    if (!isSafeZipEntryPath(name)) {
      issues.push({
        code: 'E_ZIP_UNSAFE_PATH',
        message: `包内路径不安全（绝对路径 / .. / 反斜杠 / 空段），已拒绝：${JSON.stringify(name)}`,
        path: name
      });
      continue;
    }
    if (seen.has(name)) {
      issues.push({ code: 'E_ZIP_DUPLICATE_ENTRY', message: `包内路径重复：${name}`, path: name });
      continue;
    }
    seen.add(name);

    if (uncompSize > limits.maxEntryBytes) {
      return {
        ok: false,
        entries: [],
        issues: [
          { code: 'E_ZIP_LIMIT', message: `条目 ${name} 解压后 ${uncompSize} 字节，超过单项上限 ${limits.maxEntryBytes}`, path: name }
        ]
      };
    }
    totalBytes += uncompSize;
    if (totalBytes > limits.maxTotalBytes) {
      return {
        ok: false,
        entries: [],
        issues: [
          {
            code: 'E_ZIP_LIMIT',
            message: `解压总量超过上限 ${limits.maxTotalBytes} 字节（防压缩炸弹）`,
            path: name
          }
        ]
      };
    }

    if (localOffset + 30 > bytes.length || readUint32LE(bytes, localOffset) !== ZIP_LOCAL_SIG) {
      issues.push({ code: 'E_ZIP_TRUNCATED', message: `条目 ${name} 的本地头损坏`, path: name });
      continue;
    }
    const localNameLen = readUint16LE(bytes, localOffset + 26);
    const localExtraLen = readUint16LE(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) {
      issues.push({ code: 'E_ZIP_TRUNCATED', message: `条目 ${name} 的数据越界（包被截断）`, path: name });
      continue;
    }
    const data = bytes.subarray(dataStart, dataEnd);
    const actualCrc = crc32(data);
    if (actualCrc !== crc) {
      issues.push({
        code: 'E_ZIP_CRC',
        message: `条目 ${name} 的 CRC32 校验失败（期望 ${crc.toString(16)}，实际 ${actualCrc.toString(16)}）`,
        path: name
      });
      continue;
    }
    entries.push({ path: name, data, crc32: crc });
  }

  // 除"重复条目"（已知，但包仍可读）外，任何问题都让整包判失败：
  // 读不出某一条 = 包不完整（05 §5.7 B 要求包形态可判定）
  const fatal = issues.some((issue) => issue.code !== 'E_ZIP_DUPLICATE_ENTRY');
  if (fatal) return { ok: false, entries: [], issues };
  return { ok: true, entries, issues };
}

/** 判断字节是否以 ZIP 魔数开头（项目包嗅探的第一步）。 */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && readUint32LE(bytes, 0) === ZIP_LOCAL_SIG;
}

/** 目录项辅助：把一组 `path → bytes` 转成写入用的条目数组（路径已排序，保证确定性）。 */
export function sortedZipEntries(files: Record<string, Uint8Array | string>): ZipEntryInput[] {
  return Object.keys(files)
    .sort()
    .map((path) => ({ path, data: files[path] as Uint8Array | string }));
}
