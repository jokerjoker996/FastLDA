/**
 * AI 传输层错误码（04 §8 分两层：`AI_E_*` 只影响 AI 面板；内核错误码原样透传）。
 * 版本/预览/事务类错误**只用内核码**（E_REVISION_CONFLICT / E_PREVIEW_STALE / …），
 * AI 侧不得另造 `AI_E_REVISION_CONFLICT`。
 */

import { redactText } from './redact/redactor';

export const AI_ERROR_CODES = [
  'AI_E_NOT_CONFIGURED',
  'AI_E_DNS',
  'AI_E_NETWORK',
  'AI_E_PERMISSION_DENIED',
  'AI_E_AUTH',
  'AI_E_MODEL_NOT_FOUND',
  'AI_E_TIMEOUT',
  'AI_E_RATE_LIMIT',
  'AI_E_SERVER',
  'AI_E_CAPABILITY_MISSING',
  'AI_E_CANCELLED',
  'AI_E_BAD_RESPONSE',
  'AI_E_OUTPUT_TRUNCATED',
  'AI_E_CONTEXT_OVERFLOW',
  'AI_E_PLAN_INVALID',
  'AI_E_VALIDATION_FAILED',
  'AI_E_SECRET_UNAVAILABLE',
  'AI_E_SECRET_MISSING',
  'AI_E_IMAGE_NOT_ALLOWED',
  'AI_E_SCAD_UNAVAILABLE',
  'AI_E_SCAD_TIMEOUT',
  'AI_E_SCAD_FAILED',
  'AI_E_PROFILE_INVALID',
] as const;

export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

export interface AiErrorRefs {
  componentId?: string;
  param?: string;
  linkId?: string;
  relationId?: string;
  commandIndex?: number;
  commandType?: string;
}

export interface AiErrorDetail {
  httpStatus?: number;
  providerId?: string;
  model?: string;
  refs?: AiErrorRefs;
  /** 与内核 `CommandError.conflict` 同结构（原样透传，不改造）。 */
  conflict?: {
    expectedRevision: number;
    currentRevision: number;
    previewId?: string;
    changedComponentIds?: string[];
  };
  /** 内核错误码（如 E_UNKNOWN_COMPONENT），供界面跳转到具体部件。 */
  kernelCode?: string;
  hintKey?: string;
}

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly detail: AiErrorDetail;

  constructor(code: AiErrorCode, message: string, detail: AiErrorDetail = {}) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.detail = detail;
  }
}

export function isAiError(value: unknown): value is AiError {
  return value instanceof AiError;
}

/** 给渲染进程/日志用的错误载荷：message 一律再过一次脱敏（纵深防御）。 */
export interface AiErrorPayload {
  code: AiErrorCode | string;
  message: string;
  detail?: AiErrorDetail;
}

export function toAiErrorPayload(error: unknown): AiErrorPayload {
  if (error instanceof AiError) {
    const payload: AiErrorPayload = {
      code: error.code,
      message: redactText(error.message),
    };
    if (Object.keys(error.detail).length > 0) {
      payload.detail = error.detail;
    }
    return payload;
  }
  if (error instanceof Error) {
    return { code: 'AI_E_SERVER', message: redactText(error.message) };
  }
  return { code: 'AI_E_SERVER', message: '未知错误' };
}

/** 把任意抛出物转成 AiError（不让内层实现细节漏到界面）。 */
export function asAiError(error: unknown, fallbackCode: AiErrorCode): AiError {
  if (error instanceof AiError) return error;
  const message =
    error instanceof Error ? redactText(error.message) : typeof error === 'string' ? redactText(error) : '未知错误';
  return new AiError(fallbackCode, message);
}

/* ────────────────────────── HTTP / 网络失败分类（04 §8 A6–A9） ────────────────────────── */

/** 能力缺失时告诉界面该降级哪一项（04 §4.3 第 3 层「失败学习」）。 */
export type MissingCapability = 'tools' | 'toolChoice' | 'jsonSchema' | 'vision' | 'streaming';

