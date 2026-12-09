/**
 * FastLDA · AI 接入层：跨模块共享的纯类型定义
 *
 * 依据（只读引用，不修改）：
 * - `FastLDA开发工具/fastlda/research/01-核心契约.md` §5.5（命令信封 / PreviewSession / ErrorCode）、
 *   §5.6.1（AI 接口硬约束）、§6.2（20 行 = 23 个注册表键的闭合集合）
 * - `FastLDA开发工具/fastlda/research/04-AI接入.md` §4.2（ProviderProfile）、§5.4（ai-context/v1）、
 *   §5.6（SimpleCADAPI 协议）、§5.8（脱敏字段表）、§8（两层错误码）
 *
 * 设计约束（06 §4.1 R-A / R-B）：
 * - 本文件与整个 `packages/ai` **不 import `electron` / `react` / `three` / `node:*` / DOM**；
 * - 不读取任何环境全局（`process` / `Date.now` / `Math.random` / `fetch` / `setTimeout`），
 *   时钟、计时器、网络、ID 生成一律由宿主通过 port 注入；
 * - 因此本包可以被纯 `node` 直接跑（L1b 内核可移植性），也可以在 Vitest 的 node 环境下逐模块测试。
 *
 * 关于与 `@fastlda/contracts` 的关系：为了让 `packages/ai` 保持零依赖、并且不与正在并行落地的
 * contracts 包产生编译期耦合，这里对命令信封/预览会话做**结构镜像**（structurally identical），
 * 不 import contracts。AI 只负责**产出**这些结构并交给注入的 `CommandGatewayPort`，
 * 真正的执行与校验权在核心契约的命令系统里（AI 不得绕过）。
 */

/* ────────────────────────── 基础标量 ────────────────────────── */

import type { AiErrorCode } from './errors'

export type Vec3 = [number, number, number]

/** 部件稳定编号，形如 `rot_01J9Z8K3Q7W2X1ABCDEFGHJK`（01 §5.2 D7） */
export type ComponentId = string

/* ────────────────────────── 命令信封（镜像 01 §5.5） ────────────────────────── */

/** 命令来源。AI 恒为 `'ai'`；来源**不影响**执行逻辑，只做来源标记（01 §5.6 第 4 条） */
export type CommandSource = 'user' | 'ai' | 'import' | 'system'

/**
 * 命令 = 纯数据，可 JSON 往返、可入库、可给 AI（01 §5.5）。
 * AI 侧填写规则：`id` / `transactionId` / `createdAtMs` **一律省略**，由 `CommandBus` 补齐。
 */
export interface DesignCommand {
  schema: 'fastlda.command/v1'
  id?: string
  /** `<域>.<动作>`，必须落在 01 §6.2 的注册表内；`design.*` 属工具层，出现即 `E_UNKNOWN_COMMAND` */
  type: string
  payload: Record<string, unknown>
  source: CommandSource
  /** 生成命令时所见的 `document.revision`。AI 必填，且不得在收到冲突后自行改写 */
  baseRevision: number
  transactionId?: string
  createdAtMs?: number
  /** 一句人话意图，仅用于界面提示与审计，不参与执行 */
  rationale?: string
}

export interface CommandWarningLike {
  code: string
  message: string
  refs?: {
    componentId?: string
    param?: string
    linkId?: string
    relationId?: string
  }
}

/**
 * 可定位引用（与内核 `CommandError.refs` 对齐）。
 * `assetId` / `airfoilId` / `sectionId` 只在内核的**不变量违例**里出现（`validateDocument`），
 * 命令错误里通常只有前四项；此处一并声明以免主进程投影时必须转换。
 */
export interface CommandErrorRefs {
  componentId?: string
  param?: string
  linkId?: string
  relationId?: string
  assetId?: string
  airfoilId?: string
  sectionId?: string
}

export interface RevisionConflict {
  expectedRevision: number
  currentRevision: number
  previewId?: string
  changedComponentIds?: ComponentId[]
}

