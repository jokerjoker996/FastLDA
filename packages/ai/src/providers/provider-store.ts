/**
 * 服务配置存储（04 §4.2「存储布局」；P0-1）
 *
 * 落盘形态：`%APPDATA%/FastLDA/ai-providers.json`
 * ```json
 * { "schema": "fastlda.ai.providers/v1", "defaultProviderId": "prov_xxxxxxxx", "providers": [ … ] }
 * ```
 * 三条约束：
 * 1. **文件里没有密钥**（只有 `secretRef` 引用），写盘前 `assertNoSecretFields` 强制检查；
 * 2. 配置存**应用级**目录，**不进项目包**（04 §4.2 字段规则末条）；
 * 3. 文件损坏时**不清空用户数据**：抛一次可读错误、以空列表降级运行，AI 半不可用但设计功能不受影响。
 *
 * 本模块不碰 `fs`：读写经 `ConfigFilePort` 注入（纯 node 可测）。
 */

import { AiError, asAiError } from '../errors';
import { redactText } from '../redact/redactor';
import { assertNoSecretFields } from '../logging/redact';
import type { SafeLogger } from '../log/safe-logger';
import type { ClockPort, ConfigFilePort, IdFactoryPort, ProviderProfile } from '../types';
import {
  PROVIDER_SCHEMA,
  createProviderProfile,
  updateProviderProfile,
  validateProviderProfile,
} from './provider-profile';
import type { CreateProviderInput, UpdateProviderInput } from './provider-profile';

export const PROVIDER_FILE_SCHEMA = 'fastlda.ai.providers/v1' as const;

export interface ProviderFileShape {
  schema: typeof PROVIDER_FILE_SCHEMA
  defaultProviderId: string | null
  providers: ProviderProfile[]
}

export interface ProviderStore {
  /** 读一次并缓存；损坏时返回空列表并置 `isCorrupt` */
  load(): Promise<void>
  reload(): Promise<void>
  isCorrupt(): boolean
  list(): Promise<ProviderProfile[]>
  get(id: string): Promise<ProviderProfile | null>
  add(input: CreateProviderInput): Promise<ProviderProfile>
  update(id: string, patch: UpdateProviderInput): Promise<ProviderProfile>
  remove(id: string): Promise<boolean>
  setDefault(id: string | null): Promise<void>
  getDefaultId(): Promise<string | null>
  /** 不含密钥的序列化内容（仅用于校验/诊断；生产路径不导出） */
  serialize(): Promise<string>
}

export interface ProviderStoreOptions {
  file: ConfigFilePort
  clock: ClockPort
  ids: IdFactoryPort
  logger: SafeLogger
}

function emptyState(): ProviderFileShape {
  return { schema: PROVIDER_FILE_SCHEMA, defaultProviderId: null, providers: [] };
}

