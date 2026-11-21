/**
 * 模型服务客户端（**主进程唯一出网者**的纯逻辑内核）。
 *
 * 唯一出站协议：`POST {baseUrl}/chat/completions`（OpenAI 兼容，04 §3.1 方案 A）。
 * 差异用"能力矩阵 + 降级"消化，不为每家写一套 SDK。
 *
 * 安全规则（04 §5.8）：
 *  - 密钥只出现在请求头，且**不进日志、不进异常文本、不进上下文包**；
 *  - 请求/响应原文一律不记录（日志只记 providerId / model / host / 状态码 / 耗时 / token 用量）；
 *  - 超时与取消必须可终止，且结束后不残留请求（验收 A9）。
 */

import type { Clock } from '../contract/ids';
import type { AiLogEvent, FetchLike, FetchResponseLike, LoggerPort } from '../contract/ports';
import type { Redactor } from '../redact/redactor';
import { hostOnly } from '../redact/redactor';
import { AiError, asAiError } from '../errors';
import { cancelTimer, createAbortController, resolveGlobalFetch, startTimer } from '../runtime/globals';
import type { ProviderProfile } from './profile';
import { chatCompletionsUrl } from './profile';
import { learnCapabilitiesFromFailure, shouldSendToolChoice } from './capabilities';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: ChatRole;
  content: string | ChatContentPart[];
  tool_call_id?: string;
  name?: string;
}

export interface ChatToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type RequestPurpose = 'read' | 'plan' | 'repair' | 'probe' | 'advice';

export interface ModelRequest {
  profile: ProviderProfile;
  messages: ChatMessage[];
  purpose: RequestPurpose;
  tools?: ChatToolDefinition[];
  toolChoice?: 'auto' | 'required' | 'none';
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  /** 仅在本次调用栈内出现；用后不再引用（不缓存、不写日志）。 */
  apiKey?: string | null;
  maxTokensOverride?: number;
}

export interface ModelResponse {
  content: string;
  toolCalls: ChatToolCall[];
  httpStatus: number;
  durationMs: number;
  model: string;
  finishReason: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null };
  /** 服务返回里指向能力缺失的线索（供上层做失败学习）。 */
  capabilityHint: string | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  code: string | null;
  message: string;
  httpStatus: number | null;
  latencyMs: number;
}

export interface ModelClient {
  request(input: ModelRequest): Promise<ModelResponse>;
  /** 连接测试：只区分"地址错 / 密钥错 / 模型不存在 / 超时 / 正常"，不宣称模型适合几何任务。 */
  testConnection(profile: ProviderProfile, apiKey: string | null): Promise<ConnectionTestResult>;
}

export interface ModelClientDeps {
  clock: Clock;
  logger: LoggerPort;
  redactor: Redactor;
  /** 注入 fetch；未注入时尝试宿主 globalThis.fetch。 */
  fetch?: FetchLike | null;
  /** 单次请求总超时上限（含重试）；防止 UI 永久等待。 */
  hardTimeoutMs?: number;
}

const DEFAULT_HARD_TIMEOUT_MS = 300000;

function log(deps: ModelClientDeps, event: AiLogEvent): void {
  deps.logger.log(event);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function raceWithTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = startTimer(() => {
      if (done) return;
      done = true;
      reject(new AiError('AI_E_TIMEOUT', `模型服务在 ${timeoutMs}ms 内未响应`));
    }, timeoutMs);
    work.then(
      (value) => {
        if (done) return;
        done = true;
        cancelTimer(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (done) return;
        done = true;
        cancelTimer(timer);
        reject(error);
      },
    );
  });
}

/** 网络层异常 → AI 错误码（DNS / 取消 / 其它）。 */
export function classifyTransportError(error: unknown): AiError {
  if (error instanceof AiError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : '';
  if (name === 'AbortError' || /aborted|cancell?ed/i.test(message)) {
    return new AiError('AI_E_CANCELLED', '请求已取消', {});
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|dns|name resolution|failed to fetch|fetch failed/i.test(message)) {
    return new AiError('AI_E_DNS', '无法解析或连不上该服务地址，请检查 baseUrl 与本机网络');
  }
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|socket hang up/i.test(message)) {
    return new AiError('AI_E_DNS', '服务未监听该地址（本地服务是否已启动？）');
  }
  return new AiError('AI_E_SERVER', '请求模型服务失败');
}