/** 与 01 §5.5 `ErrorCode` 同名的内核错误码（AI 侧只读，不新造同名码） */
export type KernelErrorCode =
  | 'E_SCHEMA'
  | 'E_UNKNOWN_COMPONENT'
  | 'E_UNKNOWN_COMMAND'
  | 'E_INVALID_PARAM'
  | 'E_IMMUTABLE_FIELD'
  | 'E_CYCLE'
  | 'E_DANGLING_LINK'
  | 'E_RELATION_MEMBER_MISSING'
  | 'E_INVALID_TRANSACTION'
  | 'E_INVARIANT'
  | 'E_SCALE_NOT_ALLOWED'
  | 'E_SCALE_NOT_UNIFORM'
  | 'E_WING_MODE'
  | 'E_WING_MODE_CONFIRM'
  | 'E_SECTION_ORDER'
  | 'E_AIRFOIL_MISSING'
  | 'E_AIRFOIL_LICENSE'
  | 'E_REVISION_CONFLICT'
  | 'E_PREVIEW_STALE'
  | 'E_PREVIEW_NOT_FOUND'
  | 'E_INTERNAL'

export interface CommandErrorLike {
  code: KernelErrorCode | string
  message: string
  refs?: CommandErrorRefs
  conflict?: RevisionConflict
}

export interface CommandResultLike {
  ok: boolean
  revision: number
  transactionId?: string
  affectedIds: ComponentId[]
  warnings: CommandWarningLike[]
  error?: CommandErrorLike
}

/** 内核签发的不透明预览句柄。**不是命令字段**，AI 不得构造、不得复用（01 §5.6.1 答复 2） */
export interface PreviewSessionLike {
  /** `pv_...` */
  id: string
  baseRevision: number
  /** 内核持有的命令副本；`applyPreview` 重放的就是它，提交时**不重发命令** */
  commands: DesignCommand[]
  affectedIds: ComponentId[]
  warnings: CommandWarningLike[]
  diff: { componentId: ComponentId; path: (string | number)[]; before: unknown; after: unknown }[]
}

/**
 * 统一命令系统的唯一入口（由 `packages/core` 的 `CommandBus` 在主进程装配）。
 *
 * AI 侧**只能**通过这三个方法与文档交互：
 * - `preview`     —— W1，模型可调用，只产生 shadow document，不进历史；
 * - `applyPreview` —— W2，**只允许用户点击触发**，AI 不得自调；
 * - `rejectPreview` —— W1。
 *
 * 返回值可以是同步或异步：内核 `CommandBus` 是同步的，主进程 IPC 是异步的，`await` 两者皆可。
 *
 * **失败表达方式（与核心契约对齐）**：内核 `preview()` 返回 `PreviewSession | CommandResult`——
 * 失败时返回 `CommandResult{ok:false, error}` 而**不抛异常**。因此本端口也接受 `CommandResultLike`：
 * 调用方用 `asPreviewSession()`（`./gateway-result`）统一解包；适配层可以把内核返回值**原样**透传，
 * 不需要自己造异常。`diff[].path` 的段可能是 number（数组下标，决策 D4），**不是** RFC-6901 字符串。
 */
export interface CommandGatewayPort {
  preview(
    commands: DesignCommand[],
    opts: { source: CommandSource; baseRevision: number; label?: string }
  ): Promise<PreviewSessionLike | CommandResultLike> | PreviewSessionLike | CommandResultLike
  applyPreview(
    previewId: string,
    expectedRevision: number,
    opts?: { label?: string }
  ): Promise<CommandResultLike> | CommandResultLike
  /**
   * 丢弃预览。内核返回 `CommandResult`（预览不存在时 `ok:false, E_PREVIEW_NOT_FOUND`）；
   * 返回 `void` 的实现同样被接受，失败由调用方决定是否在意。
   */
  rejectPreview(previewId: string): Promise<void | CommandResultLike> | void | CommandResultLike
}

/* ────────────────────────── 只读设计视图（上下文 + 校验共用） ────────────────────────── */

export interface ComponentFrameLike {
  position: Vec3
  rotationDeg: Vec3
  scale?: Vec3
}

export interface ComponentMountLike {
  parentAnchor?: string
  ownAnchor?: string
  mode?: 'free' | 'anchored'
  toleranceMm?: number
  unbound?: boolean
}

export type ParamValue = number | string | boolean | ParamValue[] | Record<string, unknown>

export type ParamSourceKind = 'default' | 'manual' | 'link' | 'rule'