export function createProviderStore(options: ProviderStoreOptions): ProviderStore {
  let state: ProviderFileShape = emptyState();
  let loaded = false;
  let corrupt = false;

  function parse(raw: string): ProviderFileShape {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('配置文件不是合法 JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('配置文件根节点必须是对象');
    }
    const record = parsed as Record<string, unknown>;
    if (record.schema !== PROVIDER_FILE_SCHEMA) {
      throw new Error(`配置文件 schema 不是 ${PROVIDER_FILE_SCHEMA}`);
    }
    const providersRaw = Array.isArray(record.providers) ? record.providers : [];
    const providers: ProviderProfile[] = [];
    for (const item of providersRaw) {
      const validated = validateProviderProfile(item);
      if (!validated.ok) {
        // 单条不合法不丢弃整份配置：跳过该条并在日志里记下路径（不含值）
        options.logger.log({
          event: 'ai.provider.invalid',
          timestampMs: options.clock.now(),
          path: validated.issues[0]?.path ?? '',
          issueCount: validated.issues.length,
        });
        continue;
      }
      providers.push(item as ProviderProfile);
    }
    const defaultRaw = record.defaultProviderId;
    const defaultProviderId =
      typeof defaultRaw === 'string' && providers.some((provider) => provider.id === defaultRaw)
        ? defaultRaw
        : (providers[0]?.id ?? null);
    return { schema: PROVIDER_FILE_SCHEMA, defaultProviderId, providers };
  }

  async function write(next: ProviderFileShape): Promise<void> {
    // 落盘前强制检查：配置里出现密钥字段属程序缺陷（04 §4.2 / A2）
    assertNoSecretFields(next, 'ai-providers.json');
    for (const provider of next.providers) {
      if (provider.schema !== PROVIDER_SCHEMA) {
        throw new AiError('AI_E_PROFILE_INVALID', `provider ${provider.id} 的 schema 不合法`);
      }
    }
    const content = `${JSON.stringify(next, null, 2)}\n`;
    await options.file.write(content);
    state = next;
    corrupt = false;
  }

  async function load(): Promise<void> {
    if (loaded) return;
    loaded = true;
    let raw: string | null;
    try {
      raw = await options.file.read();
    } catch (error) {
      corrupt = true;
      options.logger.log({
        event: 'ai.provider.load_failed',
        timestampMs: options.clock.now(),
        code: asAiError(error, 'AI_E_SERVER').code,
      });
      state = emptyState();
      return;
    }

    if (raw === null || raw.trim().length === 0) {
      state = emptyState();
      return;
    }

    try {
      state = parse(raw);
    } catch (error) {
      corrupt = true;
      options.logger.log({
        event: 'ai.provider.corrupt',
        timestampMs: options.clock.now(),
        message: redactText(error instanceof Error ? error.message : String(error)),
      });
      // 不覆盖用户文件：以空状态运行，界面提示"配置文件损坏"
      state = emptyState();
    }
  }

  async function list(): Promise<ProviderProfile[]> {
    await load();
    return state.providers.map((provider) => ({ ...provider }));
  }

  async function get(id: string): Promise<ProviderProfile | null> {
    await load();
    const found = state.providers.find((provider) => provider.id === id);
    return found ? { ...found } : null;
  }

  async function add(input: CreateProviderInput): Promise<ProviderProfile> {
    await load();
    const profile = createProviderProfile(input, { ids: options.ids, clock: options.clock });
    if (state.providers.some((provider) => provider.id === profile.id)) {
      throw new AiError('AI_E_PROFILE_INVALID', `配置 id 已存在：${profile.id}`);
    }
    const next: ProviderFileShape = {
      schema: PROVIDER_FILE_SCHEMA,
      defaultProviderId: state.defaultProviderId ?? profile.id,
      providers: [...state.providers, profile],
    };
    await write(next);
    options.logger.log({
      event: 'ai.provider.added',
      timestampMs: options.clock.now(),
      providerId: profile.id,
    });
    return { ...profile };
  }

  async function update(id: string, patch: UpdateProviderInput): Promise<ProviderProfile> {
    await load();
    const index = state.providers.findIndex((provider) => provider.id === id);
    const current = state.providers[index];
    if (index < 0 || current === undefined) {
      throw new AiError('AI_E_PROFILE_INVALID', `配置不存在：${id}`);
    }
    const updated = updateProviderProfile(current, patch, { clock: options.clock });
    const providers = state.providers.slice();
    providers[index] = updated;
    await write({ ...state, providers });
    options.logger.log({ event: 'ai.provider.updated', timestampMs: options.clock.now(), providerId: id });
    return { ...updated };
  }

  async function remove(id: string): Promise<boolean> {
    await load();
    const providers = state.providers.filter((provider) => provider.id !== id);
    if (providers.length === state.providers.length) return false;
    const defaultProviderId = state.defaultProviderId === id ? (providers[0]?.id ?? null) : state.defaultProviderId;
    await write({ schema: PROVIDER_FILE_SCHEMA, defaultProviderId, providers });
    options.logger.log({ event: 'ai.provider.removed', timestampMs: options.clock.now(), providerId: id });
    return true;
  }

  async function setDefault(id: string | null): Promise<void> {
    await load();
    if (id !== null && !state.providers.some((provider) => provider.id === id)) {
      throw new AiError('AI_E_PROFILE_INVALID', `配置不存在：${id}`);
    }
    await write({ ...state, defaultProviderId: id });
  }

  async function getDefaultId(): Promise<string | null> {
    await load();
    return state.defaultProviderId;
  }

  return {
    load,
    reload: async () => {
      loaded = false;
      await load();
    },
    isCorrupt: () => corrupt,
    list,
    get,
    add,
    update,
    remove,
    setDefault,
    getDefaultId,
    serialize: async () => {
      await load();
      return `${JSON.stringify(state, null, 2)}\n`;
    },
  };
}

/** 内存配置端口：测试用，重启后不保持（与产品行为区分开） */
export function createMemoryConfigFile(initial: string | null = null): ConfigFilePort & {
  snapshot(): string | null
} {
  let content = initial;
  return {
    async read() {
      return content;
    },
    async write(next) {
      content = next;
    },
    snapshot() {
      return content;
    },
  };
}
