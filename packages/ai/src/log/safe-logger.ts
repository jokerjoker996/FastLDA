/**
 * 安全日志器（04 §5.8）
 *
 * 三类字段的处置规则：
 * - **允许记录**：`providerId` / `model` / `baseUrl` 的 host / `requestId` / 耗时 / token 用量 /
 *   HTTP 状态码 / 错误码 / `revision` / `previewId` / 命令类型与目标件号 / 校验问题码；
 * - **不得记录**：请求与响应原文（含 system prompt 与设计全文）、图像 base64、密钥、
 *   用户文件绝对路径、子进程 `stderr` 原文；
 * - **必须脱敏**：`Authorization` / `api-key` / `x-auth-token` / `cookie` / `sk-…` / `Bearer …` / `AKIA…`。
 *
 * 本模块的做法是"白名单字段 + 兜底脱敏"：未在允许清单里的自由文本键（如 `text` / `body` /
 * `prompt` / `content` / `stderr` / `image`）一律**不写入**，而不是写完再替换。
 */

import { REDACTED, isSensitiveKey, redactForLog } from '../logging/redact';

export interface SafeLogRecord {
  event: string;
  timestampMs: number;
  [key: string]: unknown;
}

export interface SafeLogger {
  log(record: SafeLogRecord): void;
  /** 只读访问已写记录（测试用；生产实现在主进程写文件） */
  records(): readonly SafeLogRecord[];
}

/** 自由文本类键：这些键的值一律不落日志（原文泄漏面最大的就是它们）。 */
const DROPPED_TEXT_KEYS: readonly string[] = [
  'text',
  'body',
  'requestbody',
  'responsebody',
  'prompt',
  'content',
  'stderr',
  'stdout',
  'raw',
  'image',
  'imagebase64',
  'databse64',
  'dataurl',
  'messages',
  'systemprompt',
  'path',
  'filepath',
  'absolutepath',
];

/** 允许出现的键（结构性字段，值短且可解释）；其余键走"数值/布尔/短字符串"兜底。 */
function isDroppedTextKey(key: string): boolean {
  const lower = key.toLowerCase();
  return DROPPED_TEXT_KEYS.includes(lower);
}

export interface SafeLoggerOptions {
  sink?: (record: SafeLogRecord) => void;
  clock: { now(): number };
  /** 最多保留多少条（测试与内存实现用；生产实现自行落盘并按天轮转） */
  maxRecords?: number;
}

/**
 * 创建安全日志器。
 * `sink` 若是文件写入器，必须保证**单行 JSON**；本模块已保证字段已脱敏且长度受限。
 */
export function createSafeLogger(options: SafeLoggerOptions): SafeLogger {
  const inMemory: SafeLogRecord[] = [];
  const maxRecords = options.maxRecords ?? 500;

  function log(record: SafeLogRecord): void {
    const safe: SafeLogRecord = {
      event: redactForLog(record.event, 96),
      timestampMs: typeof record.timestampMs === 'number' ? record.timestampMs : options.clock.now(),
    };

    for (const key of Object.keys(record)) {
      if (key === 'event' || key === 'timestampMs') continue;
      // 敏感键：保留键名、值一律替换（不得因为"值太短不像密钥"就写进去）
      if (isSensitiveKey(key)) {
        safe[key] = REDACTED;
        continue;
      }
      if (isDroppedTextKey(key)) continue;
      const value = record[key];
      if (value === undefined) continue;

      if (typeof value === 'number' || typeof value === 'boolean') {
        safe[key] = value;
        continue;
      }
      if (typeof value === 'string') {
        safe[key] = redactForLog(value, 160);
        continue;
      }
      if (Array.isArray(value)) {
        // 只允许"短标量数组"（如命令类型列表、问题码列表），其余丢弃
        const items = value.filter((item) => typeof item === 'string' || typeof item === 'number').slice(0, 32);
        safe[key] = items.map((item) => (typeof item === 'string' ? redactForLog(item, 96) : item));
        continue;
      }
      // 对象一律不入日志（避免嵌套里藏着请求/响应原文）
    }

    if (inMemory.length >= maxRecords) inMemory.shift();
    inMemory.push(safe);
    if (options.sink) options.sink(safe);
  }

  return {
    log,
    records: () => inMemory,
  };
}

/** 空实现：离线/未配置 AI 时使用，保证调用方无需判空。 */
export const noopLogger: SafeLogger = {
  log: () => undefined,
  records: () => [],
};