/** 上下文构建与计划校验共用的部件只读视图（不含任何运行时对象/函数） */
export interface ContextComponent {
  id: ComponentId
  type: string
  role?: string
  name: string
  parentId: ComponentId | null
  order: number
  frame: ComponentFrameLike
  params: Record<string, ParamValue>
  paramSources?: Record<string, ParamSourceKind>
  assetId?: string
  geometry?: { templateId: string; generatorVersion: string }
  mount?: ComponentMountLike
  tags?: string[]
  notes?: string
}

export interface ContextLink {
  id: string
  from: { scope: 'global'; key: string } | { scope: 'component'; componentId: ComponentId; param: string }
  to: { componentId: ComponentId; param: string }
  expr?: string
  enabled: boolean
}

export interface ContextRelation {
  id: string
  kind: 'mirror' | 'array' | 'coaxial' | 'tilt'
  memberIds: ComponentId[]
  rule: Record<string, unknown>
  linkPolicy: 'instance' | 'independent'
}

export interface AvailableRule {
  kind: 'mirror' | 'array' | 'coaxial' | 'tilt'
  /** 规则参数的可用字段与默认/范围；AI 只读，不自建参数名（04 §5.2.2） */
  fields: { name: string; type: 'number' | 'string' | 'boolean' | 'vec3' | 'enum'; default?: unknown; min?: number; max?: number; values?: string[] }[]
  memberCount?: { exact?: number; min?: number }
  notes?: string
}

export interface RecentOperation {
  type: string
  timestampMs: number
  source: CommandSource
  label?: string
  affectedIds: ComponentId[]
}

/** 只读设计快照。由主进程从 `{document, revision}` 派生，**不含密钥、不含文件路径** */
export interface DesignContextSource {
  revision: number
  units: { length: 'mm'; angle: 'deg' }
  axes: { forward: '+X'; right: '+Y'; up: '+Z' }
  selection: ComponentId[]
  components: ContextComponent[]
  links?: ContextLink[]
  relations?: ContextRelation[]
  availableRules?: AvailableRule[]
  recentOperations?: RecentOperation[]
  globals?: Record<string, number | string | boolean>
}

/**
 * `fastlda.ai-context/v1`（04 §5.4）。
 * 只读、可裁剪、体积有预算；**绝不含**密钥 / 绝对路径 / 其他项目 / 历史补丁 / 整份文档。
 */
export interface AiContext {
  schema: 'fastlda.ai-context/v1'
  revision: number
  units: { length: 'mm'; angle: 'deg'; mass: 'g' }
  axes: { forward: '+X'; right: '+Y'; up: '+Z'; eulerOrder: 'Rz*Ry*Rx' }
  selection: ComponentId[]
  focus: { rootIds: ComponentId[]; depth: number; includeSiblings: boolean }
  components: ContextComponent[]
  links: ContextLink[]
  relations: ContextRelation[]
  availableRules: AvailableRule[]
  recentOperations: RecentOperation[]
  globals: Record<string, number | string | boolean>
  view: AiContextView
  limits: { maxComponents: number; maxBytes: number; truncated: boolean; bytes: number }
  policy: AiPolicySummary
}

export interface ViewMarker {
  /** 画布内归一化坐标（0..1），**不是**设计文档坐标 */
  x: number
  y: number
  label: string
  candidateIds: ComponentId[]
}

export interface CameraSnapshot {
  position: Vec3
  target: Vec3
  projection: 'persp' | 'ortho'
}

/**
 * 视口图像是**辅助上下文**，不是判定依据（04 §1.2 / §5.5）。
 * 默认 `included:false`；只有 `imageSendingAllowed` 且用户当次同意时才为 true。
 */
export interface AiContextView {
  included: boolean
  reason?: 'imageSendingDisabled' | 'noView' | 'userDeclined'
  image?: {
    mime: 'image/png' | 'image/jpeg'
    width: number
    height: number
    /** base64，不含 `data:` 前缀前的内容已在此；日志只记尺寸与字节数 */
    dataBase64: string
    bytes: number
  }
  camera?: CameraSnapshot
  markers?: ViewMarker[]
  sourceRevision?: number
}

/* ────────────────────────── 服务配置 ProviderProfile（04 §4.2） ────────────────────────── */

export type CapabilityState = 'verified' | 'unsupported' | 'unverified'
export type ToolChoiceSupport = 'none' | 'auto' | 'required' | 'unverified'

export interface ProviderCapabilities {
  tools: CapabilityState
  toolChoice: ToolChoiceSupport
  jsonSchema: CapabilityState
  vision: CapabilityState
  streaming: CapabilityState
}

