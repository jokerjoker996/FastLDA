/**
 * SimpleCADAPI 独立适配器（04 §5.6 落地流程；P1）
 *
 * 落地流程（顺序固定）：
 * 1. 用户点"定制生成"（或 AI 提议、用户确认）→ 主进程校验参数范围；
 * 2. 起子进程（`ScadRunnerPort` 由主进程用 `spawn` 实现，本包不碰进程与文件）；
 * 3. 成功 → 交给**交换校验领域**的单位/包围盒/锚点/流形检查器（`ScadInspectPort` 注入）；
 * 4. 通过 → 构造已注册命令 `asset.replace_component_asset`（+ `component.set_mount{unbound:true}`）
 *    交给统一 `preview → applyPreview`；**失败保留原部件**，撤销栈不受影响；
 * 5. 溯源（SDK 版本、脚本哈希、需求文本哈希）随资产记录，不进命令信封。
 *
 * 关键边界：
 * - SimpleCADAPI 是 **beta**（README 基准 2.2.7b1），适配层必须能整体替换；
 * - 本包**不**下载、分发、启动 Python 运行时；探测失败只禁用入口 + 给安装指引（A20）。
 */

import { AiError } from '../errors';
import { redactText } from '../redact/redactor';
import type { SafeLogger } from '../log/safe-logger';
import type {
  ClockPort,
  DesignCommand,
  IdFactoryPort,
  ScadEnvelope,
  ScadMeasured,
  ScadOutputKind,
  ScadProbeResult,
  ScadRequest,
  ScadResponse,
  ScadResponseError,
  ScadRunnerPort,
} from '../types';
import {
  buildAssetReplaceCommand,
  buildScadRequest,
  fnv1a32Hex,
  isSafeOutputPath,
  parseScadStdout,
  validateScadRequest,
} from './scad-protocol';

/** 交换校验领域的检查器（05）；AI 侧不另建量纲/转轴规则（04 §5.6 字段对齐） */
export interface ScadInspectionIssue {
  code: string
  message: string
  hint?: string
}

export interface ScadInspectPort {
  check(input: {
    measured: ScadMeasured
    envelope: ScadEnvelope
    files: { kind: ScadOutputKind; path: string }[]
  }): { ok: boolean; issues: ScadInspectionIssue[] }
}

export interface ScadGenerateInput {
  componentId: string
  baseRevision: number
  partType: string
  parameters: Record<string, number | string | boolean>
  requirementText: string
  envelope: ScadEnvelope
  outputs?: ScadOutputKind[]
  timeoutMs?: number
  /** 已登记的资产 id（由 05 的导入流程给出）；省略时只返回候选命令而不带 assetId */
  assetId?: string
  generation?: { providerId: string; model: string }
}

export interface ScadGenerateResult {
  ok: boolean
  request: ScadRequest
  response?: ScadResponse
  errors: ScadResponseError[]
  /** 交给统一命令系统的候选命令（**未执行**；必须走 preview → 用户接受） */
  commands: DesignCommand[]
  timedOut: boolean
  /** 给人看的一句话（已脱敏） */
  message: string
}

export interface ScadAdapter {
  probe(): Promise<ScadProbeResult>
  generate(input: ScadGenerateInput): Promise<ScadGenerateResult>
}

export interface ScadAdapterOptions {
  runner: ScadRunnerPort
  clock: ClockPort
  ids: IdFactoryPort
  logger: SafeLogger
  /** 摘要函数；主进程应注入 sha256 实现。缺省用 FNV-1a（仅供离线/测试） */
  hash?: (text: string) => string
  inspect?: ScadInspectPort
}

const INSTALL_HINT =
  '需要在本机安装 Python 3.10–3.13 与 `pip install "simplecadapi[editor]"`；该依赖不随 FastLDA 分发';