export function capabilityLabel(capability: MissingCapability): string {
  switch (capability) {
    case 'tools':
      return '工具调用';
    case 'toolChoice':
      return '强制工具选择（tool_choice）';
    case 'jsonSchema':
      return '结构化 JSON 输出';
    case 'vision':
      return '图像输入';
    case 'streaming':
      return '流式输出';
    default:
      return String(capability);
  }
}

/**
 * 从 400/422 的错误摘要里识别"被拒绝的能力字段"。
 * 只读结构不看原文：`bodyHint` 必须是**已经脱敏并截断**的字符串。
 */
export function detectMissingCapability(bodyHint: string): MissingCapability | null {
  const hint = bodyHint.toLowerCase();
  if (hint.includes('tool_choice') || hint.includes('toolchoice')) return 'toolChoice';
  if (hint.includes('response_format') || hint.includes('json_schema') || hint.includes('json schema')) return 'jsonSchema';
  if (hint.includes('image_url') || hint.includes('vision')) return 'vision';
  if (hint.includes('tool_calls') || hint.includes('"tools"') || hint.includes('functions')) return 'tools';
  if (hint.includes('stream')) return 'streaming';
  return null;
}

/**
 * HTTP 状态码 → `AiError`。
 * | 状态 | 码 | 是否可重试 |
 * |---|---|---|
 * | 401 / 403 | `AI_E_AUTH` | 否 |
 * | 404（含 model 关键字） | `AI_E_MODEL_NOT_FOUND` | 否 |
 * | 404（其他） | `AI_E_MODEL_NOT_FOUND`（提示 baseUrl） | 否 |
 * | 408 / 504 | `AI_E_TIMEOUT` | 是 |
 * | 429 | `AI_E_RATE_LIMIT` | 是 |
 * | 400 / 422（能力字段被拒） | `AI_E_CAPABILITY_MISSING` | 否 |
 * | 400 / 422（其他） | `AI_E_BAD_RESPONSE` | 否 |
 * | ≥500 | `AI_E_SERVER` | 是 |
 */
export function classifyHttpStatus(status: number, bodyHint: string, model: string): AiError {
  const hint = bodyHint.toLowerCase();

  if (status === 401 || status === 403) {
    return new AiError('AI_E_AUTH', '密钥无效或已过期', { httpStatus: status, hintKey: 'help.ai.auth' });
  }

  if (status === 404) {
    const looksLikeModel = hint.includes('model') || (model.length > 0 && hint.includes(model.toLowerCase()));
    return new AiError(
      'AI_E_MODEL_NOT_FOUND',
      looksLikeModel ? `模型不存在：${redactText(model)}` : '接口地址不存在（请检查 baseUrl 是否以 /v1 结尾）',
      { httpStatus: status, model: redactText(model), hintKey: 'help.ai.modelNotFound' },
    );
  }

  if (status === 408 || status === 504) {
    return new AiError('AI_E_TIMEOUT', '服务响应超时', { httpStatus: status });
  }

  if (status === 429) {
    return new AiError('AI_E_RATE_LIMIT', '服务限流，请稍后重试', { httpStatus: status });
  }

  if (status === 400 || status === 422) {
    const capability = detectMissingCapability(hint);
    if (capability !== null) {
      return new AiError(
        'AI_E_CAPABILITY_MISSING',
        `该服务不支持${capabilityLabel(capability)}，已切换降级模式`,
        { httpStatus: status, hintKey: `help.ai.capability.${capability}` },
      );
    }
    return new AiError('AI_E_BAD_RESPONSE', '服务拒绝了本次请求（参数不被支持）', { httpStatus: status });
  }

  if (status >= 500) {
    return new AiError('AI_E_SERVER', '模型服务内部错误', { httpStatus: status });
  }

  return new AiError('AI_E_BAD_RESPONSE', `服务返回了未预期的状态码 ${status}`, { httpStatus: status });
}