export type AuthMode = 'none' | 'bearer' | 'header'

export interface ProviderAuth {
  mode: AuthMode
  /** `secret://<providerId>/apiKey`；配置表里**只有引用**，绝无密钥本体 */
  secretRef: string | null
  /** `auth.mode === 'header'` 时使用的自定义头名，如 `api-key` */
  headerName?: string
}

/** `none` 保留给旧服务；Step 5 使用 low/medium/high/xhigh/max。 */
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface ProviderParams {
  temperature: number
  topP: number | null
  maxTokens: number
  timeoutMs: number
  maxRetries: number
  parallelToolCalls: boolean
  reasoningEffort: ReasoningEffort | null
}

export interface ProviderTransport {
  proxy: 'system' | 'none'
  verifyTLS: boolean
}

export interface ProviderUi {
  imageSendingAllowed: boolean
  showAdvanced: boolean
}

/**
 * 统一服务配置抽象：一套字段驱动在线服务 / Ollama / LM Studio / vLLM（04 §4.2）。
 *
 * 与 04 §4.2 的唯一差异：时间字段用 **epoch 毫秒整数** `createdAtMs` / `updatedAtMs`，
 * 而不是 ISO 字符串 —— 依据 01 §5.2 决策 D1「设计文档与所有持久化数据是纯 JSON：无 Date」，
 * 全仓统一一种时间表示，避免导入导出边界反复换算。
 */
export interface ProviderProfile {
  schema: 'fastlda.ai.provider/v1'
  /** `prov_<8位>` */
  id: string
  name: string
  kind: 'openai-compatible'
  /** 规范化后的 `<origin>/<path>/v1`，不带尾斜杠 */
  baseUrl: string
  model: string
  auth: ProviderAuth
  capabilities: ProviderCapabilities
  params: ProviderParams
  transport: ProviderTransport
  ui: ProviderUi
  createdAtMs: number
  updatedAtMs: number
}

/**
 * 渲染进程可见的服务配置 DTO：**永不携带密钥**，只告诉界面"是否已保存密钥"。
 * （06 §5.4：密钥只存主进程 safeStorage 加密结果；渲染进程只见布尔值。）
 */
export interface ProviderProfileDto {
  profile: ProviderProfile
  hasSecret: boolean
}

/* ────────────────────────── 端口（宿主注入） ────────────────────────── */

export interface ClockPort {
  now(): number
}

export interface TimerPort {
  /** 返回取消函数 */
  schedule(fn: () => void, ms: number): () => void
}

/** 只保留最小表面，避免依赖 DOM lib 的 `AbortController` */
export interface AbortLike {
  readonly signal: unknown
  abort(reason?: string): void
}

export interface RequestInitLike {
  method: string
  headers: Record<string, string>
  body: string
  signal?: unknown
}

export interface ReadableBodyLike {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>
    releaseLock?(): void
  }
}

export interface FetchResponseLike {
  ok: boolean
  status: number
  headers?: { get(name: string): string | null }
  text(): Promise<string>
  body?: ReadableBodyLike | null
}

/** 由宿主注入 `fetch`（主进程）或测试注入假实现；内核不见网络全局 */
export interface FetchLike {
  (url: string, init: RequestInitLike): Promise<FetchResponseLike>
}

export interface AbortFactoryPort {
  create(): AbortLike
}

export interface IdFactoryPort {
  /** `kind` 是前缀语义，如 `prov` / `pv` / `airun` / `scad` */
  next(kind: string): string
}

/* ────────────────────────── 密钥（04 §3.3 / §4.2） ────────────────────────── */

export type SecretBackendKind = 'dpapi' | 'keychain' | 'kwallet' | 'gnome-libsecret' | 'portal' | 'basic_text' | 'unknown'

export interface SecretBackendStatus {
  /** 只有为 true 时才允许把密文落盘 */
  canPersist: boolean
  backend: SecretBackendKind
  /** 后端可用但建议重加密（Electron `shouldReEncrypt`） */
  reEncryptRequired?: boolean
  /** 给人看的一句话（不含任何密文/明文） */
  message: string
}

/**
 * 密钥后端端口：实现方**只能**用异步 API。
 * Electron ≥46 已移除同步 `safeStorage`；同步符号在本仓被脚本门禁禁止出现（06 §6.4.3 P14）。
 */