/** HTTP 状态码 → AI 错误码（错误文本只用于能力线索，不回显给用户）。 */
export function classifyHttpStatus(status: number, bodyText: string, model: string): AiError {
  if (status === 401 || status === 403) {
    return new AiError('AI_E_AUTH', '密钥无效或已过期，请在设置中重新填写', { httpStatus: status });
  }
  if (status === 404) {
    const looksLikeEndpoint = /endpoint|route|not found/i.test(bodyText) && !/model/i.test(bodyText);
    if (looksLikeEndpoint) {
      return new AiError('AI_E_BAD_RESPONSE', '服务地址不存在：请确认 baseUrl 是否包含正确的 /v1 路径', {
        httpStatus: status,
      });
    }
    return new AiError('AI_E_MODEL_NOT_FOUND', `模型 "${model}" 不存在或未加载，请确认模型名`, {
      httpStatus: status,
      model,
    });
  }
  if (status === 429) {
    return new AiError('AI_E_RATE_LIMIT', '服务限流，请稍后重试', { httpStatus: status });
  }
  if (status === 400 || status === 422) {
    const lower = (bodyText || '').toLowerCase();
    if (
      lower.indexOf('tool_choice') !== -1 ||
      lower.indexOf('response_format') !== -1 ||
      lower.indexOf('json_schema') !== -1 ||
      lower.indexOf('image_url') !== -1
    ) {
      return new AiError('AI_E_CAPABILITY_MISSING', '该服务不支持本次请求的能力（工具调用/结构化输出/图像）', {
        httpStatus: status,
      });
    }
    return new AiError('AI_E_BAD_RESPONSE', '服务拒绝了本次请求参数（400/422）', { httpStatus: status });
  }
  if (status >= 500) {
    return new AiError('AI_E_SERVER', '模型服务内部错误（5xx）', { httpStatus: status });
  }
  return new AiError('AI_E_BAD_RESPONSE', `模型服务返回了未预期的状态码 ${status}`, { httpStatus: status });
}

function isRetryable(error: AiError): boolean {
  return error.code === 'AI_E_TIMEOUT' || error.code === 'AI_E_SERVER' || error.code === 'AI_E_DNS';
}

interface WireBody {
  [key: string]: unknown;
}

function buildWireBody(input: ModelRequest): WireBody {
  const profile = input.profile;
  const body: WireBody = {
    model: profile.model,
    messages: input.messages.map((message) => toWireMessage(message)),
    temperature: profile.params.temperature,
    max_tokens: input.maxTokensOverride ?? profile.params.maxTokens,
    stream: false,
  };
  if (profile.params.topP !== null) body.top_p = profile.params.topP;
  if (input.tools && input.tools.length > 0) {
    body.tools = input.tools;
    body.parallel_tool_calls = profile.params.parallelToolCalls === true;
    if (input.toolChoice && shouldSendToolChoice(profile.capabilities)) {
      body.tool_choice = input.toolChoice;
    }
  }
  if (input.jsonSchema && profile.capabilities.jsonSchema !== 'unsupported') {
    body.response_format = {
      type: 'json_schema',
      json_schema: { name: input.jsonSchema.name, schema: input.jsonSchema.schema, strict: false },
    };
  }
  return body;
}

function toWireMessage(message: ChatMessage): WireBody {
  const wire: WireBody = { role: message.role };
  if (typeof message.content === 'string') {
    wire.content = message.content;
  } else {
    wire.content = message.content.map((part) => {
      if (part.type === 'text') return { type: 'text', text: part.text };
      return { type: 'image_url', image_url: { url: part.image_url.url } };
    });
  }
  if (message.tool_call_id !== undefined) wire.tool_call_id = message.tool_call_id;
  if (message.name !== undefined) wire.name = message.name;
  return wire;
}

