/**
 * SimpleCADAPI 桥协议 `fastlda.scad.request/v1` / `fastlda.scad.response/v1`（04 §5.6）
 *
 * 定位：SimpleCADAPI 只做"定制部件与精确几何"，**不接管设计文档**。
 * 产物一律先落为**未绑定资产**，必须经已注册命令 `asset.replace_component_asset`
 * 才能进入装配（01 §5.6 第 5 条），失败不删除旧资产、不改文档。
 *
 * 进程边界（主进程负责实现 `ScadRunnerPort`）：
 * ```
 * spawn: <fastlda-python> -m fastlda_scad_bridge --workspace <tmp>/scad_<runId> --timeout 120
 *   cwd = workspace（受限目录）
 *   环境变量白名单（清掉一切密钥类变量）
 *   仅允许写 workspace；输出扩展名白名单 .py/.step/.stl/.glb/.json/.png
 *   超时 → 终止 + 清理 workspace
 *   stdout = JSON lines
 * ```
 * 本模块不含任何进程/文件 API：只做协议校验与命令构造。
 */

import type { DesignCommand, IdFactoryPort, ScadOutputKind, ScadRequest, ScadResponse, ScadResponseError, Vec3 } from '../types';

export const SCAD_REQUEST_SCHEMA = 'fastlda.scad.request/v1' as const;
export const SCAD_RESPONSE_SCHEMA = 'fastlda.scad.response/v1' as const;

/** 允许的产物扩展名（其余一律拒绝，避免把可执行文件写进 workspace 后被误用） */
export const ALLOWED_OUTPUT_EXTENSIONS: readonly string[] = ['.py', '.step', '.stp', '.stl', '.glb', '.json', '.png'];

/** 子进程环境变量白名单（04 §5.6：不得继承任何密钥环境变量） */
export const CHILD_ENV_ALLOW_LIST: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'LANG',
  'LC_ALL',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONIOENCODING',
  'VIRTUAL_ENV',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'APPDATA',
  'LOCALAPPDATA',
];

const SECRET_ENV_PATTERN = /(key|token|secret|password|passwd|credential|auth|proxy)/i;

export interface ScadRequestInput {
  partType: string
  parameters: Record<string, number | string | boolean>
  requirementText: string
  envelope: { maxBBox: Vec3; mountPoint: Vec3; axis: Vec3 }
  outputs?: ScadOutputKind[]
  timeoutMs?: number
  runId?: string
  generation?: { providerId: string; model: string }
}

export function buildScadRequest(input: ScadRequestInput, ids: IdFactoryPort): ScadRequest {
  const request: ScadRequest = {
    schema: SCAD_REQUEST_SCHEMA,
    requestId: ids.next('scad'),
    runId: input.runId ?? ids.next('airun'),
    partType: input.partType,
    units: 'mm',
    parameters: input.parameters,
    requirementText: input.requirementText,
    envelope: input.envelope,
    outputs: input.outputs ?? ['stl', 'glb'],
    timeoutMs: Math.max(5_000, Math.min(input.timeoutMs ?? 120_000, 600_000)),
  };
  if (input.generation !== undefined) request.generation = input.generation;
  return request;
}

export interface ScadValidationIssue {
  path: string
  message: string
}

export function validateScadRequest(request: ScadRequest): { ok: boolean; issues: ScadValidationIssue[] } {
  const issues: ScadValidationIssue[] = [];
  const push = (path: string, message: string): void => {
    issues.push({ path, message });
  };

  if (request.schema !== SCAD_REQUEST_SCHEMA) push('schema', `必须是 ${SCAD_REQUEST_SCHEMA}`);
  if (typeof request.requestId !== 'string' || request.requestId.length === 0) push('requestId', '必填');
  if (typeof request.partType !== 'string' || request.partType.length === 0) push('partType', '必填');
  if (request.units !== 'mm') push('units', "只能是 'mm'（内部单位固定 mm，01 §5.2 D2）");
  if (!Number.isInteger(request.timeoutMs) || request.timeoutMs <= 0) push('timeoutMs', '必须是正整数');
  if (typeof request.requirementText !== 'string') push('requirementText', '必须是字符串');

  for (const key of Object.keys(request.parameters ?? {})) {
    const value = request.parameters[key];
    if (typeof value === 'number' && !Number.isFinite(value)) {
      push(`parameters.${key}`, '数值必须有限');
    }
  }

  for (const axis of ['maxBBox', 'mountPoint', 'axis'] as const) {
    const vec = request.envelope?.[axis];
    if (!isVec3(vec)) push(`envelope.${axis}`, '必须是三个有限数值');
  }

  const outputs = request.outputs ?? [];
  if (outputs.length === 0) push('outputs', '至少给一种产物');
  for (const output of outputs) {
    if (output !== 'step' && output !== 'stl' && output !== 'glb') {
      push('outputs', `不支持的产物类型：${String(output)}`);
    }
  }

  return { ok: issues.length === 0, issues };
}

function isVec3(value: unknown): value is Vec3 {
  if (!Array.isArray(value) || value.length !== 3) return false;
  return value.every((item) => typeof item === 'number' && Number.isFinite(item));
}

export interface ScadParseResult {
  responses: ScadResponse[]
  /** 无法解析的行（截断保存，仅用于主进程排障；不写日志原文） */
  noise: string[]
}

/**
 * 解析 stdout 的 JSON lines。
 * 容忍三种噪声：空行、日志行、被截断的末行（超时被杀时常见）。
 */
