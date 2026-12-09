/**
 * 设计上下文构建 `fastlda.ai-context/v1`（04 §5.4 / 01 §5.6 第 2 条）
 *
 * 三条硬规则：
 * 1. **只发"焦点子树 + 兄弟 + 选中"**，不发送整份文档；`params` 只发白名单键；
 * 2. **体积上限**：部件数 ≤ 80、字节数 ≤ 60k（可配），超限裁剪并标 `truncated:true`；
 * 3. **绝不含**密钥、绝对路径、其他项目、历史补丁；用户可控文本（名称/备注）一律
 *    去控制字符 + 截断 64 字符 + 转义，**只作数据**（防提示注入，04 A19）。
 *
 * 纯函数：给定同一 `source` + `limits` + `policy`，输出逐字节相同（可做黄金回归）。
 */

import { createDefaultCommandCatalog } from '../commands/command-catalog';
import { redactText } from '../redact/redactor';
import type {
  AiContext,
  AiContextView,
  AiPolicy,
  AiPolicySummary,
  AvailableRule,
  ComponentId,
  ContextComponent,
  ContextLink,
  ContextRelation,
  DesignContextSource,
  ParamValue,
  RecentOperation,
  Vec3,
} from '../types';

export interface ContextLimits {
  maxComponents: number
  maxBytes: number
  maxDepth: number
  /** 名称/备注截断长度（04 §5.4：64 字符） */
  textMaxLength: number
  /** 最近操作条数（04 §5.4：最近 5 条已提交） */
  recentOperations: number
  /** 翼面截面最多带几条（超出只给数量，避免上下文爆炸） */
  maxSections: number
}

export const DEFAULT_CONTEXT_LIMITS: ContextLimits = {
  maxComponents: 80,
  maxBytes: 60_000,
  maxDepth: 2,
  textMaxLength: 64,
  recentOperations: 5,
  maxSections: 12,
};

export interface BuildContextInput {
  source: DesignContextSource
  policy: AiPolicy
  focus?: { rootIds?: ComponentId[]; depth?: number; includeSiblings?: boolean }
  limits?: Partial<ContextLimits>
  view?: AiContextView
}

/** 手写 UTF-8 字节长度：不依赖 `TextEncoder`（保持内核零环境全局） */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // 代理对：一对 4 字节
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * 用户可控文本的清洗（名称、备注、标签）：
 * 去掉控制字符与换行、把反引号/尖括号替换成全角等价物（防止把内容"围栏"成指令）、
 * 折叠空白、按字符数截断。**不做语义判断**——注入防护靠"内容始终是 JSON 里的数据"。
 */
export function sanitizeUserText(input: unknown, maxLength = 64): string {
  const text = typeof input === 'string' ? input : input === null || input === undefined ? '' : String(input);
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      out += ' ';
      continue;
    }
    if (char === '`') {
      out += "'";
      continue;
    }
    if (char === '<' || char === '>') {
      out += char === '<' ? '‹' : '›';
      continue;
    }
    out += char;
  }
  out = out.replace(/\s+/g, ' ').trim();
  const chars = Array.from(out);
  if (chars.length > maxLength) {
    out = `${chars.slice(0, Math.max(0, maxLength - 1)).join('')}…`;
  }
  return redactText(out);
}

/** 参数白名单：按部件类型只发"与几何/语义有关"的键（04 §5.4） */
const PARAM_ALLOW_LIST: Record<string, readonly string[]> = {
  rot: ['diameter', 'bladeCount', 'spinDir', 'spinAxis', 'spin', 'display', 'pitch', 'hubDiameter', 'bladeShape'],
  prop: ['diameter', 'bladeCount', 'spinDir', 'spinAxis', 'pitch', 'hubDiameter', 'bladeShape', 'display'],
  duct: ['innerDiameter', 'height', 'wallThickness', 'lipRadius', 'tipClearance', 'spinAxis'],
  arm: ['root', 'tip', 'section', 'diameter', 'taper', 'length'],
  body: ['length', 'width', 'height', 'sections'],
  wing: [
    'wingMode',
    'span',
    'rootChord',
    'tipChord',
    'taper',
    'sweepDeg',
    'sweepLocation',
    'dihedralDeg',
    'twistDeg',
    'incidenceDeg',
    'airfoil',
    'airfoilId',
    'airfoilInvert',
    'capRoot',
    'capTip',
    'symmetric',
    // 截面模式（D16 互斥）下模板标量不存在，只有 sections；由 filterParams 逐条裁剪到关键字段
    'sections',
  ],
  tilt: [],
  motor: ['diameter', 'length', 'kv'],
  power: [],
  gear: ['length', 'width', 'height'],
  load: ['length', 'width', 'height', 'massG'],
  asm: [],
  misc: [],
};