function buildHeaders(profile: ProviderProfile, apiKey: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  const key = typeof apiKey === 'string' ? apiKey : '';
  if (key.length === 0) return headers;
  if (profile.auth.mode === 'bearer') {
    headers.authorization = `Bearer ${key}`;
  } else if (profile.auth.mode === 'header') {
    headers['x-api-key'] = key;
  }
  return headers;
}

interface ParsedCompletion {
  content: string;
  toolCalls: ChatToolCall[];
  model: string;
  finishReason: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null };
}

function parseCompletion(payload: unknown, fallbackModel: string): ParsedCompletion {
  const root = asRecord(payload);
  if (!root) throw new AiError('AI_E_BAD_RESPONSE', '服务返回的不是 JSON 对象');
  const choices = asArray(root.choices);
  const first = asRecord(choices.length > 0 ? choices[0] : null);
  if (!first) throw new AiError('AI_E_BAD_RESPONSE', '服务返回缺少 choices');
  const message = asRecord(first.message);
  if (!message) throw new AiError('AI_E_BAD_RESPONSE', '服务返回缺少 message');

  let content = '';
  const rawContent = message.content;
  if (typeof rawContent === 'string') {
    content = rawContent;
  } else {
    for (const part of asArray(rawContent)) {
      const record = asRecord(part);
      if (!record) continue;
      const text = asString(record.text);
      if (text !== null) content += text;
    }
  }

  const toolCalls: ChatToolCall[] = [];
  for (const rawCall of asArray(message.tool_calls)) {
    const call = asRecord(rawCall);
    if (!call) continue;
    const fn = asRecord(call.function);
    if (!fn) continue;
    const name = asString(fn.name) ?? '';
    const args = asString(fn.arguments) ?? '';
    const id = asString(call.id) ?? `call_${toolCalls.length}`;
    if (name.length > 0) toolCalls.push({ id, name, arguments: args });
  }

  const usageRecord = asRecord(root.usage);
  const usage = {
    promptTokens: usageRecord ? asNumberOrNull(usageRecord.prompt_tokens) : null,
    completionTokens: usageRecord ? asNumberOrNull(usageRecord.completion_tokens) : null,
  };

  return {
    content,
    toolCalls,
    model: asString(root.model) ?? fallbackModel,
    finishReason: asString(first.finish_reason),
    usage,
  };
}

/** 从响应文本里找"能力缺失"线索（用于失败学习，不回显原文）。 */
function findCapabilityHint(bodyText: string): string | null {
  const lower = (bodyText || '').toLowerCase();
  if (lower.indexOf('tool_choice') !== -1) return 'tool_choice';
  if (lower.indexOf('response_format') !== -1 || lower.indexOf('json_schema') !== -1) return 'response_format';
  if (lower.indexOf('image_url') !== -1 || lower.indexOf('vision') !== -1) return 'image_url';
  return null;
}