export function parseScadStdout(stdout: string): ScadParseResult {
  const responses: ScadResponse[] = [];
  const noise: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (!line.startsWith('{')) {
      noise.push(line.slice(0, 200));
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      noise.push(line.slice(0, 200));
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      noise.push(line.slice(0, 200));
      continue;
    }
    const record = parsed as Record<string, unknown>;
    if (record.schema !== SCAD_RESPONSE_SCHEMA) {
      noise.push(line.slice(0, 200));
      continue;
    }
    responses.push(normalizeResponse(record));
  }
  return { responses, noise };
}

function normalizeResponse(record: Record<string, unknown>): ScadResponse {
  const files: Partial<Record<ScadOutputKind, string>> = {};
  if (typeof record.files === 'object' && record.files !== null) {
    const rawFiles = record.files as Record<string, unknown>;
    for (const kind of ['step', 'stl', 'glb'] as const) {
      const value = rawFiles[kind];
      if (typeof value === 'string' && value.length > 0) files[kind] = value;
    }
  }

  const errors: ScadResponseError[] = [];
  if (Array.isArray(record.errors)) {
    for (const item of record.errors) {
      if (typeof item !== 'object' || item === null) continue;
      const error = item as Record<string, unknown>;
      errors.push({
        code: typeof error.code === 'string' ? error.code : 'SCAD_E_UNKNOWN',
        message: typeof error.message === 'string' ? error.message : '',
        ...(typeof error.measured === 'object' && error.measured !== null
          ? { measured: error.measured as Record<string, unknown> }
          : {}),
        ...(typeof error.hint === 'string' ? { hint: error.hint } : {}),
      });
    }
  }

  const response: ScadResponse = {
    schema: SCAD_RESPONSE_SCHEMA,
    requestId: typeof record.requestId === 'string' ? record.requestId : '',
    ok: record.ok === true,
    files,
  };
  if (typeof record.measured === 'object' && record.measured !== null) {
    const measured = record.measured as Record<string, unknown>;
    const bbox = isVec3(measured.bbox) ? (measured.bbox as Vec3) : ([0, 0, 0] as Vec3);
    response.measured = {
      bbox,
      units: 'mm',
      ...(typeof measured.volumeMm3 === 'number' ? { volumeMm3: measured.volumeMm3 } : {}),
      ...(Array.isArray(measured.anchorCandidates)
        ? {
            anchorCandidates: measured.anchorCandidates
              .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
              .slice(0, 32)
              .map((item) => ({
                kind: typeof item.kind === 'string' ? item.kind : 'unknown',
                ref: typeof item.ref === 'string' ? item.ref : '',
                normal: isVec3(item.normal) ? (item.normal as Vec3) : ([0, 0, 1] as Vec3),
              })),
          }
        : {}),
    };
  }
  if (typeof record.provenance === 'object' && record.provenance !== null) {
    const provenance = record.provenance as Record<string, unknown>;
    response.provenance = {
      sdk: typeof provenance.sdk === 'string' ? provenance.sdk : 'simplecadapi',
      sdkVersion: typeof provenance.sdkVersion === 'string' ? provenance.sdkVersion : 'unknown',
      script: typeof provenance.script === 'string' ? provenance.script : '',
      scriptHash: typeof provenance.scriptHash === 'string' ? provenance.scriptHash : '',
      requirementTextHash: typeof provenance.requirementTextHash === 'string' ? provenance.requirementTextHash : '',
      generatedAtMs: typeof provenance.generatedAtMs === 'number' ? provenance.generatedAtMs : 0,
      ...(typeof provenance.model === 'string' ? { model: provenance.model } : {}),
    };
  }
  if (Array.isArray(record.warnings)) {
    response.warnings = record.warnings.filter((item): item is string => typeof item === 'string').slice(0, 32);
  }
  if (errors.length > 0) response.errors = errors;

  return response;
}

/**
 * 产物路径必须是 workspace 内的相对路径、且扩展名在白名单内。
 * 拒绝 `..`、绝对路径、盘符与 UNC（防止子进程把东西写到 workspace 外）。
 */
export function isSafeOutputPath(filePath: string): boolean {
  if (typeof filePath !== 'string' || filePath.length === 0) return false;
  if (filePath.includes('..')) return false;
  if (filePath.startsWith('/') || filePath.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(filePath)) return false;
  if (filePath.startsWith('//') || filePath.startsWith('\\\\')) return false;
  const lower = filePath.toLowerCase();
  return ALLOWED_OUTPUT_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/**
 * 子进程环境变量：白名单 + 过滤密钥类变量。
 * 环境变量会进崩溃转储与 `process.env` 快照，因此密钥**绝不能**从这里传给子进程（04 §4.6）。
 */
export function filteredChildEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(env)) {
    const value = env[key];
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (!CHILD_ENV_ALLOW_LIST.includes(upper)) continue;
    if (SECRET_ENV_PATTERN.test(key)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * 定制部件的成品必须经**已注册命令** `asset.replace_component_asset` 进入装配。
 * 这里只**构造**命令，不执行；调用方必须把它交给统一的 preview → applyPreview 流程。
 */
export function buildAssetReplaceCommand(input: {
  componentId: string
  assetId: string
  baseRevision: number
  rationale: string
  params?: Record<string, unknown>
}): DesignCommand {
  return {
    schema: 'fastlda.command/v1',
    type: 'asset.replace_component_asset',
    payload: {
      componentId: input.componentId,
      assetId: input.assetId,
      // 资产替换与随之改变的参数必须在**同一事务**内（01 §5.6.3 AC-43）
      ...(input.params === undefined ? {} : { params: input.params }),
    },
    source: 'ai',
    baseRevision: input.baseRevision,
    rationale: input.rationale,
  };
}

/** 稳定的非加密摘要（FNV-1a 32 位）。真实实现必须在主进程用 sha256（见 `scad-adapter` 注释） */
export function fnv1a32Hex(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