export interface SecretBackendPort {
  status(): Promise<SecretBackendStatus>
  encrypt(plaintext: string): Promise<string>
  decrypt(ciphertext: string): Promise<string>
}

/** 密文落盘端口（`%APPDATA%/FastLDA/secrets/<providerId>.key.enc`） */
export interface SecretFilePort {
  read(providerId: string): Promise<string | null>
  write(providerId: string, ciphertextBase64: string): Promise<void>
  remove(providerId: string): Promise<void>
}

/** 配置落盘端口（`%APPDATA%/FastLDA/ai-providers.json`），**不含密钥** */
export interface ConfigFilePort {
  read(): Promise<string | null>
  write(content: string): Promise<void>
}

/* ────────────────────────── 模型调用（04 §3.1 方案 A：自研薄适配器） ────────────────────────── */

export interface TextContentPart {
  type: 'text'
  text: string
}

export interface ImageContentPart {
  type: 'image_url'
  image_url: { url: string }
}

export type MessageContent = string | (TextContentPart | ImageContentPart)[]

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: MessageContent
  tool_call_id?: string
  /** assistant 发起工具调用时必须原样保留，否则下一轮 tool 消息会被服务拒绝。 */
  tool_calls?: ToolCallLike[]
  name?: string
}

export interface ToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface ToolCallLike {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface TokenUsage {
  promptTokens: number | null
  completionTokens: number | null
  /** 对应 usage.prompt_tokens_details.cached_tokens；旧服务未返回时为 null。 */
  cachedTokens: number | null
}

export interface ModelCostEstimate {
  status: 'estimated' | 'partial' | 'unavailable'
  currency: 'CNY'
  model: string | null
  modelBasis: 'actual' | 'requested'
  pricingSource: string
  pricingUrl: string
  totalCny: number | null
  uncachedInputCny: number | null
  cachedInputCny: number | null
  outputCny: number | null
  reason: string | null
}

export interface JsonSchemaResponseFormat {
  name: string
  schema: Record<string, unknown>
  /** 默认 json_schema；通道不支持时可显式回退到 json_object，仍由本地 Schema 校验。 */
  type?: 'json_schema' | 'json_object'
  /** 显式请求 json_schema.strict；缺省由客户端保持兼容值 false。 */
  strict?: boolean
}

export interface ChatCompletionResult {
  content: string
  toolCalls: ToolCallLike[]
  finishReason: string | null
  /** 服务响应中的实际模型 ID；未返回时为 null，不能用请求模型冒充。 */
  responseModel?: string | null
  /** 服务实际返回的 reasoning_content；未返回时不伪造。 */
  reasoningContent?: string
  usage: TokenUsage
  status: number
  latencyMs: number
  /** 实际发出的请求形态（用于能力学习与日志），**不含**请求体与密钥 */
  requestShape: { sentTools: boolean; sentToolChoice: ToolChoiceSupport; sentJsonSchema: boolean; sentImage: boolean }
}

export interface ChatRequest {
  profile: ProviderProfile
  /** 仅在调用栈内存在；调用结束即释放引用 */
  apiKey?: string | null
  messages: ChatMessage[]
  tools?: ToolSchema[]
  toolChoice?: 'auto' | 'required' | 'none'
  responseFormat?: JsonSchemaResponseFormat
  maxTokens?: number
  signal?: unknown
  /** 可选 SSE 增量正文；工具调用仍在完成后统一返回。 */
  onToken?: (text: string) => void
  /** 可选 SSE 思考增量；只有服务实际返回 reasoning_content 时才调用。 */
  onReasoning?: (text: string) => void
}

/* ────────────────────────── 计划（04 §4.4 / §5.3） ────────────────────────── */

export interface AiPlan {
  schema: 'fastlda.ai-plan/v1'
  /** 生成计划时模型所见的 revision；必须等于当前 revision，否则视为过期 */
  revision: number
  intent: string
  assumptions?: string[]
  needsUserConfirm?: string[]
  commands: DesignCommand[]
}

export interface AiPlanIssueRefs {
  commandIndex?: number
  commandType?: string
  componentId?: string
  param?: string
  relationId?: string
  linkId?: string
  path?: string
}

/**
 * 计划校验问题。
 * `code` 优先使用内核错误码（`E_*`），使界面与日志只有一套定位口径（04 §8）。
 * `AI_E_PLAN_*` / `AI_E_PERMISSION_DENIED` 是**提交前**在 AI 侧被拦下、内核根本不会看到的问题，
 * 因此不占用内核码空间，也不新造与内核同名的码（04 §8 明确禁止 `AI_E_REVISION_CONFLICT` 这类）。
 */
export type AiPlanIssueCode = KernelErrorCode | AiErrorCode

export interface AiPlanIssue {
  code: AiPlanIssueCode
  severity: 'error' | 'warning'
  message: string
  refs?: AiPlanIssueRefs
}

/* ────────────────────────── 工具（04 §5.2） ────────────────────────── */

/**
 * 权限等级（04 §5.2 表）：
 * - `R0` 只读设计上下文
 * - `R0_PRIVACY` 读取视口图像（需当次用户同意）
 * - `W1` 生成/丢弃预览（不进历史）
 * - `W2` 提交预览（**只允许用户点击**）
 * - `W3` 资产写入 / 子进程
 * - `W4` 文件系统写入
 */
export type ToolPermission = 'R0' | 'R0_PRIVACY' | 'W1' | 'W2' | 'W3' | 'W4'

export type ToolCaller = 'model' | 'user'

export interface ToolFieldSpec {
  name: string
  type: 'string' | 'number' | 'boolean' | 'string[]' | 'object'
  required: boolean
  description?: string
  min?: number
  max?: number
  values?: string[]
}

export interface ToolInvocation {
  name: string
  arguments: Record<string, unknown>
}

/* ────────────────────────── 策略（04 §5.2 / §5.4 policy） ────────────────────────── */

export interface AiPolicy {
  mode: 'preview_only'
  /** AI 允许产出的命令类型（缺省 = 注册表全集减去 `deniedCommandTypes`） */
  allowedCommandTypes: string[] | null
  /**
   * AI 默认禁止的命令类型。
   * 缺省为 `doc.init_from_template`（01: AI 默认不触发）与 `asset.*` / `airfoil.*`（W3，
   * 04 §5.2.3 把 AI 侧资产写入定为 P1，需显式开启）。
   */
  deniedCommandTypes: string[]
  /** 一次性计划内最大命令条数（防止一次"AI 修改"变成几十个历史项） */
  maxCommandsPerPlan: number
  /** 只读工具循环步数上限（04 §4.4 阶段 A：最多 6 步） */
  maxToolSteps: number
  /** 是否允许把视口图像发送给模型（默认 false，且需当次用户同意） */
  allowImageSending: boolean
  /** 校验失败后允许回给模型的连续修复次数（最多 4 次，禁止无限修错） */
  repairAttempts: number
  /** 允许 AI 触发 `asset.replace_component_asset`（W3）——首版默认 false */
  allowAssetWrite: boolean
}

/** 放进上下文里的策略摘要（让模型知道自己的权限边界） */
export interface AiPolicySummary {
  mode: 'preview_only'
  allowedCommands: string[]
  forbiddenActions: string[]
  maxCommandsPerPlan: number
}

/* ────────────────────────── 日志与脱敏（04 §5.8） ────────────────────────── */

export interface SafeLogRecord {
  event: string
  timestampMs: number
  [key: string]: unknown
}

export interface SafeLoggerPort {
  log(record: SafeLogRecord): void
}

export type WebSearchKind = 'web' | 'post' | 'image' | 'all'

export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  /** 按公开 URL 元数据分类；不把普通网页冒充帖子。 */
  kind?: 'web' | 'post'
  /** 从真实来源 URL 推导的主机名。 */
  source?: string
  /** 只有来源明确提供且可解析的发布时间才填。 */
  publishedAt?: string
  /** 实际公开抓取并清洗后的有限正文；失败时保持缺省。 */
  content?: string
  contentStatus?: 'fetched' | 'unavailable'
  contentTruncated?: boolean
}

