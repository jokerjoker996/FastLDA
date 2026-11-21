/**
 * 密钥管理（04 §3.3 方案 A + §4.2「密钥读写流程」）
 *
 * 硬约束（06 §6.4.3 P14 / §5.4 / A19）：
 * 1. **只用异步 API**。Electron ≥46 已移除同步 `safeStorage`；同步符号在本仓被脚本门禁禁止出现。
 * 2. 后端不可用（或 Linux 回落到 `basic_text` 等同明文）时**不得静默落盘**：
 *    密钥只留在本次运行的内存里，界面必须看到 `persisted:false` 与明确提示。
 * 3. 明文只在调用栈内存在：`use(providerId, fn)` 把明文交给回调，返回后不留引用，也不进日志/异常。
 * 4. 密文与配置**分文件**：配置表只有 `secretRef`，密文在 `secrets/<providerId>.key.enc`。
 * 5. `shouldReEncrypt`（密钥轮换/后端迁移）时读后立即重加密回写。
 */

import { AiError } from '../errors';
import { redactText } from '../redact/redactor';
import type { SafeLogger } from '../log/safe-logger';
import type { SecretBackendPort, SecretBackendStatus, SecretFilePort } from '../types';

export interface SetSecretResult {
  /** 是否真的写到了磁盘（false = 仅本次运行有效） */
  persisted: boolean
  /** 给界面的一句话（不含任何明文/密文） */
  message: string
  backend: string
}

export interface SecretManager {
  status(): Promise<SecretBackendStatus>
  has(providerId: string): Promise<boolean>
  /** 本次运行期内是否存在"未落盘"的临时密钥 */
  isEphemeral(providerId: string): boolean
  set(providerId: string, plaintext: string): Promise<SetSecretResult>
  /**
   * 在调用栈内临时取用明文。
   * 回调返回即释放；**禁止**把明文存进任何长期对象或写日志。
   */
  use<T>(providerId: string, fn: (secret: string) => Promise<T>): Promise<T>
  remove(providerId: string): Promise<void>
  /** 清空所有临时密钥（退出前调用；不触碰磁盘） */
  clearEphemeral(): void
}

export interface SecretManagerOptions {
  backend: SecretBackendPort
  files: SecretFilePort
  logger: SafeLogger
}

/**
 * 判断后端是否允许落盘。
 * 除 `canPersist` 外再做一层防御：`basic_text` 在 Linux 上等价于硬编码口令加密（04 §2.2b），
 * 一旦出现就按"不可安全保存"处理，不依赖具体实现是否自觉。
 */
function canPersistSafely(status: SecretBackendStatus): boolean {
  if (!status.canPersist) return false;
  return status.backend !== 'basic_text' && status.backend !== 'unknown';
}