const GENERIC_PARAM_DENY = /(hash|preview|thumb|material|texture|cache|internal|debug|binary|base64)/i;

function filterParams(
  type: string,
  params: Record<string, ParamValue>,
  maxSections: number,
): Record<string, ParamValue> {
  const allowList = PARAM_ALLOW_LIST[type];
  const out: Record<string, ParamValue> = {};

  for (const key of Object.keys(params)) {
    if (GENERIC_PARAM_DENY.test(key)) continue;
    if (allowList !== undefined && allowList.length > 0 && !allowList.includes(key)) continue;
    if (allowList !== undefined && allowList.length === 0) continue;

    const value = params[key];
    if (value === undefined) continue;

    // 翼面截面：只发"站位/弦长/扭转/sid"，且条数有上限（其余只给数量）
    if (key === 'sections' && Array.isArray(value)) {
      const sections = value.slice(0, maxSections).map((section) => {
        if (typeof section !== 'object' || section === null) return section;
        const record = section as Record<string, unknown>;
        const summary: Record<string, unknown> = {};
        for (const field of ['sid', 'stationSpan', 'chord', 'twistDeg', 'dihedralDeg', 'airfoilId', 'thicknessScale']) {
          if (record[field] !== undefined) summary[field] = record[field];
        }
        return summary;
      });
      out[key] = sections as unknown as ParamValue;
      continue;
    }

    out[key] = value;
  }

  return out;
}

function toVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function projectComponent(component: ContextComponent, limits: ContextLimits): ContextComponent {
  const projected: ContextComponent = {
    id: component.id,
    type: component.type,
    name: sanitizeUserText(component.name, limits.textMaxLength),
    parentId: component.parentId,
    order: component.order,
    frame: {
      position: toVec3(component.frame.position) ?? [0, 0, 0],
      rotationDeg: toVec3(component.frame.rotationDeg) ?? [0, 0, 0],
    },
    params: filterParams(component.type, component.params, limits.maxSections),
  };
  if (component.role !== undefined) projected.role = component.role;
  if (component.frame.scale !== undefined) {
    const scale = toVec3(component.frame.scale);
    if (scale !== null) projected.frame.scale = scale;
  }
  if (component.geometry !== undefined) {
    projected.geometry = {
      templateId: sanitizeUserText(component.geometry.templateId, limits.textMaxLength),
      generatorVersion: sanitizeUserText(component.geometry.generatorVersion, limits.textMaxLength),
    };
  }
  if (component.assetId !== undefined) projected.assetId = sanitizeUserText(component.assetId, limits.textMaxLength);
  if (component.mount !== undefined) projected.mount = { ...component.mount };
  if (component.tags !== undefined) {
    projected.tags = component.tags.slice(0, 8).map((tag) => sanitizeUserText(tag, limits.textMaxLength));
  }
  if (component.notes !== undefined) projected.notes = sanitizeUserText(component.notes, limits.textMaxLength);
  if (component.paramSources !== undefined) projected.paramSources = { ...component.paramSources };
  return projected;
}