export function createScadAdapter(options: ScadAdapterOptions): ScadAdapter {
  const hash = options.hash ?? ((text: string) => `fnv1a32:${fnv1a32Hex(text)}`);

  async function probe(): Promise<ScadProbeResult> {
    try {
      const result = await options.runner.probe();
      options.logger.log({
        event: 'ai.scad.probe',
        timestampMs: options.clock.now(),
        available: result.available,
        sdkVersion: result.sdkVersion,
        reason: result.reason,
      });
      return result.available ? result : { ...result, hint: result.hint ?? INSTALL_HINT };
    } catch (error) {
      const message = redactText(error instanceof Error ? error.message : String(error), 200);
      options.logger.log({
        event: 'ai.scad.probe_failed',
        timestampMs: options.clock.now(),
        message,
      });
      return { available: false, reason: message, hint: INSTALL_HINT };
    }
  }

  async function generate(input: ScadGenerateInput): Promise<ScadGenerateResult> {
    const request = buildScadRequest(
      {
        partType: input.partType,
        parameters: input.parameters,
        requirementText: input.requirementText,
        envelope: input.envelope,
        ...(input.outputs === undefined ? {} : { outputs: input.outputs }),
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        ...(input.generation === undefined ? {} : { generation: input.generation }),
      },
      options.ids,
    );

    const validation = validateScadRequest(request);
    if (!validation.ok) {
      const first = validation.issues[0];
      return {
        ok: false,
        request,
        errors: [
          {
            code: 'SCAD_E_REQUEST_INVALID',
            message: first ? `${first.path}: ${first.message}` : '请求不合法',
          },
        ],
        commands: [],
        timedOut: false,
        message: '定制几何请求不合法',
      };
    }

    const availability = await probe();
    if (!availability.available) {
      return {
        ok: false,
        request,
        errors: [{ code: 'SCAD_E_UNAVAILABLE', message: availability.reason ?? 'SimpleCADAPI 不可用', hint: INSTALL_HINT }],
        commands: [],
        timedOut: false,
        message: '定制几何不可用（未检测到 SimpleCADAPI）',
      };
    }

    const startedAt = options.clock.now();
    let outcome;
    try {
      outcome = await options.runner.run(request);
    } catch (error) {
      const message = redactText(error instanceof Error ? error.message : String(error), 200);
      options.logger.log({
        event: 'ai.scad.run_failed',
        timestampMs: options.clock.now(),
        requestId: request.requestId,
        message,
      });
      return {
        ok: false,
        request,
        errors: [{ code: 'SCAD_E_RUN_FAILED', message }],
        commands: [],
        timedOut: false,
        message: '定制几何子进程执行失败',
      };
    }

    const latencyMs = options.clock.now() - startedAt;

    if (outcome.timedOut) {
      options.logger.log({
        event: 'ai.scad.timeout',
        timestampMs: options.clock.now(),
        requestId: request.requestId,
        latencyMs,
        timeoutMs: request.timeoutMs,
      });
      return {
        ok: false,
        request,
        errors: [{ code: 'SCAD_E_TIMEOUT', message: `生成超时（${request.timeoutMs} ms），进程已终止`, hint: '可减小模型复杂度或提高超时' }],
        commands: [],
        timedOut: true,
        message: '定制几何生成超时',
      };
    }

    const parsed = parseScadStdout(outcome.stdoutTail);
    const response = parsed.responses.find((item) => item.requestId === request.requestId) ?? parsed.responses[0];

    if (response === undefined) {
      return {
        ok: false,
        request,
        errors: [
          {
            code: 'SCAD_E_NO_RESPONSE',
            message: `子进程没有返回协议响应（exit=${String(outcome.exitCode)}）`,
            hint: redactText(outcome.stderrTail, 300) || undefined,
          },
        ],
        commands: [],
        timedOut: false,
        message: '定制几何没有返回结果',
      };
    }

    if (!response.ok) {
      const errors = response.errors ?? [{ code: 'SCAD_E_FAILED', message: '生成失败' }];
      options.logger.log({
        event: 'ai.scad.failed',
        timestampMs: options.clock.now(),
        requestId: request.requestId,
        code: errors[0]?.code,
        latencyMs,
      });
      return {
        ok: false,
        request,
        response,
        errors,
        // 失败**不删除旧资产、不改文档**：没有任何命令产出
        commands: [],
        timedOut: false,
        message: `定制几何生成失败：${redactText(errors[0]?.message ?? '', 200)}`,
      };
    }

    // 产物校验：路径必须落在 workspace 内且扩展名白名单；请求的每种产物都要有
    const files: { kind: ScadOutputKind; path: string }[] = [];
    const fileErrors: ScadResponseError[] = [];
    for (const kind of request.outputs) {
      const path = response.files[kind];
      if (typeof path !== 'string' || path.length === 0) {
        fileErrors.push({ code: 'SCAD_E_OUTPUT_MISSING', message: `缺少 ${kind} 产物` });
        continue;
      }
      if (!isSafeOutputPath(path)) {
        fileErrors.push({ code: 'SCAD_E_OUTPUT_UNSAFE', message: `${kind} 产物路径不在受限目录内：${path}` });
        continue;
      }
      files.push({ kind, path });
    }
    if (fileErrors.length > 0) {
      return {
        ok: false,
        request,
        response,
        errors: fileErrors,
        commands: [],
        timedOut: false,
        message: '定制几何产物校验未通过',
      };
    }

    // 交换校验领域的检查器（单位/包围盒/锚点/流形）
    if (options.inspect !== undefined && response.measured !== undefined) {
      const inspection = options.inspect.check({
        measured: response.measured,
        envelope: request.envelope,
        files,
      });
      if (!inspection.ok) {
        return {
          ok: false,
          request,
          response,
          errors: inspection.issues.map((issue) => ({
            code: issue.code,
            message: issue.message,
            ...(issue.hint === undefined ? {} : { hint: issue.hint }),
          })),
          commands: [],
          timedOut: false,
          message: '定制几何未通过几何检查',
        };
      }
    }

    const commands: DesignCommand[] = [];
    if (input.assetId !== undefined) {
      commands.push(
        buildAssetReplaceCommand({
          componentId: input.componentId,
          assetId: input.assetId,
          baseRevision: input.baseRevision,
          rationale: `定制部件生成（${response.provenance?.sdkVersion ?? 'unknown'}）`,
        }),
      );
      // 01 §5.6 第 5 条：定制产物先落为**未绑定**资产
      commands.push({
        schema: 'fastlda.command/v1',
        type: 'component.set_mount',
        payload: { componentId: input.componentId, mount: { unbound: true } },
        source: 'ai',
        baseRevision: input.baseRevision,
        rationale: '定制资产尚未校准安装点，先标记为未绑定',
      });
    }

    options.logger.log({
      event: 'ai.scad.ok',
      timestampMs: options.clock.now(),
      requestId: request.requestId,
      latencyMs,
      sdkVersion: response.provenance?.sdkVersion,
      outputCount: files.length,
      bboxMax: response.measured?.bbox[0],
      scriptHash: hash(JSON.stringify(request.parameters)),
    });

    return {
      ok: true,
      request,
      response,
      errors: [],
      commands,
      timedOut: false,
      message:
        input.assetId === undefined
          ? '定制几何已生成；尚未登记资产，无法进入装配'
          : '定制几何已生成，待预览确认后替换部件',
    };
  }

  return { probe, generate };
}

/** 未安装/不可用时的统一错误（A20：按钮禁用 + 安装指引，其余功能正常） */
export function scadUnavailableError(probe: ScadProbeResult): AiError {
  return new AiError('AI_E_SCAD_UNAVAILABLE', probe.reason ?? 'SimpleCADAPI 不可用', {
    hintKey: 'help.ai.simplecadapi',
  });
}