export interface AiImageAttachment {
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
  dataBase64: string
  bytes: number
}

export interface WebImageAttachment extends AiImageAttachment {
  title: string
  imageUrl: string
  sourcePage: string
}

export interface WebImageSearchResult {
  title: string
  /** 搜索提供方实际返回的原图 URL，不由模型生成。 */
  imageUrl: string
  /** 图片所在的真实来源页面。 */
  sourcePage: string
  snippet?: string
  source?: string
  publishedAt?: string
  /** 只有来源明确提供尺寸才填；下载附件的真实尺寸在 attachment 中。 */
  width?: number
  height?: number
  /** 通过 MIME、魔数、字节、像素、超时和 SSRF 检查后才存在。 */
  attachment?: WebImageAttachment
}

export interface WebResearchRequest {
  query: string
  kind?: WebSearchKind
  limit?: number
  includeContent?: boolean
  /** 最多下载两张公开图片；调用方仍须通过现有多模态路径发送。 */
  attachImages?: boolean
  maxContentChars?: number
}

export interface WebResearchResponse {
  results: WebSearchResult[]
  images: WebImageSearchResult[]
  notices: string[]
}

export interface WebSearchPort {
  /** 旧摘要接口保持兼容。 */
  search(query: string, limit?: number): Promise<WebSearchResult[]>
  /** 新结构化入口为可选，旧的宿主/测试实现无需同步扩展。 */
  research?(request: WebResearchRequest): Promise<WebResearchResponse>
}

