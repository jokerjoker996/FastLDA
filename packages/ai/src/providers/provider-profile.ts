/**
 * 服务配置 `ProviderProfile`（04 §4.2）：规范化、校验、预设与 DTO
 *
 * 一套字段驱动在线服务 / Ollama / LM Studio / vLLM。用户不需要读文档就能填对：
 * - `baseUrl` 接受"带 `/v1`"与"不带 `/v1`"，也接受省略 scheme 的 `127.0.0.1:11434`；
 * - `model` 手工输入，**不**依赖 `/v1/models`（各家列表接口不一致）；
 * - `capabilities` 三态 `verified / unsupported / unverified`，**默认 unverified**（不假装知道）；
 * - 密钥只以 `secretRef` 出现，配置表本身可明文、可备份、可裁剪。
 *
 * 时间字段用 epoch 毫秒（`createdAtMs` / `updatedAtMs`），依据 01 §5.2 决策 D1「纯 JSON，无 Date」。
 */

import { AiError } from '../errors';
import { redactText } from '../redact/redactor';
import { assertNoSecretFields } from '../logging/redact';
import type {
  AuthMode,
  CapabilityState,
  ClockPort,
  IdFactoryPort,
  ProviderAuth,
  ProviderCapabilities,
  ProviderProfile,
  ProviderProfileDto,
  ProviderUi,
  ToolChoiceSupport,
} from '../types';

export const PROVIDER_SCHEMA = 'fastlda.ai.provider/v1' as const;

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_TOKENS = 2048;

export const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  tools: 'unverified',
  toolChoice: 'unverified',
  jsonSchema: 'unverified',
  vision: 'unverified',
  // 非流式请求（`stream:false`）是唯一实现路径，因此 streaming 只是"服务端声明"，不影响本版行为
  streaming: 'unverified',
};

export interface ProviderPreset {
  key: 'ollama' | 'lmstudio' | 'vllm' | 'openai';
  name: string;
  baseUrl: string;
  modelPlaceholder: string;
  authMode: AuthMode;
  capabilities: ProviderCapabilities;
  note: string;
}

/** 四种典型配置（04 §10.4 附录 A 的三个本地实例 + 一个在线实例） */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    key: 'ollama',
    name: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    modelPlaceholder: 'qwen3:8b',
    authMode: 'none',
    capabilities: {
      tools: 'unverified',
      // Ollama 的 OpenAI 兼容层**明确不支持 tool_choice**（04 §2.2a）
      toolChoice: 'none',
      jsonSchema: 'unverified',
      vision: 'unverified',
      streaming: 'verified',
    },
    note: '无需密钥；工具调用能力不稳定，优先走 JSON 计划通道',
  },
  {
    key: 'lmstudio',
    name: '本地 LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    modelPlaceholder: 'qwen2.5-7b-instruct',
    authMode: 'none',
    capabilities: {
      tools: 'unverified',
      toolChoice: 'unverified',
      jsonSchema: 'unverified',
      vision: 'unverified',
      streaming: 'verified',
    },
    note: '工具调用由文本解析回填，小模型可能解析失败并回落为纯文本',
  },
  {
    key: 'vllm',
    name: 'vLLM 服务（团队/进阶）',
    baseUrl: 'http://127.0.0.1:8000/v1',
    modelPlaceholder: 'Qwen2.5-14B-Instruct',
    authMode: 'bearer',
    capabilities: {
      tools: 'unverified',
      toolChoice: 'unverified',
      jsonSchema: 'unverified',
      vision: 'unsupported',
      streaming: 'verified',
    },
    note: '启动必须带 --enable-auto-tool-choice --tool-call-parser <name>',
  },
  {
    key: 'openai',
    name: '在线 OpenAI 兼容服务',
    baseUrl: 'https://api.openai.com/v1',
    modelPlaceholder: 'gpt-4o-mini',
    authMode: 'bearer',
    capabilities: {
      tools: 'verified',
      toolChoice: 'unverified',
      jsonSchema: 'unverified',
      vision: 'unverified',
      streaming: 'verified',
    },
    note: '数据会离开本机；请按组织的合规要求确认',
  },
];

/** `secret://<providerId>/apiKey` —— 配置表里只允许出现这个引用 */
export function secretRefFor(providerId: string): string {
  return `secret://${providerId}/apiKey`;
}

export function isSecretRef(value: unknown): boolean {
  return typeof value === 'string' && /^secret:\/\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(value);
}

/**
 * `baseUrl` 规范化（04 §4.2 字段规则第 1 条）：
 * `127.0.0.1:11434` → `http://127.0.0.1:11434/v1`；`http://x/v1/` → `http://x/v1`。
 * 拒绝：空、非 http(s)、含空格、带 query/hash。
 */