/** 选中 → 焦点子树 → 兄弟 → 其余（按此顺序填充，超限时从尾部裁掉） */
function collectIds(
  source: DesignContextSource,
  ids: ComponentId[],
  depth: number,
  includeSiblings: boolean,
  limits: ContextLimits,
): { ids: ComponentId[]; total: number } {
  const byId = new Map<ComponentId, ContextComponent>();
  for (const component of source.components) byId.set(component.id, component);

  const childrenOf = new Map<ComponentId | null, ContextComponent[]>();
  for (const component of source.components) {
    const bucket = childrenOf.get(component.parentId) ?? [];
    bucket.push(component);
    childrenOf.set(component.parentId, bucket);
  }
  for (const bucket of childrenOf.values()) bucket.sort((a, b) => a.order - b.order);

  const roots = ids.filter((id) => byId.has(id));
  const ordered: ComponentId[] = [];
  const seen = new Set<ComponentId>();

  const pushUnique = (id: ComponentId): void => {
    if (seen.has(id)) return;
    if (!byId.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };

  // 1) 焦点根（按用户给出的顺序）
  for (const id of roots) pushUnique(id);

  // 2) 向下 BFS，最多 depth 层
  let frontier = roots.slice();
  for (let level = 0; level < Math.max(0, depth); level += 1) {
    const next: ComponentId[] = [];
    for (const id of frontier) {
      for (const child of childrenOf.get(id) ?? []) {
        pushUnique(child.id);
        next.push(child.id);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  // 3) 兄弟（父级同层的其他部件）
  if (includeSiblings) {
    for (const id of ordered.slice()) {
      const component = byId.get(id);
      if (component === undefined) continue;
      for (const sibling of childrenOf.get(component.parentId) ?? []) {
        pushUnique(sibling.id);
      }
    }
  }

  // 4) 焦点根的祖先链（让模型知道挂在哪，只给 id 与名称，也走同一套裁剪）
  for (const id of roots) {
    let cursor = byId.get(id)?.parentId ?? null;
    let guard = 0;
    while (cursor !== null && guard < 16) {
      pushUnique(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
      guard += 1;
    }
  }

  // 返回 `total`：裁剪**前**实际可达的部件数，供上层判断 truncated
  const total = ordered.length;
  const capped = total <= limits.maxComponents ? ordered : ordered.slice(0, limits.maxComponents);
  return { ids: capped, total };
}

function policySummary(policy: AiPolicy): AiPolicySummary {
  const catalog = createDefaultCommandCatalog();
  const allowed =
    policy.allowedCommandTypes === null
      ? catalog.keys().filter((key) => !policy.deniedCommandTypes.includes(key))
      : policy.allowedCommandTypes.filter((key) => !policy.deniedCommandTypes.includes(key));
  return {
    mode: 'preview_only',
    allowedCommands: allowed.slice(),
    forbiddenActions: ['save_project', 'open_project', 'export', 'run_script', 'read_secret', 'write_file'],
    maxCommandsPerPlan: policy.maxCommandsPerPlan,
  };
}

/**
 * 构建上下文。可确定性重放：不读时间、不读随机、不读环境。
 */
export function buildAiContext(input: BuildContextInput): AiContext {
  const limits: ContextLimits = { ...DEFAULT_CONTEXT_LIMITS, ...(input.limits ?? {}) };
  const source = input.source;
  const depth = input.focus?.depth ?? limits.maxDepth;
  const includeSiblings = input.focus?.includeSiblings ?? true;

  const selection = source.selection.filter((id) => source.components.some((component) => component.id === id));
  const focusRoots = (input.focus?.rootIds ?? []).length > 0 ? (input.focus?.rootIds ?? []) : selection;
  const roots = focusRoots.length > 0 ? focusRoots : source.components.filter((c) => c.parentId === null).map((c) => c.id);

  const collected = collectIds(source, roots, depth, includeSiblings, limits);
  const orderedIds = collected.ids;
  // 只要"可达部件数 > 实际发送条数"，就必须标 truncated（数量裁剪或后续字节裁剪都算）
  let truncated = collected.total > orderedIds.length;
  const byId = new Map<ComponentId, ContextComponent>();
  for (const component of source.components) byId.set(component.id, component);

  let components: ContextComponent[] = orderedIds
    .map((id) => byId.get(id))
    .filter((component): component is ContextComponent => component !== undefined)
    .map((component) => projectComponent(component, limits));

  const included = new Set(components.map((component) => component.id));

  const links: ContextLink[] = (source.links ?? [])
    .filter(
      (link) =>
        included.has(link.to.componentId) ||
        (link.from.scope === 'component' && included.has(link.from.componentId)),
    )
    .slice(0, 64)
    .map((link) => ({ ...link }));

  const relations: ContextRelation[] = (source.relations ?? [])
    .filter((relation) => relation.memberIds.some((id) => included.has(id)))
    .slice(0, 32)
    .map((relation) => ({ ...relation, memberIds: relation.memberIds.slice() }));

  const availableRules: AvailableRule[] = (source.availableRules ?? []).slice(0, 16).map((rule) => ({
    ...rule,
    fields: rule.fields.map((field) => ({ ...field })),
  }));

  const recentOperations: RecentOperation[] = (source.recentOperations ?? [])
    .slice(-Math.max(0, limits.recentOperations))
    .map((operation) => ({
      ...operation,
      label: operation.label === undefined ? undefined : sanitizeUserText(operation.label, limits.textMaxLength),
      affectedIds: operation.affectedIds.slice(0, 16),
    }));

  const globals: Record<string, number | string | boolean> = {};
  for (const key of Object.keys(source.globals ?? {})) {
    const value = (source.globals ?? {})[key];
    if (value === undefined) continue;
    globals[sanitizeUserText(key, limits.textMaxLength)] =
      typeof value === 'string' ? sanitizeUserText(value, limits.textMaxLength) : value;
  }

  let context: AiContext = {
    schema: 'fastlda.ai-context/v1',
    revision: source.revision,
    units: { length: 'mm', angle: 'deg', mass: 'g' },
    axes: { forward: '+X', right: '+Y', up: '+Z', eulerOrder: 'Rz*Ry*Rx' },
    selection,
    focus: { rootIds: roots.slice(0, 16), depth, includeSiblings },
    components,
    links,
    relations,
    availableRules,
    recentOperations,
    globals,
    view: input.view ?? { included: false, reason: 'imageSendingDisabled' },
    limits: {
      maxComponents: limits.maxComponents,
      maxBytes: limits.maxBytes,
      truncated,
      bytes: 0,
    },
    policy: policySummary(input.policy),
  };

  // 字节上限：从尾部丢部件直到满足（保留焦点根，最小保留 1 个）
  let bytes = utf8ByteLength(JSON.stringify(context));
  while (bytes > limits.maxBytes && components.length > 1) {
    const dropCount = Math.max(1, Math.ceil((bytes - limits.maxBytes) / 2048));
    components = components.slice(0, Math.max(1, components.length - dropCount));
    truncated = true;
    context = {
      ...context,
      components,
      links: context.links.filter(
        (link) =>
          components.some((component) => component.id === link.to.componentId) ||
          (link.from.scope === 'component' &&
            components.some((component) => component.id === (link.from as { componentId: string }).componentId)),
      ),
      relations: context.relations.filter((relation) =>
        relation.memberIds.some((id) => components.some((component) => component.id === id)),
      ),
      limits: { ...context.limits, truncated: true },
    };
    bytes = utf8ByteLength(JSON.stringify(context));
  }

  context.limits.bytes = bytes;
  return context;
}

/** 把上下文转成给模型看的紧凑 JSON 文本（已脱敏；不含任何运行时对象） */
export function stringifyContext(context: AiContext): string {
  return JSON.stringify(context);
}

/**
 * 把一次"用户回合"转成 Chat Completions 的多模态内容。
 * 图像只在 `view.included === true` 时进入；`data:image/png;base64,` 前缀在这里拼（Ollama 只接受 base64）。
 */
export function buildUserContent(
  context: AiContext,
  userText: string,
  webImages: import('../types').AiImageAttachment[] = [],
): ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] {
  const textPart = { type: 'text' as const, text: `${userText}\n\n# 设计上下文（只读 JSON）\n${stringifyContext(context)}` };
  const images = [
    ...(context.view.included && context.view.image ? [context.view.image] : []),
    ...webImages,
  ].slice(0, 3);
  return [
    textPart,
    ...images.map(image => ({
      type: 'image_url' as const,
      image_url: { url: `data:${image.mime};base64,${image.dataBase64}` },
    })),
  ];
}
