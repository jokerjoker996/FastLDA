/**
 * 模型客户端：OpenAI 兼容 `POST {baseUrl}/chat/completions`（04 §3.1 方案 A：自研薄适配器）
 *
 * 为什么不用 `openai` Node SDK：本包要求**零运行时依赖**（06 §2.5 白名单之外一律视为未审批），
 * 且只需要一个端点 + 非流式响应；自己写 300–500 行可完全控住超时、取消、重试与脱敏。
 *
 * 本模块的"零环境全局"实现方式：
 * - 网络：`FetchLike` 由宿主注入（主进程用 `fetch`，测试用假实现）；
 * - 时钟：`ClockPort`；
 * - 计时器：`TimerPort`（超时与退避都用它，不直接调用 `setTimeout`）；
 * - 取消：`AbortFactoryPort` 可选注入，产生的 `signal` 原样透传给 fetch。
 *
 * 安全：`Authorization` 头**只出现在请求对象里**，不进日志、不进错误消息。
 */

import {
  AiError,
  asAiError,
  classifyHttpStatus,
  classifyNetworkFailure,
  isRetryable,
} from '../errors';
import { redactText } from '../redact/redactor';
import type { SafeLogger } from '../log/safe-logger';
import type {
  AbortFactoryPort,
  ChatCompletionResult,
  ChatMessage,
  ChatRequest,
  ClockPort,
  FetchLike,
  ProviderProfile,
  ReasoningEffort,
  TimerPort,
  ToolCallLike,
  ToolSchema,
} from '../types';
import { providerForLog } from '../providers/provider-profile';
import { readCompletionStream } from './stream-parser';
import { readTokenUsage } from './usage';
import { readReasoningContent } from './reasoning-content';

export interface ModelClient {
  chat(request: ChatRequest): Promise<ChatCompletionResult>
  /** 连接测试：最便宜的单 token 纯文本请求 */
  probe(profile: ProviderProfile, apiKey: string | null): Promise<ProbeOutcome>
}

export interface ProbeOutcome {
  ok: boolean
  status?: number
  latencyMs: number
  errorCode?: string
  /** 给人看的一句话（已脱敏，不含响应原文） */
  message: string
}

export interface ModelClientOptions {
  fetch: FetchLike
  clock: ClockPort
  timers: TimerPort
  logger: SafeLogger
  /** 可选注入；无注入时不发 `signal`（超时仍由计时器判定） */
  aborter?: AbortFactoryPort
}

const RETRY_BACKOFF_MS = 250;