export function createSecretManager(options: SecretManagerOptions): SecretManager {
  const ephemeral = new Map<string, string>();
  let cachedStatus: SecretBackendStatus | null = null;

  async function status(): Promise<SecretBackendStatus> {
    if (cachedStatus !== null) return cachedStatus;
    try {
      cachedStatus = await options.backend.status();
    } catch (error) {
      // 后端探测失败不是致命错误：按"不可落盘"降级，密钥只留内存
      cachedStatus = {
        canPersist: false,
        backend: 'unknown',
        message: `无法确认密钥存储后端：${redactText(error instanceof Error ? error.message : String(error))}`,
      };
    }
    return cachedStatus;
  }

  async function has(providerId: string): Promise<boolean> {
    if (ephemeral.has(providerId)) return true;
    const current = await status();
    if (!canPersistSafely(current)) return false;
    try {
      const ciphertext = await options.files.read(providerId);
      return typeof ciphertext === 'string' && ciphertext.length > 0;
    } catch {
      return false;
    }
  }

  async function set(providerId: string, plaintext: string): Promise<SetSecretResult> {
    // 首尾空白几乎总是粘贴带来的噪声；拒绝"全是空白"的输入（04 §4.2 流程第 1 步）
    const value = typeof plaintext === 'string' ? plaintext.trim() : ''
    if (value.length === 0) {
      throw new AiError('AI_E_SECRET_MISSING', '密钥不能为空');
    }

    const current = await status();
    if (!canPersistSafely(current)) {
      ephemeral.set(providerId, value);
      options.logger.log({
        event: 'ai.secret.set',
        timestampMs: 0,
        providerId,
        persisted: false,
        backend: current.backend,
      });
      return {
        persisted: false,
        backend: current.backend,
        message: `本机无法安全保存密钥（${current.message}），密钥仅在本次运行有效，退出后需重新输入`,
      };
    }

    let ciphertext: string;
    try {
      ciphertext = await options.backend.encrypt(value);
    } catch (error) {
      throw new AiError(
        'AI_E_SECRET_UNAVAILABLE',
        `密钥加密失败：${redactText(error instanceof Error ? error.message : String(error))}`,
      );
    }

    try {
      await options.files.write(providerId, ciphertext);
    } catch (error) {
      // 落盘失败也不能把明文留在异常里
      throw new AiError(
        'AI_E_SECRET_UNAVAILABLE',
        `密钥写入失败：${redactText(error instanceof Error ? error.message : String(error))}`,
      );
    }

    // 落盘成功后不再需要内存副本
    ephemeral.delete(providerId);
    options.logger.log({
      event: 'ai.secret.set',
      timestampMs: 0,
      providerId,
      persisted: true,
      backend: current.backend,
    });
    return { persisted: true, backend: current.backend, message: '密钥已加密保存（仅本机可解密）' };
  }

  async function use<T>(providerId: string, fn: (secret: string) => Promise<T>): Promise<T> {
    const memory = ephemeral.get(providerId);
    if (memory !== undefined) {
      return fn(memory);
    }

    const current = await status();
    if (!canPersistSafely(current)) {
      throw new AiError('AI_E_SECRET_MISSING', '本机无法安全保存密钥，请重新输入');
    }

    let ciphertext: string | null;
    try {
      ciphertext = await options.files.read(providerId);
    } catch (error) {
      throw new AiError(
        'AI_E_SECRET_UNAVAILABLE',
        `密钥读取失败：${redactText(error instanceof Error ? error.message : String(error))}`,
      );
    }
    if (ciphertext === null || ciphertext.length === 0) {
      throw new AiError('AI_E_SECRET_MISSING', '尚未保存密钥');
    }

    let plaintext: string;
    try {
      plaintext = await options.backend.decrypt(ciphertext);
    } catch (error) {
      throw new AiError(
        'AI_E_SECRET_UNAVAILABLE',
        `密钥解密失败（可能换了机器或系统账户）：${redactText(error instanceof Error ? error.message : String(error))}`,
      );
    }

    // 密钥轮换：读出来之后立刻用当前后端重新加密回写（04 §2.2b / §4.2 流程第 2 步）
    if (current.reEncryptRequired === true) {
      try {
        const refreshed = await options.backend.encrypt(plaintext);
        await options.files.write(providerId, refreshed);
      } catch {
        // 重加密失败不影响本次调用，只是下次还会再试
      }
    }

    return fn(plaintext);
  }

  async function remove(providerId: string): Promise<void> {
    ephemeral.delete(providerId);
    try {
      await options.files.remove(providerId);
    } catch (error) {
      throw new AiError(
        'AI_E_SECRET_UNAVAILABLE',
        `密钥删除失败：${redactText(error instanceof Error ? error.message : String(error))}`,
      );
    }
    options.logger.log({ event: 'ai.secret.remove', timestampMs: 0, providerId });
  }

  return {
    status,
    has,
    isEphemeral: (providerId) => ephemeral.has(providerId),
    set,
    use,
    remove,
    clearEphemeral: () => {
      ephemeral.clear();
    },
  };
}
