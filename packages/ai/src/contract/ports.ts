/**
 * AI 侧的注入端口（ports）。
 *
 * 硬约束（06 R-A / R-B）：`packages/ai` 不 import electron / node / react / three，
 * 也不读 `fs`、`process.env`、`Date.now()`、`Math.random()`。
 * 文件、时钟、随机、网络、密钥、设计文档全部通过这些端口注入，
 * 由 `apps/desktop/src/main/ai` 提供实现。
 */

import type { Clock, ComponentId, IdFactory, PreviewId, Vec3 } from './ids';
import type { CommandResultLike, DesignCommandLike, PreviewSessionLike } from './command';
import type { ProviderProfile } from '../provider/profile';

/** 结构化日志事件：字段白名单由 Redactor 再过滤一次。 */
export interface AiLogEvent {
  atMs: number;
  kind: string;
  aiRunId?: string;
  fields: Record<string, string | number | boolean | null | undefined>;
}

export interface LoggerPort {
  log(event: AiLogEvent): void;
}

/** 密钥存储端口：实现方保证明文不出主进程（`safeStorage` 异步 API）。 */
export interface SecretStorePort {
  /**
   * - `os-encrypted`：可用 OS 加密落盘（Windows DPAPI / macOS Keychain / Linux keyring）
   * - `session-only`：本机无法安全保存，仅本次运行内存持有（**不落盘**）
   * - `unavailable`：连内存都不可用（正常不该出现）
   */
  availability(): Promise<'os-encrypted' | 'session-only' | 'unavailable'>;
  hasSecret(secretRef: string): Promise<boolean>;
  setSecret(secretRef: string, plaintext: string): Promise<'os-encrypted' | 'session-only'>;
  /** 读取后由调用方立即使用并丢弃引用；`shouldReEncrypt` 为真时实现方应重加密回写。 */
  readSecret(secretRef: string): Promise<{ value: string; shouldReEncrypt: boolean } | null>;
  deleteSecret(secretRef: string): Promise<void>;
}

/** 服务配置持久化端口：应用级目录，**不含密钥**，不进项目包（04 §4.2）。 */
export interface ProfileStorePort {
  load(): Promise<ProviderProfile[]>;
  save(profiles: ProviderProfile[]): Promise<void>;
}

/** 只读设计视图（供上下文构建与只读工具使用）。字段与 01 §5.3 对齐。 */
export interface AiComponentSummary {
  id: ComponentId;
  type: string;
  role?: string;
  name: string;
  parentId: ComponentId | null;
  frame: { position: Vec3; rotationDeg: Vec3; scale?: Vec3 };
  params: Record<string, number | string | boolean | number[] | Record<string, unknown>>;
  assetId?: string;
  geometryTemplateId?: string;
  mountMode?: 'free' | 'anchored';
  unbound?: boolean;
  tags?: string[];
  links?: { source: string; target: string }[];
}

export interface AiRelationSummary {
  id: string;
  kind: string;
  memberIds: ComponentId[];
  rule?: Record<string, unknown>;
}

export interface AiRecentOperation {
  type: string;
  label?: string;
  revision: number;
  source: string;
}

export interface AiRuleDescription {
  id: string;
  requires?: string[];
  params?: Record<string, { default?: number; min?: number; max?: number }>;
}

/** 参数范围元数据由 02-部件几何 的模板提供，AI 只读、不硬编码数值（04 §4.4 第 4 步）。 */
export interface AiParamRange {
  min?: number;
  max?: number;
  mode?: string;
  unit?: 'mm' | 'deg' | 'count' | 'ratio';
}

export interface AiDesignSnapshot {
  revision: number;
  selection: ComponentId[];
  components: AiComponentSummary[];
  relations: AiRelationSummary[];
  recentOperations: AiRecentOperation[];
  availableRules?: AiRuleDescription[];
  paramRanges?: Record<string, AiParamRange>;
  globals?: Record<string, number | string | boolean>;
  airfoilIds?: string[];
  assetIds?: string[];
  /** 由交换校验（05）提供的检查器结果；AI 不自建第二套检查（04 §5.2.1）。 */
  warnings?: { code: string; message: string; componentId?: string }[];
}

/** 设计文档只读端口：由主进程用 core/io 实现。 */
export interface DesignReadPort {
  getSnapshot(): AiDesignSnapshot;
  /** 直接委派 05 的检查器（`design.validate` 工具）；未接线时返回空数组。 */
  validate?(scope?: { componentIds?: ComponentId[] }): {
    code: string;
    message: string;
    componentId?: string;
  }[];
}

/** 统一命令系统端口：由主进程把内核 `CommandBus` 适配成这个形状。 */
export interface CommandGatewayPort {
  getRevision(): number;
  /** 只在 shadow document 上执行，不进历史（决策 D13）。同步接口，与 01 §5.5 一致。 */
  preview(
    commands: DesignCommandLike[],
    opts: { source: 'ai'; baseRevision: number; label?: string },
  ): PreviewSessionLike;
  /** 校验 previewId + expectedRevision 后重放命令副本，**不重发命令**。 */
  applyPreview(
    previewId: PreviewId,
    expectedRevision: number,
    opts?: { label?: string },
  ): CommandResultLike;
  rejectPreview(previewId: PreviewId): void;
}

/** 视口图像输入（默认关闭；按次确认，04 §5.5）。 */
export interface ViewImageInput {
  mime: 'image/png';
  width: number;
  height: number;
  dataUrl: string;
  camera?: { position: Vec3; target: Vec3; up: Vec3; projection?: 'persp' | 'ortho' };
  markers?: { x: number; y: number; label: string; componentIds: ComponentId[] }[];
  /** 采集时的 revision；与当前不一致时必须重新采集（04 §5.5 硬规则 4）。 */
  sourceRevision: number;
}

/** 最小 fetch 形状：避免本包依赖 DOM / undici 类型。 */
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: unknown;
  },
) => Promise<FetchResponseLike>;

/** AI 服务构造参数（全部注入，便于无 Electron / 无网络单测）。 */
export interface AiServiceDeps {
  gateway: CommandGatewayPort;
  design: DesignReadPort;
  secretStore: SecretStorePort;
  profileStore: ProfileStorePort;
  logger: LoggerPort;
  clock: Clock;
  idFactory: IdFactory;
  /** 注入 fetch；未给时用宿主 globalThis.fetch（主进程），单测里必须注入 mock。 */
  fetch?: FetchLike;
}