/* ────────────────────────── AI 回合结果（给界面） ────────────────────────── */

export type AiTurnStatus =
  | 'ok'
  | 'unconfigured'
  | 'offline'
  | 'capability_text_only'
  | 'invalid_plan'
  | 'no_op'
  | 'error'

export interface AiTurnDegraded {
  code: string
  message: string
  hint?: string
}

export interface AiPlanProposal {
  id: string
  sessionId: string
  title: string
  steps: string[]
  assumptions: string[]
  baseRevision: number
  status: 'pending' | 'approved' | 'rejected'
}

export interface AiTurnResult {
  ok: boolean
  status: AiTurnStatus
  aiRunId: string
  providerId?: string
  /** 请求配置中的模型 ID。 */
  model?: string
  /** 服务实际响应的模型 ID；缺失时为 null。 */
  actualModel?: string | null
  /** 本回合实际请求的推理档位。 */
  reasoningEffort?: ProviderParams['reasoningEffort']
  /** 包含工具循环与修复的全部模型调用次数。 */
  modelCalls?: number
  /** 本回合全部模型调用的聚合 token；全部缺失时字段为 null。 */
  usage?: TokenUsage
  /** 公开按量参考估算，不是科研专属账户账单。 */
  cost?: ModelCostEstimate
  mode?: 'tool_calls' | 'json_plan' | 'text_only'
  assistantText?: string
  /** 已由主进程编译与干跑的生成树原文；界面仍需重新校验并由用户接受。 */
  candidateText?: string
  /** 计划模式的正式对象；批准计划不会隐式批准后续工具动作。 */
  plan?: AiPlanProposal
  intent?: string
  assumptions?: string[]
  needsUserConfirm?: string[]
  previewId?: string
  baseRevision?: number
  commands?: DesignCommand[]
  issues?: AiPlanIssue[]
  warnings?: CommandWarningLike[]
  diff?: PreviewSessionLike['diff']
  degraded?: AiTurnDegraded
  /**
   * 生成预览时内核拒绝了本计划（冲突/过期/引用错误）时带回的结构化冲突信息。
   * 界面与上层据此提示"设计已变化，重新生成"，AI 侧**不得**自行改 `baseRevision` 重试。
   */
  conflict?: RevisionConflict
  /** true = 必须重读 `DesignContext` 才能继续（冲突/过期）；预览句柄失效不要求重读 */
  mustRereadContext?: boolean
  repairAttemptsUsed: number
}

export interface AiPreviewDecision {
  ok: boolean
  status: 'applied' | 'rejected' | 'conflict' | 'stale' | 'not_found' | 'error'
  revision?: number
  transactionId?: string
  affectedIds?: ComponentId[]
  warnings?: CommandWarningLike[]
  /** 冲突时必须让 AI 重读上下文，**不得**自行改 `baseRevision` 重试（01 §5.6 第 3 条） */
  mustRereadContext?: boolean
  conflict?: RevisionConflict
  errorCode?: string
  message?: string
}

/* ────────────────────────── SimpleCADAPI（04 §5.6） ────────────────────────── */

export type ScadOutputKind = 'step' | 'stl' | 'glb'

export interface ScadEnvelope {
  maxBBox: Vec3
  mountPoint: Vec3
  axis: Vec3
}

