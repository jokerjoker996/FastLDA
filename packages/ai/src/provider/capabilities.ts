/**
 * 能力矩阵与降级决策（04 §4.3 / §4.5）。
 *
 * 为什么需要这条：Ollama 的 OpenAI 兼容层**明确不支持 `tool_choice`**，
 * LM Studio 的工具调用是从文本解析回填的，vLLM 需要启动参数才支持工具。
 * 因此"函数调用"不能当可靠契约：JSON 计划是兜底一等公民，
 * 三者都要落到同一个本地校验器与同一套统一命令。
 */

import type { ProviderCapabilities } from './profile';

/** 生成模式：决定走工具读+计划写、纯计划，还是只给文字建议。 */
export type AiGenerationMode = 'tools+plan' | 'plan' | 'advice';

export function decideGenerationMode(capabilities: ProviderCapabilities): AiGenerationMode {
  if (capabilities.jsonSchema === 'unsupported') return 'advice';
  if (capabilities.tools === 'verified') return 'tools+plan';
  return 'plan';
}

export function describeGenerationMode(mode: AiGenerationMode): string {
  if (mode === 'tools+plan') return '工具读取 + 命令计划（一条计划 = 一个事务）';
  if (mode === 'plan') return '命令计划模式（JSON，一条计划 = 一个事务）';
  return '只读建议模式：当前服务不支持结构化输出，只给参数建议，不产生可提交命令';
}

export interface CapabilityLearning {
  capabilities: ProviderCapabilities;
  degraded: { capability: keyof ProviderCapabilities; reason: string }[];
}

/**
 * 失败学习：运行期遇到 400/422 且错误文本指向某能力时，把该能力降级为 `unsupported`。
 * 只在**明确线索**下降级，避免把普通参数错误误判成能力缺失。
 */
export function learnCapabilitiesFromFailure(
  capabilities: ProviderCapabilities,
  httpStatus: number,
  bodyText: string,
): CapabilityLearning {
  const degraded: CapabilityLearning['degraded'] = [];
  const next: ProviderCapabilities = { ...capabilities };
  if (httpStatus !== 400 && httpStatus !== 422 && httpStatus !== 404) {
    return { capabilities: next, degraded };
  }
  const text = (bodyText || '').toLowerCase();
  if (text.indexOf('tool_choice') !== -1 && next.toolChoice !== 'none') {
    // 该类型里 `toolChoice` 没有 'unsupported' 取值（只有 none/auto/required/unverified），
    // 因此降级落点是**关闭强制工具选择**：改为 none，由提示词诱导工具调用。
    next.toolChoice = 'none';
    degraded.push({ capability: 'toolChoice', reason: '服务不接受 tool_choice 字段，已改为提示词诱导工具调用' });
  }
  if (
    (text.indexOf('response_format') !== -1 || text.indexOf('json_schema') !== -1 || text.indexOf('structured') !== -1) &&
    next.jsonSchema !== 'unsupported'
  ) {
    next.jsonSchema = 'unsupported';
    degraded.push({ capability: 'jsonSchema', reason: '服务不支持结构化输出，已切换为只读建议模式' });
  }
  if (
    (text.indexOf('image_url') !== -1 || text.indexOf('image input') !== -1 || text.indexOf('vision') !== -1) &&
    next.vision !== 'unsupported'
  ) {
    next.vision = 'unsupported';
    degraded.push({ capability: 'vision', reason: '服务不接受图像输入，本次回合不发送视口图像' });
  }
  if (text.indexOf('tool') !== -1 && text.indexOf('not supported') !== -1 && next.tools !== 'unsupported') {
    next.tools = 'unsupported';
    degraded.push({ capability: 'tools', reason: '服务不支持工具调用，已改为 JSON 计划模式' });
  }
  return { capabilities: next, degraded };
}

/** 本次请求是否带工具（Ollama 下仍可用 tools，只是不能指定 tool_choice）。 */
export function shouldSendTools(capabilities: ProviderCapabilities, mode: AiGenerationMode): boolean {
  return mode === 'tools+plan' && capabilities.tools !== 'unsupported';
}

/** 本次请求是否带 `tool_choice`（**只在 verified 时**发送，避免 Ollama 400）。 */
export function shouldSendToolChoice(capabilities: ProviderCapabilities): boolean {
  return capabilities.toolChoice === 'auto' || capabilities.toolChoice === 'required';
}

export function canSendImage(capabilities: ProviderCapabilities, grant: boolean): boolean {
  return grant && capabilities.vision !== 'unsupported';
}