export function canonicalizeBaseUrl(input: string): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (raw.length === 0) {
    throw new AiError('AI_E_PROFILE_INVALID', '服务地址不能为空');
  }
  if (/\s/.test(raw)) {
    throw new AiError('AI_E_PROFILE_INVALID', '服务地址不能包含空格');
  }
  if (raw.includes('?') || raw.includes('#')) {
    throw new AiError('AI_E_PROFILE_INVALID', '服务地址不能带查询参数或锚点');
  }

  const withScheme = raw.includes('://') ? raw : `http://${raw}`;
  const match = /^(https?):\/\/([^/]+)(\/[^]*)?$/.exec(withScheme);
  if (match === null) {
    throw new AiError('AI_E_PROFILE_INVALID', '服务地址必须是 http(s) 地址');
  }
  const scheme = (match[1] ?? 'http').toLowerCase();
  const authority = match[2] ?? '';
  if (authority.length === 0) {
    throw new AiError('AI_E_PROFILE_INVALID', '服务地址缺少主机名');
  }

  let path = (match[3] ?? '').replace(/\/+$/, '');
  if (!/\/v1$/i.test(path)) {
    path = `${path}/v1`;
  }
  return `${scheme}://${authority}${path}`;
}

export interface ProviderValidationIssue {
  path: string;
  message: string;
}

export interface ProviderValidationResult {
  ok: boolean;
  issues: ProviderValidationIssue[];
}

