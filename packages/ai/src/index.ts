/**
 * `@fastlda/ai` 公共入口
 *
 * 分层（依赖方向自上而下，绝不反向）：
 * ```
 * session/ai-service      编排：上下文 → 模型 → 计划 → 校验 → 预览（唯一写路径）
 *   ├─ tools/tool-registry  AI 可见的工具（R0 / W1 / W2 权限位）
 *   ├─ plan/*               计划解析 + 六步校验（引用/单位/范围/权限）
 *   ├─ context/*            fastlda.ai-context/v1 组装与裁剪
 *   ├─ client/*             OpenAI 兼容薄适配器（注入 fetch / 时钟 / 计时器）
 *   ├─ providers/*          ProviderProfile / 存储 / 能力矩阵
 *   ├─ secrets/*            密钥管理（仅异步后端）与测试用假后端
 *   └─ simplecad/*          SimpleCADAPI 协议与独立适配器
 * commands/command-catalog   01 §6.2 的 23 个注册表键（AI 白名单唯一真相）
 * log/* · logging/*          安全日志与脱敏政策
 * errors.ts                  传输层错误码与 HTTP/网络分类
 * types.ts                   跨模块纯类型（命令信封 / 预览 / 上下文 / 端口）
 * ```
 * 三条红线（验收时会检查）：
 * 1. 本包**不 import** `electron` / `react` / `three` / `node:*` / DOM；
 * 2. 本包**零运行时依赖**（`dependencies: {}`）；
 * 3. 任何写操作都必须经 `CommandGatewayPort`，不存在"AI 直接改文档"的出口。
 */

/* ── 类型与错误 ── */
export type * from './types';
export type * from './harness/types';
export { normalizeHarnessMode, normalizeHistory } from './harness/types';
export { AiError, isAiError, asAiError, toAiErrorPayload, classifyHttpStatus, classifyNetworkFailure } from './errors';
export type { AiErrorCode, AiErrorDetail, AiErrorRefs, AiErrorPayload, MissingCapability } from './errors';
export { AI_ERROR_CODES, capabilityLabel, detectMissingCapability, isRetryable, transportErrorHint } from './errors';

/* ── 内核返回值解包（`PreviewSession | CommandResult`，内核失败不抛异常） ── */
export {
  asPreviewSession,
  commandErrorToAiError,
  isCommandResultLike,
  isPreviewSessionLike,
  readRejectFailure,
} from './gateway-result';

/* ── 命令注册表（白名单唯一真相） ── */export {
  COMMAND_KEYS_V1,
  COMMAND_SPECS,
  POSITIVE_PARAM_NAMES,
  TOOL_NAMESPACE_PREFIXES,
  createDefaultCommandCatalog,
  isPositiveParamName,
} from './commands/command-catalog';
export type { CommandCatalog, CommandKey, CommandSpecSummary } from './commands/command-catalog';

/* ── 脱敏与日志 ── */
export {
  REDACTED,
  createRedactor,
  defaultRedactor,
  hostOnly,
  isSensitiveKey,
  redactText,
  redactValue,
  scanForSecrets,
} from './redact/redactor';
export type { Redactor } from './redact/redactor';
export {
  assertNoSecretFields,
  describeSecretStrength,
  findSecretFieldPaths,
  redactForLog,
  scanDiagnosticsBundle,
} from './logging/redact';
export { createSafeLogger, noopLogger } from './log/safe-logger';
export type { SafeLogger } from './log/safe-logger';

/* ── 服务配置 ── */
export {
  DEFAULT_CAPABILITIES,
  PROVIDER_PRESETS,
  PROVIDER_SCHEMA,
  canonicalizeBaseUrl,
  createProviderProfile,
  isSecretRef,
  providerForLog,
  requiresSecret,
  secretRefFor,
  toProviderDto,
  updateProviderProfile,
  validateProviderProfile,
} from './providers/provider-profile';
export type {
  CreateProviderInput,
  CreateProviderContext,
  ProviderPreset,
  ProviderValidationIssue,
  ProviderValidationResult,
  UpdateProviderInput,
} from './providers/provider-profile';
export {
  PROVIDER_FILE_SCHEMA,
  createMemoryConfigFile,
  createProviderStore,
} from './providers/provider-store';
export type { ProviderFileShape, ProviderStore } from './providers/provider-store';
export {
  capabilitiesFromToggles,
  createProbePlan,
  decideGenerationMode,
  degradeFromError,
  describeGenerationMode,
} from './providers/capabilities';
export type { CapabilityDegradation, CapabilityToggles, GenerationMode, ProbeStep } from './providers/capabilities';

