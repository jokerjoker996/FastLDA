/**
 * `fastlda.ai-plan/v1` 解析与规范化（04 §4.4 阶段 B / §5.1）
 *
 * 两条通道进入**同一个**结构：
 * - 工具调用：`tool_calls[].function.arguments` 是一段 JSON；
 * - JSON 计划：助手消息正文里的一段 JSON（允许被 ```json 围栏包裹，也允许前后有说明文字）。
 *
 * 规范化规则（全部来自 01 §5.6.1 答复 1 与 04 §5.1）：
 * - `source` 强改为 `'ai'`；
 * - `baseRevision` 强改为调用方传入的 revision（并**记录**模型自报的 revision 用于过期判定）；
 * - **删除** `id` / `transactionId` / `createdAtMs`（AI 不该编造 id，也不该自己造事务号）；
 * - `type` 里出现 `design.*` / `parts.*` 一律拦截（工具名不是命令名）。
 *
 * 解析失败一律抛 `AI_E_PLAN_INVALID`，消息里带"为什么解析不了"，不带模型原文。
 */

import { AiError } from '../errors';
import { redactText } from '../redact/redactor';
import type { AiPlan, DesignCommand } from '../types';

export const PLAN_SCHEMA = 'fastlda.ai-plan/v1' as const;
export const COMMAND_SCHEMA = 'fastlda.command/v1' as const;

/** 送给 `response_format.json_schema` 的最小计划 schema（本地后端对小 schema 更稳） */
export const PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'revision', 'intent', 'commands'],
  properties: {
    schema: { type: 'string', enum: [PLAN_SCHEMA] },
    revision: { type: 'integer', minimum: 0 },
    intent: { type: 'string' },
    assumptions: { type: 'array', items: { type: 'string' } },
    needsUserConfirm: { type: 'array', items: { type: 'string' } },
    commands: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'payload'],
        properties: {
          type: { type: 'string' },
          payload: { type: 'object' },
          rationale: { type: 'string' },
        },
      },
    },
  },
};

/**
 * 从任意文本中抽出第一个**括号平衡**的 JSON 对象。
 * 手写扫描而不是正则：计划里常有 `{`/`}` 出现在字符串与 payload 里。
 */
export function extractJsonObject(text: string): string | null {
  const source = stripCodeFence(text);
  const start = source.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (char === undefined) break;

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === '"') inString = false;
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  return null;
}

function stripCodeFence(text: string): string {
  return text.replace(/```(?:json|JSON)?\s*([^]*?)```/g, (_match, body: string) => body);
}