export function createModelClient(options: ModelClientOptions): ModelClient {
  async function chat(request: ChatRequest): Promise<ChatCompletionResult> {
    const { profile } = request;
    const maxRetries = Math.max(0, profile.params.maxRetries);
    let attempt = 0;
    let lastError: AiError | null = null;

    while (attempt <= maxRetries) {
      attempt += 1;
      try {
        return await performChat(request);
      } catch (error) {
        const aiError = asAiError(error, 'AI_E_SERVER');
        lastError = aiError;
        options.logger.log({
          event: 'ai.model.call_failed',
          timestampMs: options.clock.now(),
          ...providerForLog(profile),
          code: aiError.code,
          status: aiError.detail.httpStatus,
          attempt,
        });
        if (!isRetryable(aiError.code) || attempt > maxRetries) {
          throw aiError;
        }
        await sleep(RETRY_BACKOFF_MS * attempt);
      }
    }

    throw lastError ?? new AiError('AI_E_SERVER', '模型调用失败');
  }

  async function performChat(request: ChatRequest): Promise<ChatCompletionResult> {
    const { profile, apiKey } = request;
    const url = `${profile.baseUrl}/chat/completions`;
    const startedAt = options.clock.now();

    const body = buildRequestBody(request);
    const headers = buildHeaders(profile, apiKey);
    const requestShape = {
      sentTools: Array.isArray(body.tools),
      sentToolChoice: request.toolChoice ?? 'none',
      sentJsonSchema: body.response_format?.type === 'json_schema',
      sentImage: containsImage(request.messages),
    };

    const aborter = request.signal === undefined ? options.aborter?.create() : undefined;
    const signal = request.signal ?? aborter?.signal;

    let timedOut = false;
    const timeoutMs = Math.max(1_000, profile.params.timeoutMs);
    let cancelTimer: () => void = () => undefined;

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      cancelTimer = options.timers.schedule(() => {
        timedOut = true;
        try {
          aborter?.abort('timeout');
        } catch {
          // abort 失败不影响超时判定
        }
        reject(new AiError('AI_E_TIMEOUT', '请求超时，已取消'));
      }, timeoutMs);
    });

    try {
      const response = await Promise.race([
        options.fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          ...(signal === undefined ? {} : { signal }),
        }),
        timeoutPromise,
      ]);

      if (!response.ok) {
        // 错误体只用于能力字段识别，且**必须**截断 + 脱敏后才允许离开本函数
        const rawText = await response.text();
        const hint = redactText(rawText, 512);
        if (request.responseFormat !== undefined && (response.status === 400 || response.status === 422)) {
          throw new AiError('AI_E_CAPABILITY_MISSING', '服务拒绝了 JSON Schema 结构化请求，可尝试 JSON Mode 回退', {
            httpStatus: response.status,
            hintKey: 'help.ai.capability.jsonSchema',
          });
        }
        throw classifyHttpStatus(response.status, hint, profile.model);
      }

      const contentType = response.headers?.get('content-type') ?? ''
      const canStream = (request.onToken !== undefined || request.onReasoning !== undefined) && body.stream === true && response.body && contentType.includes('text/event-stream')
      const parsed = canStream
        ? await readCompletionStream(response.body!, request.onToken ?? (() => undefined), request.onReasoning)
        : parseCompletion(await response.text(), profile.model);
      if (!canStream && parsed.reasoningContent) request.onReasoning?.(parsed.reasoningContent)
      const latencyMs = options.clock.now() - startedAt;
      options.logger.log({
        event: 'ai.model.call_ok',
        timestampMs: options.clock.now(),
        ...providerForLog(profile),
        latencyMs,
        status: response.status,
        promptTokens: parsed.usage.promptTokens,
        completionTokens: parsed.usage.completionTokens,
        cachedTokens: parsed.usage.cachedTokens,
        responseModel: parsed.responseModel,
        toolCallCount: parsed.toolCalls.length,
      });

      return { ...parsed, status: response.status, latencyMs, requestShape };
    } catch (error) {
      if (error instanceof AiError) throw error;
      throw classifyNetworkFailure(error, timedOut);
    } finally {
      cancelTimer();
    }
  }

  async function sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      options.timers.schedule(resolve, ms);
    });
  }

  async function probe(profile: ProviderProfile, apiKey: string | null): Promise<ProbeOutcome> {
    const startedAt = options.clock.now();
    try {
      const result = await chat({
        profile: {
          ...profile,
          // 探测只花 1 个 token（04 §4.3 第 2 层"最便宜顺序探测"）
          params: { ...profile.params, maxTokens: 1, maxRetries: 0 },
        },
        apiKey,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return {
        ok: true,
        status: result.status,
        latencyMs: result.latencyMs,
        message: `连接正常（${result.latencyMs} ms）`,
      };
    } catch (error) {
      const aiError = asAiError(error, 'AI_E_SERVER');
      return {
        ok: false,
        status: aiError.detail.httpStatus,
        latencyMs: options.clock.now() - startedAt,
        errorCode: aiError.code,
        message: redactText(aiError.message, 200),
      };
    }
  }

  return { chat, probe };
}

/* ────────────────────────── 请求构造 ────────────────────────── */

interface ChatRequestBody {
  model: string
  messages: { role: string; content: unknown; tool_call_id?: string; tool_calls?: ToolCallLike[]; name?: string }[]
  temperature: number
  max_tokens: number
  stream: boolean
  top_p?: number
  tools?: ToolSchema[]
  tool_choice?: string
  parallel_tool_calls?: boolean
  reasoning_effort?: ReasoningEffort
  thinking?: { type: 'enabled' | 'disabled' }
  response_format?:
    | { type: 'json_object' }
    | { type: 'json_schema'; json_schema: { name: string; schema: Record<string, unknown>; strict: boolean } }
}

function buildRequestBody(request: ChatRequest): ChatRequestBody {
  const { profile } = request;
  const body: ChatRequestBody = {
    model: profile.model,
    messages: request.messages.map((message) => toWireMessage(message)),
    temperature: profile.params.temperature,
    max_tokens: Math.max(1, Math.min(request.maxTokens ?? profile.params.maxTokens, profile.params.maxTokens)),
    stream: (request.onToken !== undefined || request.onReasoning !== undefined) && profile.capabilities.streaming !== 'unsupported',
  };

  if (profile.params.topP !== null) body.top_p = profile.params.topP;
  const effort = profile.params.reasoningEffort;
  if (effort != null) {
    body.reasoning_effort = effort;
    body.thinking = { type: effort === 'none' ? 'disabled' : 'enabled' };
  } else if (profile.model === 'step-5') {
    // 默认保留服务推理档位，但显式请求可展示的思考内容；none 仍会禁用。
    body.thinking = { type: 'enabled' };
  }

  if (request.tools !== undefined && request.tools.length > 0) {
    body.tools = request.tools;
    // 只有明确支持 tool_choice 的服务才发该字段（Ollama 不支持，vLLM 未配 parser 会 400）
    if (request.toolChoice !== undefined && profile.capabilities.toolChoice !== 'none') {
      body.tool_choice = request.toolChoice;
    }
    // 只有明确需要并行时才发送；很多兼容服务会拒绝未知的 false 可选字段。
    if (profile.params.parallelToolCalls) body.parallel_tool_calls = true;
  }

  if (request.responseFormat !== undefined) {
    body.response_format = request.responseFormat.type === 'json_object'
      ? { type: 'json_object' }
      : {
          type: 'json_schema',
          json_schema: {
            name: request.responseFormat.name,
            schema: request.responseFormat.schema,
            // 未显式要求时保持旧服务的非严格行为；严格模式由具体请求选择。
            strict: request.responseFormat.strict ?? false,
          },
        };
  }

  return body;
}

function toWireMessage(message: ChatMessage): ChatRequestBody['messages'][number] {
  const out: ChatRequestBody['messages'][number] = { role: message.role, content: message.content };
  if (message.tool_call_id !== undefined) out.tool_call_id = message.tool_call_id;
  if (message.tool_calls !== undefined) out.tool_calls = message.tool_calls;
  if (message.name !== undefined) out.name = message.name;
  return out;
}

function containsImage(messages: ChatMessage[]): boolean {
  return messages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url'),
  );
}