/* ── 密钥 ── */
export { createSecretManager } from './secrets/secret-manager';
export type { SecretManager, SetSecretResult } from './secrets/secret-manager';
export { createFakeSecretBackend, createMemorySecretFiles, createUnavailableSecretBackend } from './secrets/test-backends';

/* ── 模型客户端 ── */
export { createModelClient, parseCompletion } from './client/model-client';
export { readCompletionStream } from './client/stream-parser';
export type { StreamedCompletion } from './client/stream-parser';
export type { ModelClient, ModelClientOptions, ProbeOutcome } from './client/model-client';
export { estimateModelCost, MODEL_PRICE_TABLE } from './cost/model-cost';

/* ── 上下文 ── */
export {
  DEFAULT_CONTEXT_LIMITS,
  buildAiContext,
  buildUserContent,
  sanitizeUserText,
  stringifyContext,
  utf8ByteLength,
} from './context/context-builder';
export type { BuildContextInput, ContextLimits } from './context/context-builder';
export { compactHistory } from './context/compaction';
export type { CompactedHistory } from './context/compaction';
export { compactChatContext, contextWindowTokens, emptyDesignOutputTokens, estimateMessageTokens, isStep5Model, STEP5_CONTEXT_WINDOW_TOKENS, STEP5_MAX_OUTPUT_TOKENS } from './context/context-budget';
export type { ContextCompactionOptions, ContextCompactionResult } from './context/context-budget';

/* ── 计划 ── */
export {
  COMMAND_SCHEMA,
  PLAN_JSON_SCHEMA,
  PLAN_SCHEMA,
  extractJsonObject,
  normalizePlan,
  parsePlanFromText,
  parsePlanFromToolCall,
} from './plan/plan-parser';
export type { ParsedPlanResult } from './plan/plan-parser';
export { requireValidPlan, validatePlan } from './plan/plan-validator';
export type { ParamRangePort, PlanValidationResult, ValidatePlanContext } from './plan/plan-validator';

/* ── 工具 ── */
export { createToolRegistry, isToolArgs } from './tools/tool-registry';
export type {
  ToolDefinition,
  ToolExecution,
  ToolExecutionError,
  ToolExecutionOk,
  ToolRegistry,
  ToolRegistryOptions,
  ViewCapturePort,
} from './tools/tool-registry';

/* ── 编排 ── */
export { generateDesignTree } from './design/generate-design-tree';
export type { GenerateDesignTreeInput, GeneratedDesignTreeTurn, DesignTreeChatRequest } from './design/generate-design-tree';
export { createAiPolicy, createAiService, toolsUsable } from './session/ai-service';
export type {
  AiService,
  AiServiceOptions,
  AiStatus,
  RunTurnInput,
  SaveProviderInput,
  TestConnectionResult,
} from './session/ai-service';

/* ── SimpleCADAPI ── */
export {
  ALLOWED_OUTPUT_EXTENSIONS,
  CHILD_ENV_ALLOW_LIST,
  SCAD_REQUEST_SCHEMA,
  SCAD_RESPONSE_SCHEMA,
  buildAssetReplaceCommand,
  buildScadRequest,
  filteredChildEnv,
  fnv1a32Hex,
  isSafeOutputPath,
  parseScadStdout,
  validateScadRequest,
} from './simplecad/scad-protocol';
export type { ScadParseResult, ScadRequestInput, ScadValidationIssue } from './simplecad/scad-protocol';
export { createScadAdapter, scadUnavailableError } from './simplecad/scad-adapter';
export type {
  ScadAdapter,
  ScadAdapterOptions,
  ScadGenerateInput,
  ScadGenerateResult,
  ScadInspectPort,
  ScadInspectionIssue,
} from './simplecad/scad-adapter';
