/**
 * `ProviderProfile`（04 §4.2）：一套字段驱动在线服务 / Ollama / LM Studio / vLLM。
 *
 * 三条工程规则：
 *  1. `baseUrl` 接受带 `/v1` 与不带 `/v1` 两种输入，规范化为 `<origin>/<path>/v1`；
 *  2. `auth` 里**只出现 `secretRef`**，密钥本体在主进程 SecretStore；
 *  3. `capabilities` 三态 `verified / unsupported / unverified`，默认 `unverified`（不假装知道）。
 */

import type { Clock } from '../contract/ids';
import { secretRefFor } from '../secret/secret-store';

export const PROVIDER_SCHEMA = 'fastlda.ai.provider/v1';

export type CapabilityState = 'verified' | 'unsupported' | 'unverified';
export type ToolChoiceMode = 'none' | 'auto' | 'required' | 'unverified';
export type AuthMode = 'none' | 'bearer' | 'header';
export type ProviderKind = 'openai-compatible';

export interface ProviderCapabilities {
  tools: CapabilityState;
  toolChoice: ToolChoiceMode;
  jsonSchema: CapabilityState;
  vision: CapabilityState;
  streaming: CapabilityState;
}

export interface ProviderParams {
  temperature: number;
  topP: number | null;
  maxTokens: number;
  timeoutMs: number;
  maxRetries: number;
  parallelToolCalls: boolean;
}

export interface ProviderTransport {
  /** 'system' = 跟随系统代理；首版不做自定义代理地址。 */
  proxy: 'system' | 'none';
  /** 自签证书需要显式关闭校验并告警（04 风险 R15）。 */
  verifyTLS: boolean;
}

export interface ProviderUi {
  /** 默认 false：视口图像按次确认才发送（04 §5.5 硬规则 3）。 */
  imageSendingAllowed: boolean;
  showAdvanced: boolean;
}

export interface ProviderAuth {
  mode: AuthMode;
  /** `secret://<providerId>/apiKey`；`mode:'none'` 时为 null。密钥本体不在配置里。 */
  secretRef: string | null;
}

export interface ProviderProfile {
  schema: typeof PROVIDER_SCHEMA;
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  auth: ProviderAuth;
  capabilities: ProviderCapabilities;
  params: ProviderParams;
  transport: ProviderTransport;
  ui: ProviderUi;
  createdAt: string;
  updatedAt: string;
}

/** 渲染进程可见的配置视图：**没有 `secretRef`**，只有"是否已保存密钥"布尔值。 */
export interface PublicProviderProfile {
  schema: typeof PROVIDER_SCHEMA;
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  auth: { mode: AuthMode; hasSecret: boolean };
  capabilities: ProviderCapabilities;
  params: ProviderParams;
  transport: ProviderTransport;
  ui: ProviderUi;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderProfileInput {
  id?: string;
  name?: string;
  baseUrl: string;
  model: string;
  kind?: ProviderKind;
  authMode?: AuthMode;
  capabilities?: Partial<ProviderCapabilities>;
  params?: Partial<ProviderParams>;
  transport?: Partial<ProviderTransport>;
  ui?: Partial<ProviderUi>;
}

export const DEFAULT_PROVIDER_PARAMS: ProviderParams = {
  temperature: 0.2,
  topP: null,
  maxTokens: 2048,
  timeoutMs: 60000,
  maxRetries: 1,
  parallelToolCalls: false,
};

export const DEFAULT_PROVIDER_CAPABILITIES: ProviderCapabilities = {
  tools: 'unverified',
  toolChoice: 'unverified',
  jsonSchema: 'unverified',
  vision: 'unverified',
  streaming: 'unverified',
};

export const DEFAULT_PROVIDER_TRANSPORT: ProviderTransport = {
  proxy: 'system',
  verifyTLS: true,
};

export const DEFAULT_PROVIDER_UI: ProviderUi = {
  imageSendingAllowed: false,
  showAdvanced: false,
};

const AUTH_MODES: ReadonlyArray<AuthMode> = ['none', 'bearer', 'header'];
const CAPABILITY_STATES: ReadonlyArray<CapabilityState> = ['verified', 'unsupported', 'unverified'];
const TOOL_CHOICE_MODES: ReadonlyArray<ToolChoiceMode> = ['none', 'auto', 'required', 'unverified'];

function isoNow(clock: Clock): string {
  return new Date(clock()).toISOString();
}

/**
 * 规范化 baseUrl：补默认 scheme、去尾部斜杠、补 `/v1`。
 * 用户不会读文档，因此 `/v1` 可省略（04 §4.2 字段规则第 1 条）。
 */
export function normalizeBaseUrl(raw: string): string {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (value.length === 0) return '';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    value = `http://${value}`;
  }
  while (value.endsWith('/')) value = value.slice(0, -1);
  if (!/\/v1$/i.test(value)) value = `${value}/v1`;
  return value;
}