export interface ScadRequest {
  schema: 'fastlda.scad.request/v1'
  requestId: string
  runId: string
  partType: string
  units: 'mm'
  parameters: Record<string, number | string | boolean>
  requirementText: string
  envelope: ScadEnvelope
  outputs: ScadOutputKind[]
  timeoutMs: number
  generation?: { providerId: string; model: string }
}

export interface ScadMeasured {
  bbox: Vec3
  units: 'mm'
  volumeMm3?: number
  anchorCandidates?: { kind: string; ref: string; normal: Vec3 }[]
}

export interface ScadProvenance {
  sdk: string
  sdkVersion: string
  script: string
  scriptHash: string
  model?: string
  requirementTextHash: string
  generatedAtMs: number
}

export interface ScadResponseError {
  code: string
  message: string
  measured?: Record<string, unknown>
  hint?: string
}

export interface ScadResponse {
  schema: 'fastlda.scad.response/v1'
  requestId: string
  ok: boolean
  files: Partial<Record<ScadOutputKind, string>>
  measured?: ScadMeasured
  provenance?: ScadProvenance
  warnings?: string[]
  errors?: ScadResponseError[]
}

export interface ScadProbeResult {
  available: boolean
  sdkVersion?: string
  reason?: string
  hint?: string
}

/** 子进程运行器端口：真实实现放主进程（`spawn`），测试注入假实现 */
export interface ScadRunnerPort {
  probe(): Promise<ScadProbeResult>
  run(request: ScadRequest): Promise<ScadRunOutcome>
}

export interface ScadRunOutcome {
  exitCode: number | null
  timedOut: boolean
  /** 相对 workspace 的产物文件路径（绝对路径不得离开主进程） */
  files: Partial<Record<ScadOutputKind, string>>
  stdoutTail: string
  stderrTail: string
  workspaceDirRef: string
}

/* ────────────────────────── 只读设计查询端口（工具 + 校验器共用） ────────────────────────── */

/**
 * 一条**结构不变量违例**（与内核 `validateDocument(doc).violations` 同形）。
 * `invariant` 是 `'I1'…'I16'` 编号，`code` 是内核 `ErrorCode`，`refs` 用于界面跳转。
 */
export interface InvariantViolationLike {
  invariant: string
  code: KernelErrorCode | string
  message: string
  refs?: CommandErrorRefs
}

/**
 * 只读查询口：工具执行与计划校验都只读它。
 * 由主进程用一份**不可变快照** `{document, revision}` 实现（06 §5.2 / 05 §6.4）。
 */
export interface DesignLookupPort {
  getRevision(): number
  getComponent(id: ComponentId): ContextComponent | null
  listComponents(): ContextComponent[]
  getRelation(id: string): ContextRelation | null
  listRelations(): ContextRelation[]
  getLink(id: string): ContextLink | null
  listAvailableRules(): AvailableRule[]
  getSelection(): ComponentId[]
  /**
   * 内核 `bus.validate()`：**只返回非阻断警告**（`W_UNBOUND_MOUNT` / `W_ANCHOR_MISMATCH` 等），
   * 结构性违例不从这里出来 —— **不能**用"零警告"推断 `ok:true`。
   * （核心契约提醒：悬空链接/环/翼面模式冲突的文档可能零警告但仍然不合法。）
   */
  validate(scope?: { componentIds?: ComponentId[] }): CommandWarningLike[]
  /**
   * 可选：内核纯函数 `validateDocument(doc)` 的投影。**强烈建议接上**：
   * `{ ok, violations:(I1..I16 + ErrorCode + refs), warnings }`。
   * 提供时 `design.validate` 工具直接用它，`ok` 才是权威结论。
   */
  validateDocument?(): {
    ok: boolean
    violations: InvariantViolationLike[]
    warnings: CommandWarningLike[]
  }
  /**
   * 可选：内核 `bus.violations()`（只取违例）。当 `validateDocument()` 没接上时，
   * `design.validate` 用它与 `validate()` 的警告一起给出结论，且**口径必须与内核一致**：
   * `ok = violations.length === 0`（warnings 是非阻断提示，不影响合法性，单独用 `hasWarnings` 表达）。
   * 若只看 warnings 会谎报 `ok:true`；若把 warnings 也算进 ok，则会与 `validateDocument` 的结论冲突。
   */
  violations?(): InvariantViolationLike[]
}
