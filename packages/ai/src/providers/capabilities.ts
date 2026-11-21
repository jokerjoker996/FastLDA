/**
 * 能力矩阵与降级（04 §3.2 / §4.3 / §4.4）
 *
 * 核心事实（04 §2.2a，全部为官方文档已核实内容）：
 * - **Ollama 的 OpenAI 兼容层不支持 `tool_choice`**；
 * - **LM Studio 的工具调用由文本解析回填**，小模型经常解析失败；
 * - **vLLM 未加载 parser 时 `tool_choice` 直接 400**。
 *
 * 因此架构上不能把"函数调用"当可靠契约：`JSON 命令计划`是一等公民，
 * 工具调用只是更省 token 的一条路径。三态能力矩阵 + 失败学习决定走哪条。
 */

import type { MissingCapability } from '../errors';
import { capabilityLabel, detectMissingCapability, isAiError } from '../errors';
import type { CapabilityState, ProviderCapabilities, ToolChoiceSupport } from '../types';

/** 生成通道：读用工具、写用计划（04 §3.2 方案 C 推荐） */
export type GenerationMode = 'tool_calls' | 'json_plan' | 'text_only';

/**
 * 决定本次回合的生成通道。
 * 优先顺序（与 04 §4.5 降级矩阵一致）：
 * 1. 服务确认支持工具调用且 `toolChoice` 不是 `none` → `tool_calls`（更省 token）；
 * 2. 结构化 JSON 未被判定为 unsupported → `json_plan`（**兜底主通道**）；
 * 3. 两者都不可用 → `text_only`（只给参数建议，不产生任何可提交命令）。
 */
export function decideGenerationMode(capabilities: ProviderCapabilities): GenerationMode {
  const toolsUsable =
    capabilities.tools === 'verified' && capabilities.toolChoice !== 'none' && capabilities.toolChoice !== 'unverified';
  if (toolsUsable) return 'tool_calls';
  if (capabilities.jsonSchema !== 'unsupported') return 'json_plan';
  // 结构化输出确认不可用，但工具调用已验证：只能靠工具参数承载计划
  if (capabilities.tools === 'verified' && capabilities.toolChoice === 'none') return 'tool_calls';
  return 'text_only';
}

/** 界面上的模式标签（一行、不弹窗，04 §4.5） */
export function describeGenerationMode(mode: GenerationMode): string {
  switch (mode) {
    case 'tool_calls':
      return '工具调用模式';
    case 'json_plan':
      return 'JSON 计划模式';
    case 'text_only':
      return '只读建议模式';
    default:
      return String(mode);
  }
}

export interface CapabilityDegradation {
  capabilities: ProviderCapabilities
  /** 本次被降级的能力（用于日志与"该服务不支持 X，已切换为 Y"提示） */
  changed: MissingCapability[]
  /** 给界面的一句话 */
  message: string
}

function withCapability(
  capabilities: ProviderCapabilities,
  capability: MissingCapability,
): ProviderCapabilities {
  switch (capability) {
    case 'tools':
      return { ...capabilities, tools: 'unsupported', toolChoice: 'none' };
    case 'toolChoice':
      return { ...capabilities, toolChoice: 'none' };
    case 'jsonSchema':
      return { ...capabilities, jsonSchema: 'unsupported' };
    case 'vision':
      return { ...capabilities, vision: 'unsupported' };
    case 'streaming':
      return { ...capabilities, streaming: 'unsupported' };
    default:
      return capabilities;
  }
}

/**
 * 失败学习（04 §4.3 第 3 层）：运行期遇到 400/422 且错误指向
 * `tool_choice` / `response_format` / `image_url` 时，自动把对应能力降级。
 * 只处理 `AI_E_CAPABILITY_MISSING`，其余错误原样返回（能力不变）。
 */
export function degradeFromError(
  capabilities: ProviderCapabilities,
  error: unknown,
): CapabilityDegradation {
  if (!isAiError(error) || error.code !== 'AI_E_CAPABILITY_MISSING') {
    return { capabilities, changed: [], message: '' };
  }
  const hint = error.detail.hintKey ?? '';
  const capability =
    pickFromHintKey(hint) ?? detectMissingCapability(error.message) ?? null;
  if (capability === null) {
    return { capabilities, changed: [], message: '' };
  }
  const next = withCapability(capabilities, capability);
  const mode = decideGenerationMode(next);
  return {
    capabilities: next,
    changed: [capability],
    message: `该服务不支持${capabilityLabel(capability)}，已切换为${describeGenerationMode(mode)}`,
  };
}

function pickFromHintKey(hintKey: string): MissingCapability | null {
  if (hintKey.endsWith('.tools')) return 'tools';
  if (hintKey.endsWith('.toolChoice')) return 'toolChoice';
  if (hintKey.endsWith('.jsonSchema')) return 'jsonSchema';
  if (hintKey.endsWith('.vision')) return 'vision';
  if (hintKey.endsWith('.streaming')) return 'streaming';
  return null;
}

/** 设置页的三个复选框 → 能力三态（默认全部 unverified，勾选才 verified） */
export interface CapabilityToggles {
  tools: boolean
  jsonSchema: boolean
  vision: boolean
}

export function capabilitiesFromToggles(
  base: ProviderCapabilities,
  toggles: CapabilityToggles,
): ProviderCapabilities {
  const tools: CapabilityState = toggles.tools ? 'verified' : 'unverified';
  const toolChoice: ToolChoiceSupport = toggles.tools ? (base.toolChoice === 'none' ? 'none' : 'auto') : 'none';
  return {
    ...base,
    tools,
    toolChoice,
    jsonSchema: toggles.jsonSchema ? 'verified' : 'unverified',
    vision: toggles.vision ? 'verified' : base.vision === 'unsupported' ? 'unsupported' : 'unverified',
  };
}

export interface ProbeStep {
  id: 'connectivity' | 'jsonSchema' | 'tools' | 'vision'
  description: string
  /** 该步只探测什么能力；失败只降级这一项 */
  learns: MissingCapability | 'connectivity'
  /** 最便宜的先跑（04 §4.3 第 2 层：按最便宜顺序探测） */
  order: number
}

/**
 * 连接测试的探测顺序（最便宜的先跑）。
 * 图像能力**默认不探测**：需要用户勾选并同意发送（04 §4.3 / §5.5 硬规则 3）。
 */
export function createProbePlan(options: { probeVision?: boolean } = {}): ProbeStep[] {
  const steps: ProbeStep[] = [
    { id: 'connectivity', description: '单 token 纯文本请求，判定地址/密钥/模型是否存在', learns: 'connectivity', order: 0 },
    { id: 'jsonSchema', description: '最小 response_format.json_schema（{"ok":true}）', learns: 'jsonSchema', order: 1 },
    { id: 'tools', description: '带 1 个空参数工具，看是否返回 tool_calls', learns: 'tools', order: 2 },
  ];
  if (options.probeVision === true) {
    steps.push({ id: 'vision', description: '8×8 生成图探测图像输入能力', learns: 'vision', order: 3 });
  }
  return steps.sort((a, b) => a.order - b.order);
}