/** `{baseUrl}/chat/completions`：唯一出站协议（04 §4.1）。 */
export function chatCompletionsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return `${normalized}/chat/completions`;
}

export function createProfile(input: ProviderProfileInput, clock: Clock): ProviderProfile {
  const now = isoNow(clock);
  const authMode: AuthMode = input.authMode ?? (input.id ? 'bearer' : 'none');
  const id = input.id ?? `prov_${Math.abs(hashString(`${input.baseUrl}|${input.model}|${now}`)).toString(36)}`;
  const capabilities: ProviderCapabilities = {
    ...DEFAULT_PROVIDER_CAPABILITIES,
    ...(input.capabilities ?? {}),
  };
  const params: ProviderParams = { ...DEFAULT_PROVIDER_PARAMS, ...(input.params ?? {}) };
  const transport: ProviderTransport = { ...DEFAULT_PROVIDER_TRANSPORT, ...(input.transport ?? {}) };
  const ui: ProviderUi = { ...DEFAULT_PROVIDER_UI, ...(input.ui ?? {}) };

  return {
    schema: PROVIDER_SCHEMA,
    id,
    name: input.name ?? defaultProfileName(id),
    kind: input.kind ?? 'openai-compatible',
    baseUrl: normalizeBaseUrl(input.baseUrl),
    model: input.model.trim(),
    auth: {
      mode: authMode,
      secretRef: authMode === 'none' ? null : secretRefFor(id),
    },
    capabilities,
    params,
    transport,
    ui,
    createdAt: now,
    updatedAt: now,
  };
}

export function defaultProfileName(id: string): string {
  return `模型服务 ${id}`;
}

export type ProfilePatch = {
  name?: string;
  baseUrl?: string;
  model?: string;
  authMode?: AuthMode;
  capabilities?: Partial<ProviderCapabilities>;
  params?: Partial<ProviderParams>;
  transport?: Partial<ProviderTransport>;
  ui?: Partial<ProviderUi>;
};

export function updateProfile(profile: ProviderProfile, patch: ProfilePatch, clock: Clock): ProviderProfile {
  const authMode: AuthMode = patch.authMode ?? profile.auth.mode;
  return {
    ...profile,
    name: patch.name ?? profile.name,
    baseUrl: patch.baseUrl !== undefined ? normalizeBaseUrl(patch.baseUrl) : profile.baseUrl,
    model: patch.model !== undefined ? patch.model.trim() : profile.model,
    auth: {
      mode: authMode,
      secretRef: authMode === 'none' ? null : profile.auth.secretRef ?? secretRefFor(profile.id),
    },
    capabilities: { ...profile.capabilities, ...(patch.capabilities ?? {}) },
    params: { ...profile.params, ...(patch.params ?? {}) },
    transport: { ...profile.transport, ...(patch.transport ?? {}) },
    ui: { ...profile.ui, ...(patch.ui ?? {}) },
    updatedAt: isoNow(clock),
  };
}

export interface ProfileIssue {
  field: string;
  message: string;
}

export interface ProfileValidation {
  ok: boolean;
  issues: ProfileIssue[];
}