/** 网络层异常 → `AiError`。只看 `name`/`code`/`message` 的结构关键字，不把原文写进消息。 */
export function classifyNetworkFailure(error: unknown, timedOut: boolean): AiError {
  if (timedOut) {
    return new AiError('AI_E_TIMEOUT', '请求超时，已取消');
  }

  const shape = readErrorShape(error);
  const haystack = `${shape.name} ${shape.code} ${shape.message}`.toLowerCase();

  if (shape.name === 'AbortError' || haystack.includes('aborted') || haystack.includes('cancelled')) {
    return new AiError('AI_E_CANCELLED', '请求已取消');
  }
  if (
    haystack.includes('enotfound') ||
    haystack.includes('eai_again') ||
    haystack.includes('getaddrinfo') ||
    haystack.includes('dns')
  ) {
    return new AiError('AI_E_DNS', '无法解析服务地址（请检查 baseUrl 与网络）');
  }
  if (haystack.includes('certificate') || haystack.includes('self signed') || haystack.includes('tls')) {
    return new AiError('AI_E_NETWORK', 'TLS 证书校验失败（代理或自签证书）');
  }
  if (
    haystack.includes('econnrefused') ||
    haystack.includes('econnreset') ||
    haystack.includes('etimedout') ||
    haystack.includes('fetch failed') ||
    haystack.includes('socket') ||
    haystack.includes('network')
  ) {
    return new AiError('AI_E_NETWORK', '网络不可用（本地服务可能未启动）');
  }
  return new AiError('AI_E_NETWORK', '无法连接到模型服务');
}

function readErrorShape(error: unknown): { name: string; code: string; message: string } {
  if (typeof error === 'object' && error !== null) {
    const record = error as { name?: unknown; code?: unknown; message?: unknown };
    return {
      name: typeof record.name === 'string' ? record.name : '',
      code: typeof record.code === 'string' ? record.code : '',
      message: typeof record.message === 'string' ? record.message : '',
    };
  }
  if (typeof error === 'string') return { name: '', code: '', message: error };
  return { name: '', code: '', message: '' };
}

/** 该错误是否值得自动重试一次（04 §4.2：默认 `maxRetries = 1`）。 */
export function isRetryable(code: AiErrorCode): boolean {
  return code === 'AI_E_TIMEOUT' || code === 'AI_E_RATE_LIMIT' || code === 'AI_E_SERVER' || code === 'AI_E_NETWORK';
}

/** 界面底栏一句话（≤24 字），不含任何响应原文。 */
export function transportErrorHint(code: string): string {
  switch (code) {
    case 'AI_E_NOT_CONFIGURED':
      return '尚未配置模型服务';
    case 'AI_E_DNS':
      return '地址无法解析';
    case 'AI_E_NETWORK':
      return '网络不可用';
    case 'AI_E_AUTH':
      return '密钥无效';
    case 'AI_E_MODEL_NOT_FOUND':
      return '模型或地址不存在';
    case 'AI_E_TIMEOUT':
      return '响应超时';
    case 'AI_E_RATE_LIMIT':
      return '服务限流';
    case 'AI_E_SERVER':
      return '模型服务错误';
    case 'AI_E_CAPABILITY_MISSING':
      return '服务能力不足，已降级';
    case 'AI_E_BAD_RESPONSE':
      return '响应无法解析';
    case 'AI_E_OUTPUT_TRUNCATED':
      return '模型输出被截断，未执行';
    case 'AI_E_CONTEXT_OVERFLOW':
      return '压缩后仍超上下文，请拆分任务';
    case 'AI_E_CANCELLED':
      return '已取消';
    case 'AI_E_PLAN_INVALID':
      return 'AI 计划未通过校验';
    case 'AI_E_VALIDATION_FAILED':
      return '设计校验未通过';
    case 'AI_E_SECRET_UNAVAILABLE':
      return '本机无法安全保存密钥';
    case 'AI_E_SECRET_MISSING':
      return '缺少密钥';
    case 'AI_E_IMAGE_NOT_ALLOWED':
      return '图像发送已关闭';
    case 'AI_E_PERMISSION_DENIED':
      return '该操作需要用户确认';
    case 'AI_E_PROFILE_INVALID':
      return '服务配置不合法';
    case 'AI_E_SCAD_UNAVAILABLE':
      return '定制几何不可用';
    case 'AI_E_SCAD_TIMEOUT':
      return '定制几何超时';
    case 'AI_E_SCAD_FAILED':
      return '定制几何失败';
    default:
      return 'AI 服务异常';
  }
}