const AUTH_MODES: readonly AuthMode[] = ['none', 'bearer', 'header'];
const CAPABILITY_STATES: readonly CapabilityState[] = ['verified', 'unsupported', 'unverified'];
const TOOL_CHOICE_STATES: readonly ToolChoiceSupport[] = ['none', 'auto', 'required', 'unverified'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** 结构 + 取值校验。返回**逐条可定位**的问题，供设置页就地高亮。 */
export function validateProviderProfile(input: unknown): ProviderValidationResult {
  const issues: ProviderValidationIssue[] = [];
  const push = (path: string, message: string): void => {
    issues.push({ path, message });
  };

  if (!isRecord(input)) {
    return { ok: false, issues: [{ path: '', message: '配置必须是对象' }] };
  }

  // 配置里出现密钥 = 程序缺陷（只允许 secretRef）
  try {
    assertNoSecretFields(input, 'ProviderProfile');
  } catch (error) {
    push('', redactText(error instanceof Error ? error.message : String(error)));
  }

  if (input.schema !== PROVIDER_SCHEMA) push('schema', `schema 必须是 ${PROVIDER_SCHEMA}`);
  if (typeof input.id !== 'string' || !/^prov_[A-Za-z0-9_-]{2,64}$/.test(input.id)) {
    push('id', 'id 必须形如 prov_xxxxxxxx');
  }
  if (typeof input.name !== 'string' || input.name.trim().length === 0 || input.name.length > 64) {
    push('name', '名称必填且不超过 64 字符');
  }
  if (input.kind !== 'openai-compatible') push('kind', '首版只支持 openai-compatible');
  if (typeof input.baseUrl !== 'string') {
    push('baseUrl', '服务地址必填');
  } else {
    try {
      const canonical = canonicalizeBaseUrl(input.baseUrl);
      if (canonical !== input.baseUrl) push('baseUrl', `服务地址必须是规范化形式（应为 ${canonical}）`);
    } catch (error) {
      push('baseUrl', error instanceof AiError ? error.message : '服务地址不合法');
    }
  }
  if (typeof input.model !== 'string' || input.model.trim().length === 0 || input.model.length > 128) {
    push('model', '模型名必填且不超过 128 字符');
  }

  if (!isRecord(input.auth)) {
    push('auth', 'auth 必填');
  } else {
    const mode = input.auth.mode;
    if (typeof mode !== 'string' || !AUTH_MODES.includes(mode as AuthMode)) {
      push('auth.mode', `auth.mode 必须是 ${AUTH_MODES.join('/')}`);
    } else if (mode !== 'none') {
      if (!isSecretRef(input.auth.secretRef)) push('auth.secretRef', '需要密钥的模式下 secretRef 必填且形如 secret://<providerId>/apiKey');
      if (mode === 'header' && (typeof input.auth.headerName !== 'string' || input.auth.headerName.trim().length === 0)) {
        push('auth.headerName', 'auth.mode=header 时必须给 headerName');
      }
    } else if (input.auth.secretRef !== null && input.auth.secretRef !== undefined) {
      push('auth.secretRef', 'auth.mode=none 时不应携带 secretRef');
    }
  }

  if (!isRecord(input.capabilities)) {
    push('capabilities', 'capabilities 必填');
  } else {
    for (const key of ['tools', 'jsonSchema', 'vision', 'streaming'] as const) {
      const value = input.capabilities[key];
      if (typeof value !== 'string' || !CAPABILITY_STATES.includes(value as CapabilityState)) {
        push(`capabilities.${key}`, `capabilities.${key} 必须是 ${CAPABILITY_STATES.join('/')}`);
      }
    }
    const toolChoice = input.capabilities.toolChoice;
    if (typeof toolChoice !== 'string' || !TOOL_CHOICE_STATES.includes(toolChoice as ToolChoiceSupport)) {
      push('capabilities.toolChoice', `capabilities.toolChoice 必须是 ${TOOL_CHOICE_STATES.join('/')}`);
    } else if (input.capabilities.tools === 'unsupported' && toolChoice !== 'none') {
      push('capabilities.toolChoice', 'tools 不支持时 toolChoice 必须为 none');
    }
  }

  if (!isRecord(input.params)) {
    push('params', 'params 必填');
  } else {
    const temperature = input.params.temperature;
    if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2)) {
      push('params.temperature', 'temperature 必须在 0..2');
    }
    const topP = input.params.topP;
    if (topP !== null && topP !== undefined && (typeof topP !== 'number' || !(topP > 0 && topP <= 1))) {
      push('params.topP', 'topP 必须是 null 或 0..1');
    }
    const maxTokens = input.params.maxTokens;
    if (!isInt(maxTokens) || maxTokens < 1 || maxTokens > 200_000) {
      push('params.maxTokens', 'maxTokens 必须是 1..200000 的整数');
    }
    const timeoutMs = input.params.timeoutMs;
    if (!isInt(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000) {
      push('params.timeoutMs', 'timeoutMs 必须是 1000..600000 的整数');
    }
    const maxRetries = input.params.maxRetries;
    if (!isInt(maxRetries) || maxRetries < 0 || maxRetries > 5) {
      push('params.maxRetries', 'maxRetries 必须是 0..5 的整数');
    }
    if (typeof input.params.parallelToolCalls !== 'boolean') {
      push('params.parallelToolCalls', 'parallelToolCalls 必须是布尔值（默认 false）');
    }
    const effort = input.params.reasoningEffort;
    if (effort !== null && effort !== undefined && !['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(effort))) {
      push('params.reasoningEffort', 'reasoningEffort 必须是 none、low、medium、high、xhigh、max 或 null');
    }
  }

  if (!isRecord(input.transport)) {
    push('transport', 'transport 必填');
  } else {
    if (input.transport.proxy !== 'system' && input.transport.proxy !== 'none') {
      push('transport.proxy', "transport.proxy 必须是 'system' 或 'none'");
    }
    if (typeof input.transport.verifyTLS !== 'boolean') {
      push('transport.verifyTLS', 'transport.verifyTLS 必须是布尔值');
    }
  }

  if (!isRecord(input.ui)) {
    push('ui', 'ui 必填');
  } else {
    if (typeof input.ui.imageSendingAllowed !== 'boolean') {
      push('ui.imageSendingAllowed', 'ui.imageSendingAllowed 必须是布尔值（默认 false）');
    }
    if (typeof input.ui.showAdvanced !== 'boolean') {
      push('ui.showAdvanced', 'ui.showAdvanced 必须是布尔值');
    }
  }

  if (!isInt(input.createdAtMs) || input.createdAtMs < 0) push('createdAtMs', 'createdAtMs 必须是非负整数');
  if (!isInt(input.updatedAtMs) || input.updatedAtMs < 0) push('updatedAtMs', 'updatedAtMs 必须是非负整数');

  return { ok: issues.length === 0, issues };
}

export interface CreateProviderInput {
  id?: string;
  name: string;
  baseUrl: string;
  model: string;
  authMode?: AuthMode;
  headerName?: string;
  capabilities?: Partial<ProviderCapabilities>;
  params?: Partial<ProviderProfile['params']>;
  transport?: Partial<ProviderProfile['transport']>;
  ui?: Partial<ProviderUi>;
}

export interface CreateProviderContext {
  ids: IdFactoryPort;
  clock: ClockPort;
}

/**
 * 由用户输入构造一个**规范、可直接落盘**的配置（不含密钥）。
 * 校验失败抛 `AI_E_PROFILE_INVALID`（消息里带第一条可定位问题）。
 */
export function createProviderProfile(input: CreateProviderInput, ctx: CreateProviderContext): ProviderProfile {
  const id = input.id ?? ctx.ids.next('prov');
  const now = ctx.clock.now();
  const authMode: AuthMode = input.authMode ?? (input.capabilities?.tools === 'verified' ? 'bearer' : 'none');

  const auth: ProviderAuth = {
    mode: authMode,
    secretRef: authMode === 'none' ? null : secretRefFor(id),
  };
  if (authMode === 'header') auth.headerName = input.headerName ?? 'api-key';

  const profile: ProviderProfile = {
    schema: PROVIDER_SCHEMA,
    id,
    name: input.name.trim(),
    kind: 'openai-compatible',
    baseUrl: canonicalizeBaseUrl(input.baseUrl),
    model: input.model.trim(),
    auth,
    capabilities: { ...DEFAULT_CAPABILITIES, ...(input.capabilities ?? {}) },
    params: {
      temperature: 0.2,
      topP: null,
      maxTokens: DEFAULT_MAX_TOKENS,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: 1,
      parallelToolCalls: false,
      reasoningEffort: null,
      ...(input.params ?? {}),
    },
    transport: {
      proxy: 'system',
      verifyTLS: true,
      ...(input.transport ?? {}),
    },
    ui: {
      imageSendingAllowed: false,
      showAdvanced: false,
      ...(input.ui ?? {}),
    },
    createdAtMs: now,
    updatedAtMs: now,
  };

  const result = validateProviderProfile(profile);
  if (!result.ok) {
    const first = result.issues[0];
    throw new AiError('AI_E_PROFILE_INVALID', first ? `配置不合法（${first.path}）：${first.message}` : '配置不合法');
  }
  return profile;
}

/** 局部更新：`id` / `schema` / `createdAtMs` 不可改（对齐 01 `E_IMMUTABLE_FIELD` 的语义） */
export interface UpdateProviderInput {
  name?: string;
  baseUrl?: string;
  model?: string;
  authMode?: AuthMode;
  headerName?: string;
  capabilities?: Partial<ProviderCapabilities>;
  params?: Partial<ProviderProfile['params']>;
  transport?: Partial<ProviderProfile['transport']>;
  ui?: Partial<ProviderUi>;
}

export function updateProviderProfile(
  current: ProviderProfile,
  patch: UpdateProviderInput,
  ctx: { clock: ClockPort },
): ProviderProfile {
  const authMode = patch.authMode ?? current.auth.mode;
  const next: ProviderProfile = {
    ...current,
    name: patch.name !== undefined ? patch.name.trim() : current.name,
    baseUrl: patch.baseUrl !== undefined ? canonicalizeBaseUrl(patch.baseUrl) : current.baseUrl,
    model: patch.model !== undefined ? patch.model.trim() : current.model,
    auth: {
      mode: authMode,
      secretRef: authMode === 'none' ? null : (current.auth.secretRef ?? secretRefFor(current.id)),
      ...(authMode === 'header' ? { headerName: patch.headerName ?? current.auth.headerName ?? 'api-key' } : {}),
    },
    capabilities: { ...current.capabilities, ...(patch.capabilities ?? {}) },
    params: { ...current.params, ...(patch.params ?? {}) },
    transport: { ...current.transport, ...(patch.transport ?? {}) },
    ui: { ...current.ui, ...(patch.ui ?? {}) },
    updatedAtMs: ctx.clock.now(),
  };

  const result = validateProviderProfile(next);
  if (!result.ok) {
    const first = result.issues[0];
    throw new AiError('AI_E_PROFILE_INVALID', first ? `配置不合法（${first.path}）：${first.message}` : '配置不合法');
  }
  return next;
}

/**
 * 渲染进程可见的 DTO（06 §5.4）：**永不携带密钥**，只告诉界面"是否已保存密钥"。
 * 注意 `secretRef` 保留 —— 它是引用而不是密钥本体，界面用它判断"该服务需要密钥"。
 */
export function toProviderDto(profile: ProviderProfile, hasSecret: boolean): ProviderProfileDto {
  const copy: ProviderProfile = {
    ...profile,
    auth: { ...profile.auth },
    capabilities: { ...profile.capabilities },
    params: { ...profile.params },
    transport: { ...profile.transport },
    ui: { ...profile.ui },
  };
  // 纵深防御：万一上游把密钥塞进了 name/model，也在出口处清掉
  copy.name = redactText(copy.name);
  copy.model = redactText(copy.model);
  return { profile: copy, hasSecret };
}

/** 日志用的最小投影：只留 providerId / model / host，避免把整份配置写进日志 */
export function providerForLog(profile: ProviderProfile): {
  providerId: string;
  model: string;
  host: string;
  authMode: AuthMode;
} {
  return {
    providerId: profile.id,
    model: profile.model,
    host: hostOnly(profile.baseUrl),
    authMode: profile.auth.mode,
  };
}

function hostOnly(baseUrl: string): string {
  const withoutScheme = baseUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const host = withoutScheme.split('/')[0] ?? '';
  return host.split('?')[0] ?? '';
}

/** 该配置是否需要密钥（决定"保存密钥"按钮是否显示） */
export function requiresSecret(profile: ProviderProfile): boolean {
  return profile.auth.mode !== 'none';
}