/** 配置校验：设置页保存前跑一次，不通过不落盘。 */
export function validateProfile(profile: ProviderProfile): ProfileValidation {
  const issues: ProfileIssue[] = [];

  if (!/^prov_[A-Za-z0-9_-]{3,}$/.test(profile.id)) {
    issues.push({ field: 'id', message: 'id 必须是 prov_ 前缀的稳定编号' });
  }
  if (profile.name.trim().length === 0 || profile.name.length > 64) {
    issues.push({ field: 'name', message: '名称必须非空且不超过 64 字符' });
  }
  if (profile.kind !== 'openai-compatible') {
    issues.push({ field: 'kind', message: '首版只支持 openai-compatible' });
  }
  if (!/^https?:\/\/[^\s]+$/i.test(profile.baseUrl)) {
    issues.push({ field: 'baseUrl', message: 'baseUrl 必须是 http(s) 地址（/v1 可省略）' });
  }
  if (profile.model.trim().length === 0 || profile.model.length > 128) {
    issues.push({ field: 'model', message: '模型名必须手工填写且不超过 128 字符' });
  }
  if (AUTH_MODES.indexOf(profile.auth.mode) === -1) {
    issues.push({ field: 'auth.mode', message: 'auth.mode 只能是 none / bearer / header' });
  }
  if (profile.auth.mode === 'none') {
    if (profile.auth.secretRef !== null) {
      issues.push({ field: 'auth.secretRef', message: 'auth.mode=none 时不得有 secretRef' });
    }
  } else if (profile.auth.secretRef === null) {
    issues.push({ field: 'auth.secretRef', message: '需要密钥的模式必须带 secretRef' });
  } else if (!/^secret:\/\/[^/]+\/apiKey$/.test(profile.auth.secretRef)) {
    issues.push({ field: 'auth.secretRef', message: 'secretRef 形状必须是 secret://<providerId>/apiKey' });
  }

  const capEntries: { key: keyof ProviderCapabilities; value: string }[] = [
    { key: 'tools', value: profile.capabilities.tools },
    { key: 'jsonSchema', value: profile.capabilities.jsonSchema },
    { key: 'vision', value: profile.capabilities.vision },
    { key: 'streaming', value: profile.capabilities.streaming },
  ];
  for (const entry of capEntries) {
    if (CAPABILITY_STATES.indexOf(entry.value as CapabilityState) === -1) {
      issues.push({ field: `capabilities.${entry.key}`, message: '能力状态只能是 verified / unsupported / unverified' });
    }
  }
  if (TOOL_CHOICE_MODES.indexOf(profile.capabilities.toolChoice) === -1) {
    issues.push({ field: 'capabilities.toolChoice', message: 'toolChoice 取值非法' });
  }

  const params = profile.params;
  if (!(params.temperature >= 0 && params.temperature <= 2)) {
    issues.push({ field: 'params.temperature', message: 'temperature 必须在 0–2' });
  }
  if (!(params.maxTokens >= 1 && params.maxTokens <= 200000)) {
    issues.push({ field: 'params.maxTokens', message: 'maxTokens 必须在 1–200000' });
  }
  if (!(params.timeoutMs >= 1000 && params.timeoutMs <= 600000)) {
    issues.push({ field: 'params.timeoutMs', message: 'timeoutMs 必须在 1000–600000' });
  }
  if (!(params.maxRetries >= 0 && params.maxRetries <= 3)) {
    issues.push({ field: 'params.maxRetries', message: 'maxRetries 必须在 0–3（默认 1，避免重复计费）' });
  }
  if (params.topP !== null && !(params.topP > 0 && params.topP <= 1)) {
    issues.push({ field: 'params.topP', message: 'topP 必须在 (0,1]' });
  }

  return { ok: issues.length === 0, issues };
}

/** 渲染进程视图：去掉 secretRef，只暴露 hasSecret。 */
export function toPublicProfile(profile: ProviderProfile, hasSecret: boolean): PublicProviderProfile {
  return {
    schema: profile.schema,
    id: profile.id,
    name: profile.name,
    kind: profile.kind,
    baseUrl: profile.baseUrl,
    model: profile.model,
    auth: { mode: profile.auth.mode, hasSecret },
    capabilities: profile.capabilities,
    params: profile.params,
    transport: profile.transport,
    ui: profile.ui,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

/** 三个典型本地/团队服务模板（04 附录 A）：设置页"一键填入"，不含任何密钥。 */
export const PROVIDER_TEMPLATES: { label: string; baseUrl: string; model: string; authMode: AuthMode }[] = [
  { label: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', authMode: 'none' },
  { label: '本地 LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen2.5-7b-instruct', authMode: 'bearer' },
  { label: '团队 vLLM 服务', baseUrl: 'http://10.0.0.12:8000/v1', model: 'Qwen2.5-14B-Instruct', authMode: 'bearer' },
];

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash << 5) - hash + input.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}