export function createModelClient(deps: ModelClientDeps): ModelClient {
  const hardTimeoutMs = deps.hardTimeoutMs ?? DEFAULT_HARD_TIMEOUT_MS;

  async function attemptOnce(input: ModelRequest): Promise<ModelResponse> {
    const fetcher: FetchLike | null = deps.fetch ?? resolveGlobalFetch();
    if (!fetcher) {
      throw new AiError('AI_E_SERVER', '当前环境没有可用的 fetch（主进程需注入网络实现）');
    }
    const profile = input.profile;
    const url = chatCompletionsUrl(profile.baseUrl);
    const headers = buildHeaders(profile, input.apiKey);
    const bodyText = JSON.stringify(buildWireBody(input));
    const controller = createAbortController();
    const startedAt = deps.clock();
    const timeoutMs = Math.min(profile.params.timeoutMs, hardTimeoutMs);

    let response: FetchResponseLike;
    try {
      const pending = fetcher(url, {
        method: 'POST',
        headers,
        body: bodyText,
        signal: controller ? controller.signal : undefined,
      });
      response = await raceWithTimeout(pending, timeoutMs);
    } catch (error) {
      // 超时同时尽力中断底层请求，避免取消后残留（验收 A9）
      if (controller) {
        try {
          controller.abort();
        } catch (_abortError) {
          /* 忽略：中断是尽力而为 */
        }
      }
      throw classifyTransportError(error);
    }

    const durationMs = deps.clock() - startedAt;
    let rawText = '';
    try {
      rawText = await raceWithTimeout(response.text(), timeoutMs);
    } catch (error) {
      throw classifyTransportError(error);
    }

    if (!response.ok) {
      const failure = classifyHttpStatus(response.status, rawText, profile.model);
      log(deps, {
        atMs: deps.clock(),
        kind: 'ai.request.failed',
        fields: {
          providerId: profile.id,
          model: profile.model,
          host: hostOnly(profile.baseUrl),
          purpose: input.purpose,
          httpStatus: response.status,
          durationMs,
          code: failure.code,
          capabilityHint: findCapabilityHint(rawText),
        },
      });
      throw failure;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawText) as unknown;
    } catch (_parseError) {
      throw new AiError('AI_E_BAD_RESPONSE', '服务返回内容不是合法 JSON');
    }
    const parsed = parseCompletion(payload, profile.model);
    log(deps, {
      atMs: deps.clock(),
      kind: 'ai.request.ok',
      fields: {
        providerId: profile.id,
        model: parsed.model,
        host: hostOnly(profile.baseUrl),
        purpose: input.purpose,
        httpStatus: response.status,
        durationMs,
        toolCalls: parsed.toolCalls.length,
        promptTokens: parsed.usage.promptTokens,
        completionTokens: parsed.usage.completionTokens,
      },
    });

    return {
      content: parsed.content,
      toolCalls: parsed.toolCalls,
      httpStatus: response.status,
      durationMs,
      model: parsed.model,
      finishReason: parsed.finishReason,
      usage: parsed.usage,
      capabilityHint: null,
    };
  }

  async function request(input: ModelRequest): Promise<ModelResponse> {
    const maxRetries = Math.max(0, Math.min(3, input.profile.params.maxRetries));
    const maxAttempts = maxRetries + 1;
    let lastError: AiError | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await attemptOnce(input);
      } catch (error) {
        const failure = asAiError(error, 'AI_E_SERVER');
        lastError = failure;
        if (!isRetryable(failure) || attempt === maxAttempts) throw failure;
      }
    }
    throw lastError ?? new AiError('AI_E_SERVER', '请求模型服务失败');
  }

  async function testConnection(profile: ProviderProfile, apiKey: string | null): Promise<ConnectionTestResult> {
    const startedAt = deps.clock();
    try {
      await request({
        profile,
        purpose: 'probe',
        maxTokensOverride: 1,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return {
        ok: true,
        code: null,
        message: '连接正常（仅说明连通与最小组件可用，不代表模型适合几何任务）',
        httpStatus: 200,
        latencyMs: deps.clock() - startedAt,
      };
    } catch (error) {
      const failure = asAiError(error, 'AI_E_SERVER');
      return {
        ok: false,
        code: failure.code,
        message: failure.message,
        httpStatus: failure.detail.httpStatus ?? null,
        latencyMs: deps.clock() - startedAt,
      };
    }
  }

  return { request, testConnection };
}

/** 供上层做失败学习：把一次失败应用到能力矩阵（不写配置，由调用方决定是否持久化）。 */
export function applyCapabilityLearning(
  profile: ProviderProfile,
  httpStatus: number,
  bodyText: string,
): { profile: ProviderProfile; degraded: { capability: string; reason: string }[] } {
  const learning = learnCapabilitiesFromFailure(profile.capabilities, httpStatus, bodyText);
  return {
    profile: { ...profile, capabilities: learning.capabilities },
    degraded: learning.degraded.map((item) => ({ capability: String(item.capability), reason: item.reason })),
  };
}