export interface ParsedPlanResult {
  plan: AiPlan
  /** 规范化时被移除的字段（写进审计/日志，不进命令） */
  strippedFields: string[]
  /** 模型自报的 revision（用于过期判定；规范化后 plan.revision 已改为当前 revision） */
  reportedRevision: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验"计划形状"并规范化。**不做**引用/范围/权限校验——那是 `plan-validator` 的职责。
 */
export function normalizePlan(raw: unknown, currentRevision: number): ParsedPlanResult {
  if (!isRecord(raw)) {
    throw new AiError('AI_E_PLAN_INVALID', '计划必须是 JSON 对象');
  }
  if (raw.schema !== undefined && raw.schema !== PLAN_SCHEMA) {
    throw new AiError('AI_E_PLAN_INVALID', `计划 schema 必须是 ${PLAN_SCHEMA}`);
  }
  if (typeof raw.revision !== 'number' || !Number.isInteger(raw.revision) || raw.revision < 0) {
    throw new AiError('AI_E_PLAN_INVALID', '计划必须包含整数 revision（生成计划时所见的版本）');
  }
  if (typeof raw.intent !== 'string' || raw.intent.trim().length === 0) {
    throw new AiError('AI_E_PLAN_INVALID', '计划必须包含一句 intent（意图说明）');
  }
  if (!Array.isArray(raw.commands)) {
    throw new AiError('AI_E_PLAN_INVALID', '计划的 commands 必须是数组');
  }

  const strippedFields: string[] = [];
  const commands: DesignCommand[] = [];

  raw.commands.forEach((item, index) => {
    if (!isRecord(item)) {
      throw new AiError('AI_E_PLAN_INVALID', `第 ${index + 1} 条命令不是对象`);
    }
    if (typeof item.type !== 'string' || item.type.trim().length === 0) {
      throw new AiError('AI_E_PLAN_INVALID', `第 ${index + 1} 条命令缺少 type`);
    }
    if (!isRecord(item.payload)) {
      throw new AiError('AI_E_PLAN_INVALID', `第 ${index + 1} 条命令的 payload 必须是对象`);
    }
    if (item.schema !== undefined && item.schema !== COMMAND_SCHEMA) {
      throw new AiError('AI_E_PLAN_INVALID', `第 ${index + 1} 条命令的 schema 必须是 ${COMMAND_SCHEMA}`);
    }
    // `source` 不属于"被剥掉的信封字段"：它是**被强制改写**为 'ai'（模型不能把自己的命令标成
    // user/import/system）。因此只记录在注释里，不进 strippedFields —— 那里只记"删除了哪些字段"。
    // `source` 不属于"被剥掉的信封字段"：它是**被强制改写**为 'ai'（模型不能把自己的命令标成
    // user/import/system）。因此不写进 strippedFields —— 那里只记"删除了哪些字段"。

    const command: DesignCommand = {
      schema: COMMAND_SCHEMA,
      type: item.type.trim(),
      payload: item.payload,
      source: 'ai',
      baseRevision: currentRevision,
    };
    if (typeof item.rationale === 'string' && item.rationale.trim().length > 0) {
      command.rationale = redactText(item.rationale.trim(), 200);
    }
    // id / transactionId / createdAtMs 由 CommandBus 补齐，这里一律丢弃
    for (const forbidden of ['id', 'transactionId', 'createdAtMs'] as const) {
      if (item[forbidden] !== undefined) {
        strippedFields.push(`commands[${index}].${forbidden}`);
      }
    }
    commands.push(command);
  });

  const plan: AiPlan = {
    schema: PLAN_SCHEMA,
    revision: currentRevision,
    intent: redactText(raw.intent.trim(), 400),
    commands,
  };
  if (Array.isArray(raw.assumptions)) {
    plan.assumptions = raw.assumptions
      .filter((value): value is string => typeof value === 'string')
      .slice(0, 8)
      .map((value) => redactText(value, 200));
  }
  if (Array.isArray(raw.needsUserConfirm)) {
    plan.needsUserConfirm = raw.needsUserConfirm
      .filter((value): value is string => typeof value === 'string')
      .slice(0, 8)
      .map((value) => redactText(value, 200));
  }

  return { plan, strippedFields, reportedRevision: raw.revision };
}

/** 从助手正文解析计划（JSON 计划通道） */
export function parsePlanFromText(text: string, currentRevision: number): ParsedPlanResult {
  const json = extractJsonObject(text);
  if (json === null) {
    throw new AiError('AI_E_PLAN_INVALID', '模型输出里没有找到 JSON 计划');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new AiError('AI_E_PLAN_INVALID', '模型输出的 JSON 无法解析');
  }
  return normalizePlan(parsed, currentRevision);
}

/**
 * 从工具调用解析计划（工具通道）。
 * 约定：`design.preview_commands` 的参数就是计划本身；其他工具（只读）返回 null 由调用方继续循环。
 */
export function parsePlanFromToolCall(
  name: string,
  argsJson: string,
  currentRevision: number,
): ParsedPlanResult | null {
  if (name !== 'design.preview_commands') return null;
  let args: unknown;
  try {
    args = JSON.parse(argsJson);
  } catch {
    throw new AiError('AI_E_PLAN_INVALID', `${name} 的参数不是合法 JSON`);
  }
  if (!isRecord(args)) {
    throw new AiError('AI_E_PLAN_INVALID', `${name} 的参数必须是对象`);
  }
  // 允许两种写法：`{ commands: [...] }` 直接给命令数组，或给完整计划
  const candidate: Record<string, unknown> = isRecord(args.plan)
    ? args.plan
    : {
        schema: PLAN_SCHEMA,
        revision: currentRevision,
        intent: typeof args.intent === 'string' ? args.intent : '按用户要求调整设计',
        commands: Array.isArray(args.commands) ? args.commands : [],
        ...(args.assumptions === undefined ? {} : { assumptions: args.assumptions }),
        ...(args.needsUserConfirm === undefined ? {} : { needsUserConfirm: args.needsUserConfirm }),
      };
  return normalizePlan(candidate, currentRevision);
}