function buildHeaders(profile: ProviderProfile, apiKey: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };

  if (profile.auth.mode === 'bearer') {
    if (typeof apiKey === 'string' && apiKey.length > 0) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    return headers;
  }

  if (profile.auth.mode === 'header') {
    const name = profile.auth.headerName ?? 'api-key';
    if (typeof apiKey === 'string' && apiKey.length > 0) {
      headers[name.toLowerCase()] = apiKey;
    }
  }
  return headers;
}

/* ────────────────────────── 响应解析 ────────────────────────── */

interface ParsedCompletion {
  content: string
  reasoningContent?: string
  toolCalls: ToolCallLike[]
  finishReason: string | null
  responseModel: string | null
  usage: ChatCompletionResult['usage']
}

export function parseCompletion(rawText: string, model: string): ParsedCompletion {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new AiError('AI_E_BAD_RESPONSE', '服务返回的不是 JSON（可能命中了代理错误页）');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new AiError('AI_E_BAD_RESPONSE', '服务返回结构不符合 Chat Completions 协议');
  }

  const record = parsed as Record<string, unknown>;
  if (typeof record.error === 'object' && record.error !== null) {
    const message = (record.error as { message?: unknown }).message;
    throw new AiError('AI_E_BAD_RESPONSE', `模型返回错误：${redactText(String(message ?? ''), 200)}`);
  }

  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new AiError('AI_E_BAD_RESPONSE', `模型 ${redactText(model)} 未返回任何选项`);
  }
  const choice = choices[0] as Record<string, unknown>;
  const message = (choice.message ?? {}) as Record<string, unknown>;

  const content = readContent(message.content);
  const toolCalls = readToolCalls(message.tool_calls);
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : null;
  const reasoningContent = readReasoningContent(message.reasoning_content ?? message.reasoning ?? choice.reasoning_content);

  return {
    content,
    ...(reasoningContent ? { reasoningContent } : {}),
    toolCalls,
    finishReason,
    responseModel: typeof record.model === 'string' && record.model.trim() ? record.model.trim() : null,
    usage: readTokenUsage(record.usage),
  };
}

function readContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (typeof part === 'object' && part !== null) {
          const text = (part as { text?: unknown }).text;
          if (typeof text === 'string') return text;
        }
        return '';
      })
      .join('');
  }
  if (value === null || value === undefined) return '';
  return '';
}

function readToolCalls(value: unknown): ToolCallLike[] {
  if (!Array.isArray(value)) return [];
  const calls: ToolCallLike[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const fn = (record.function ?? {}) as Record<string, unknown>;
    const name = typeof fn.name === 'string' ? fn.name : '';
    if (name.length === 0) continue;
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
    calls.push({
      id: typeof record.id === 'string' ? record.id : `call_${calls.length}`,
      type: 'function',
      function: { name, arguments: args },
    });
  }
  return calls;
}
