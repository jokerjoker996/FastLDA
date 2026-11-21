/**
 * 密钥存储的会话内实现与密钥引用约定。
 *
 * 生产实现由 `apps/desktop/src/main/ai/electron-safe-storage.ts` 提供
 * （Electron `safeStorage` **异步** API：`isAsyncEncryptionAvailable` /
 * `encryptStringAsync` / `decryptStringAsync`，06 已把同步 API 列为禁止符号）。
 * 本文件只放与平台无关的部分：secretRef 规则、内存降级实现、用户可见说明。
 */

import type { SecretStorePort } from '../contract/ports';

/** secretRef 形状：`secret://<providerId>/apiKey`（04 §4.2）。 */
export function secretRefFor(providerId: string): string {
  return `secret://${providerId}/apiKey`;
}

export function providerIdFromSecretRef(secretRef: string): string | null {
  const match = /^secret:\/\/([^/]+)\/apiKey$/.exec(secretRef);
  return match && match[1] ? match[1] : null;
}

/**
 * 会话内密钥存储（**不落盘**）：
 * - `safeStorage` 不可用时（Linux 无密钥环 = `basic_text` 等价明文）必须降级到这里，
 *   并在 UI 提示"本次运行有效"（04 §4.2 密钥读写流程第 2 步 / 风险 R2）；
 * - 测试用它验证"密钥不进日志、不进上下文、不进渲染进程"。
 */
export function createInMemorySecretStore(initial: Record<string, string> = {}): SecretStorePort {
  const secrets = new Map<string, string>();
  for (const key of Object.keys(initial)) {
    const value = initial[key];
    if (typeof value === 'string') secrets.set(key, value);
  }

  return {
    availability(): Promise<'os-encrypted' | 'session-only' | 'unavailable'> {
      return Promise.resolve('session-only');
    },
    hasSecret(secretRef: string): Promise<boolean> {
      return Promise.resolve(secrets.has(secretRef));
    },
    setSecret(secretRef: string, plaintext: string): Promise<'os-encrypted' | 'session-only'> {
      if (typeof secretRef !== 'string' || secretRef.length === 0) {
        return Promise.reject(new Error('secretRef 不能为空'));
      }
      if (typeof plaintext !== 'string' || plaintext.length === 0) {
        return Promise.reject(new Error('密钥不能为空'));
      }
      secrets.set(secretRef, plaintext);
      return Promise.resolve('session-only');
    },
    readSecret(secretRef: string): Promise<{ value: string; shouldReEncrypt: boolean } | null> {
      const value = secrets.get(secretRef);
      if (value === undefined) return Promise.resolve(null);
      return Promise.resolve({ value, shouldReEncrypt: false });
    },
    deleteSecret(secretRef: string): Promise<void> {
      secrets.delete(secretRef);
      return Promise.resolve();
    },
  };
}

export type StorageAvailability = 'os-encrypted' | 'session-only' | 'unavailable';

/**
 * 如实呈现密钥保护强度（04 §4.6 / 风险 R1–R2）：
 * **不得**用"已加密"暗示绝对安全——Windows DPAPI 不防同一用户空间的其他程序。
 */
export function describeSecretStorage(availability: StorageAvailability, backend?: string): string {
  if (availability === 'os-encrypted') {
    const scope = backend === 'basic_text' ? '系统密钥环不可用，已降级' : '系统密钥服务';
    return `密钥由${scope}加密保存在本机应用数据目录；同一登录用户下的其他程序仍可能解密，请不要在共享账号上保存密钥。`;
  }
  if (availability === 'session-only') {
    return '本机无法安全保存密钥：密钥只在本次运行的内存中有效，退出应用即丢弃（不会写盘、不会进项目文件）。';
  }
  return '密钥存储不可用：请使用不需要密钥的本地服务，或临时填入密钥（不保存）。';
}

export interface AiSecretHygieneReport {
  ok: boolean;
  problems: string[];
}

/** 自检：确认配置对象里没有明文密钥字段（给设置页"保存前"校验与单测用）。 */
export function auditProfileForPlaintextSecret(profile: unknown): AiSecretHygieneReport {
  const problems: string[] = [];
  const forbiddenKeys = ['apikey', 'api_key', 'secret', 'token', 'password', 'authorization'];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (depth > 4 || value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const child = record[key];
      const lower = key.toLowerCase();
      if (forbiddenKeys.indexOf(lower) !== -1) {
        problems.push(`${path}.${key} 是明文密钥字段（配置里只允许 secretRef）`);
      }
      walk(child, `${path}.${key}`, depth + 1);
    }
  };
  walk(profile, 'profile', 0);
  return { ok: problems.length === 0, problems };
}
