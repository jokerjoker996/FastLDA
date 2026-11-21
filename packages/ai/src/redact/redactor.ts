/**
 * 统一脱敏器（04 §5.8 脱敏字段表）。
 *
 * 原则：密钥/令牌/请求响应原文**一律不进日志、异常、上下文包、诊断包**。
 * 这里是唯一的脱敏实现，日志器、错误载荷、上下文构建、诊断扫描共用。
 */

export const REDACTED = '[REDACTED]';

/** 形如密钥的字符串（与 04 §5.8 一致）。 */
const SECRET_SHAPE_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'openai-sk', re: /\bsk-[A-Za-z0-9_-]{8,}/g },
  { name: 'bearer', re: /\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/gi },
  { name: 'aws-akid', re: /\bAKIA[0-9A-Z]{12,}\b/g },
  { name: 'basic-auth', re: /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi },
];

/** JSON/日志里视为敏感的键名。 */
const SENSITIVE_KEY_PATTERN =
  /^(api[_-]?key|apikey|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|password|passwd|authorization|proxy-authorization|x-api-key|x-auth-token|cookie|set-cookie|bearer)$/i;

const SENSITIVE_HEADER_PATTERN =
  /^(authorization|proxy-authorization|x-api-key|x-auth-token|api-key|cookie|set-cookie)$/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_HEADER_PATTERN.test(key);
}

export interface Redactor {
  /** 文本脱敏：密钥形状串 + `Bearer`/`Basic` + 已登记 canary 一律替换。 */
  redactText(input: string): string;
  /** 深脱敏：敏感键整值替换，字符串走文本脱敏，深度上限 6 层。 */
  redactValue(value: unknown): unknown;
  /** 登记一个 canary（测试与诊断包用）：出现即视为泄漏。 */
  registerCanary(canary: string): void;
  /** 扫描文本中是否存在密钥/Canary；返回命中的类别（不含命中内容本身）。 */
  scan(input: string): { hit: boolean; kinds: string[] };
}

const MAX_DEPTH = 6;

export function createRedactor(initialCanaries: string[] = []): Redactor {
  const canaries = new Set<string>();
  for (const canary of initialCanaries) {
    if (typeof canary === 'string' && canary.length >= 6) canaries.add(canary);
  }

  function redactText(input: string): string {
    if (typeof input !== 'string' || input.length === 0) return input;
    let out = input;
    for (const { re } of SECRET_SHAPE_PATTERNS) {
      out = out.replace(re, REDACTED);
    }
    for (const canary of canaries) {
      if (out.includes(canary)) {
        out = out.split(canary).join(REDACTED);
      }
    }
    // JSON 片段里的敏感键：`"apiKey": "...."` → `"apiKey": "[REDACTED]"`
    out = out.replace(
      /"([A-Za-z0-9_-]+)"\s*:\s*"([^"\\]|\\.)*"/g,
      (match: string, key: string): string => {
        if (isSensitiveKey(String(key))) {
          return `"${key}":"${REDACTED}"`;
        }
        return match;
      },
    );
    return out;
  }

  function redactValue(value: unknown, depth = 0): unknown {
    if (depth > MAX_DEPTH) return '[TRUNCATED]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactText(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, depth + 1));
    }
    if (typeof value === 'object') {
      const source = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(source)) {
        if (isSensitiveKey(key)) {
          out[key] = REDACTED;
          continue;
        }
        out[key] = redactValue(source[key], depth + 1);
      }
      return out;
    }
    return '[UNSERIALIZABLE]';
  }

  function registerCanary(canary: string): void {
    if (typeof canary === 'string' && canary.length >= 6) canaries.add(canary);
  }

  function scan(input: string): { hit: boolean; kinds: string[] } {
    const kinds: string[] = [];
    if (typeof input !== 'string' || input.length === 0) return { hit: false, kinds };
    for (const { name, re } of SECRET_SHAPE_PATTERNS) {
      re.lastIndex = 0;
      if (re.test(input)) kinds.push(name);
      re.lastIndex = 0;
    }
    for (const canary of canaries) {
      if (input.includes(canary) && kinds.indexOf('canary') === -1) kinds.push('canary');
    }
    if (/"([A-Za-z0-9_-]+)"\s*:\s*"[^"]{8,}"/.test(input)) {
      const keyed = input.match(/"([A-Za-z0-9_-]+)"\s*:\s*"[^"]{8,}"/g);
      if (keyed) {
        for (const fragment of keyed) {
          const keyMatch = fragment.match(/"([A-Za-z0-9_-]+)"/);
          if (keyMatch && keyMatch[1] && isSensitiveKey(String(keyMatch[1])) && kinds.indexOf('sensitive-key') === -1) {
            kinds.push('sensitive-key');
          }
        }
      }
    }
    return { hit: kinds.length > 0, kinds };
  }

  return { redactText, redactValue, registerCanary, scan };
}

/** 无 canary 的默认实例：供生产路径使用（canary 只在测试/诊断里登记）。 */
export const defaultRedactor: Redactor = createRedactor();

/**
 * 便捷包装：脱敏后可再按长度截断（日志与错误摘要必须有上限）。
 *
 * `maxLength` 是**可选**新增参数，向后兼容旧的单参调用；
 * 截断发生在脱敏之后，避免把 `Bearer sk-xxxx` 截成 `Bearer sk-` 而绕过模式匹配。
 */
export function redactText(input: string, maxLength = 4096): string {
  const clean = defaultRedactor.redactText(input);
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength)}…[truncated]`;
}

export function redactValue(value: unknown): unknown {
  return defaultRedactor.redactValue(value);
}

/** 日志里允许的 baseUrl 形态：只留 host，去掉 path/query（04 §5.8「建议只记 host」）。 */
export function hostOnly(baseUrl: string): string {
  if (typeof baseUrl !== 'string') return '';
  const withoutScheme = baseUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const host = withoutScheme.split('/')[0] ?? '';
  return host.split('?')[0] ?? '';
}

/** 诊断包导出前的一次整体扫描；命中即拒绝导出（04 P0-12 / 验收 A3）。 */
export function scanForSecrets(text: string, canaries: string[] = []): { hit: boolean; kinds: string[] } {
  const redactor = createRedactor(canaries);
  return redactor.scan(text);
}
