/**
 * 测试/离线演示用的密钥后端与密文文件端口。
 *
 * ⚠ 本文件**不是**产品加密实现：
 * - `createFakeSecretBackend` 只做可逆变换（前缀 + 码点偏移），目的是让测试能够断言
 *   "落到磁盘的东西不是明文"，以及"没有 safeStorage 时必须拒绝落盘"；
 * - 真实实现在主进程：`apps/desktop/src/main/ai/safe-storage-backend.ts`（Electron `safeStorage` 异步 API）。
 *
 * 放在 `src/` 而不是 `tests/` 的原因：主进程的离线降级路径与冒烟测试也要用同一个假后端，
 * 避免"测试里一套、产品里一套"的假象。
 */

import type { SecretBackendPort, SecretBackendStatus, SecretFilePort } from '../types';

const KEY_SHIFT = 7;

/** 可逆的伪加密（**不安全**，仅用于测试与离线演示） */
function scramble(input: string): string {
  const codePoints = Array.from(input, (char) => char.codePointAt(0) ?? 0);
  const shifted = codePoints.map((code) => code + KEY_SHIFT);
  return `faketest:v1:${shifted.map((code) => code.toString(36)).join('.')}`;
}

function unscramble(input: string): string {
  const prefix = 'faketest:v1:';
  if (!input.startsWith(prefix)) {
    throw new Error('不是本后端产生的密文');
  }
  const body = input.slice(prefix.length);
  if (body.length === 0) return '';
  return body
    .split('.')
    .map((part) => String.fromCodePoint(Number.parseInt(part, 36) - KEY_SHIFT))
    .join('');
}

export interface FakeSecretBackendOptions {
  /** 后端是否可用；false 时模拟"无 OS 密钥服务" */
  canPersist?: boolean
  backend?: SecretBackendStatus['backend']
  reEncryptRequired?: boolean
  /** 让 encrypt 抛错的注入点（测不可用降级） */
  failOnEncrypt?: boolean
  failOnDecrypt?: boolean
}

export function createFakeSecretBackend(options: FakeSecretBackendOptions = {}): SecretBackendPort {
  const canPersist = options.canPersist ?? true;
  const backend = options.backend ?? 'dpapi';
  return {
    async status(): Promise<SecretBackendStatus> {
      return {
        canPersist,
        backend,
        reEncryptRequired: options.reEncryptRequired ?? false,
        message: canPersist ? `测试后端（${backend}）` : '测试后端：不提供安全存储',
      };
    },
    async encrypt(plaintext) {
      if (options.failOnEncrypt === true) throw new Error('模拟加密失败');
      return scramble(plaintext);
    },
    async decrypt(ciphertext) {
      if (options.failOnDecrypt === true) throw new Error('模拟解密失败');
      return unscramble(ciphertext);
    },
  };
}

/** 永远不可用的后端：模拟"本机没有 OS 密钥服务" */
export function createUnavailableSecretBackend(message = '本平台无可用密钥环'): SecretBackendPort {
  return {
    async status() {
      return { canPersist: false, backend: 'unknown', message };
    },
    async encrypt() {
      throw new Error('密钥后端不可用');
    },
    async decrypt() {
      throw new Error('密钥后端不可用');
    },
  };
}

/** 内存文件端口：把密文留在 Map 里，便于断言"磁盘内容不是明文" */
export function createMemorySecretFiles(initial: Record<string, string> = {}): SecretFilePort & {
  snapshot(): Record<string, string>
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    async read(providerId) {
      return store.get(providerId) ?? null;
    },
    async write(providerId, ciphertextBase64) {
      store.set(providerId, ciphertextBase64);
    },
    async remove(providerId) {
      store.delete(providerId);
    },
    snapshot() {
      return Object.fromEntries(store);
    },
  };
}
