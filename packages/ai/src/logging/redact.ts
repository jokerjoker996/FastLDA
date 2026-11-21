/**
 * 脱敏**政策层**（04 §5.8 脱敏字段表；验收用例 A2 / A3）
 *
 * 约定：密钥形状匹配与深脱敏的唯一实现保留在 `../redact/redactor.ts`（那里是模式真相），
 * 本文件只补三件 redactor 不负责的事，避免出现第二套密钥正则：
 * 1. `redactForLog` —— 日志字段的定长截断 + 脱敏（日志必须有长度上限，否则一次响应就能写爆磁盘）；
 * 2. `findSecretFieldPaths` / `assertNoSecretFields` —— **配置落盘前**的结构检查：
 *    `ai-providers.json` 里只允许出现 `secretRef` 引用，出现 `apiKey` 之类的键即为程序缺陷；
 * 3. `scanDiagnosticsBundle` —— 诊断包导出前的一次整体扫描（命中即拒绝导出）。
 *
 * 纯函数、无副作用、不读环境，可在纯 node 下测试。
 */

import { REDACTED, createRedactor, isSensitiveKey, redactText, redactValue } from '../redact/redactor';

export { REDACTED, isSensitiveKey, redactText, redactValue };

/** 日志单字段的最大长度（超长截断并显式标注，杜绝"日志里躺着整份响应"）。 */
export const LOG_FIELD_MAX = 2048;

/**
 * 日志用脱敏：先走红actor 的模式替换，再按长度截断。
 * 截断在脱敏**之后**做，避免把 `Bearer sk-xxxx` 截成 `Bearer sk-` 而绕过模式匹配。
 */
export function redactForLog(input: unknown, maxLength = LOG_FIELD_MAX): string {
  const text = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input);
  const clean = redactText(text);
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength)}…[truncated ${clean.length - maxLength} chars]`;
}

/**
 * `secretRef` / `hasSecret` / `xxxRedacted` 是**指针与布尔标记**，不是密钥本体，
 * 必须放过——否则"配置里仅存的引用"会被误判为泄漏（04 §4.2：配置表可明文，只留引用）。
 */
function isKeyPointer(key: string): boolean {
  const lower = key.trim().toLowerCase();
  return (
    lower.endsWith('ref') ||
    lower.startsWith('has') ||
    lower.includes('redacted') ||
    lower === 'secretenabled' ||
    lower === 'secretstored'
  );
}

/**
 * 结构化"不得出现密钥字段"检查：返回违规**路径**而非值，避免把密钥写进错误消息。
 */
export function findSecretFieldPaths(value: unknown, basePath = ''): string[] {
  const violations: string[] = [];
  visit(value, basePath, 0);
  return violations;

  function visit(node: unknown, path: string, depth: number): void {
    if (depth > 8 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1));
      return;
    }
    if (typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const childPath = path === '' ? key : `${path}.${key}`;
      if (!isKeyPointer(key) && isSensitiveKey(key)) {
        violations.push(childPath);
        continue;
      }
      visit(record[key], childPath, depth + 1);
    }
  }
}

/** 命中即抛错：用于"配置里出现密钥"这种只可能是程序缺陷的情况。 */
export function assertNoSecretFields(value: unknown, what: string): void {
  const violations = findSecretFieldPaths(value);
  if (violations.length > 0) {
    throw new Error(`${what} 中不允许出现密钥字段：${violations.join(', ')}（只允许 secretRef 引用）`);
  }
}

export interface DiagnosticsScanHit {
  file: string;
  /** 命中的类别（如 `openai-sk` / `bearer` / `canary`），**不含命中内容** */
  kinds: string[];
}

export interface DiagnosticsScanResult {
  safe: boolean;
  hits: DiagnosticsScanHit[];
}

/**
 * 诊断包导出前的整体扫描（04 P0-12 / A3）：任一文件命中密钥形状或被登记的 canary 即拒绝导出。
 * `canaries` 是验收用假密钥（如 `sk-test-LEAKCANARY-0001`），用来证明端到端没有一处把它写出来。
 */
export function scanDiagnosticsBundle(
  files: { name: string; content: string }[],
  canaries: string[] = [],
): DiagnosticsScanResult {
  const redactor = createRedactor(canaries);
  const hits: DiagnosticsScanHit[] = [];
  for (const file of files) {
    const result = redactor.scan(file.content ?? '');
    if (result.hit) hits.push({ file: file.name, kinds: result.kinds });
  }
  return { safe: hits.length === 0, hits };
}

/** 密钥的最小强度提示（只用于输入框即时校验，不记录、不落盘）。 */
export function describeSecretStrength(secret: string): { ok: boolean; message: string } {
  const trimmed = secret.trim();
  if (trimmed.length === 0) return { ok: false, message: '密钥为空' };
  if (trimmed.length < 8) return { ok: false, message: '密钥过短（少于 8 字符）' };
  if (/\s/.test(trimmed)) return { ok: false, message: '密钥不应包含空白字符' };
  return { ok: true, message: '格式可用（长度与字符集）' };
}
