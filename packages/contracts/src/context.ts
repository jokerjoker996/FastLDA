/**
 * AI 只读上下文（`fastlda.ai-context/v1`）。
 *
 * 硬约束（01 §5.6）：AI 只读本结构，**不发送整份文档、不发送历史补丁、不发送任何密钥**；
 * 写操作只有 `preview → applyPreview/rejectPreview` 或 `commit`，且 `source` 恒为 `'ai'`。
 */
import type { ComponentId, LinkId, RelationId } from './ids.js';
import type { CommandRefs, ComponentFrame, ParamSource } from './design.js';
import type { RelationKind } from './design.js';

export const AI_CONTEXT_SCHEMA = 'fastlda.ai-context/v1' as const;

export interface ContextComponent {
  id: ComponentId;
  type: string;
  role?: string;
  name: string;
  parentId: ComponentId | null;
  frame: ComponentFrame;
  /** 只给"必要参数"：尺寸类与来源标记，不给整份 params。 */
  params: Record<string, unknown>;
  paramSources: Record<string, ParamSource>;
  assetId?: string;
  tags?: string[];
  mount?: { mode?: 'free' | 'anchored'; parentAnchor?: string; unbound?: boolean };
}

export interface ContextRelation {
  id: RelationId;
  kind: RelationKind;
  memberIds: ComponentId[];
  linkPolicy: 'instance' | 'independent';
  ruleSummary: Record<string, unknown>;
}

export interface ContextLink {
  id: LinkId;
  from: { scope: 'global'; key: string } | { scope: 'component'; componentId: ComponentId; param: string };
  to: { componentId: ComponentId; param: string };
  enabled: boolean;
}

export interface DesignContext {
  schema: typeof AI_CONTEXT_SCHEMA;
  documentId: string;
  name: string;
  revision: number;
  units: { length: 'mm'; angle: 'deg' };
  axes: { forward: '+X'; right: '+Y'; up: '+Z'; eulerOrder: 'Rz*Ry*Rx' };
  /** 当前选择（会话层只读副本）。 */
  selection: ComponentId[];
  /** 选中部件 + 直接相邻部件（父级/子级），不做全量导出。 */
  components: ContextComponent[];
  relations: ContextRelation[];
  links: ContextLink[];
  /** 生成命令时可用的布局规则种类。 */
  availableRules: RelationKind[];
  /** 允许生成的命令类型白名单（= 命令注册表）。 */
  commandTypes: string[];
  /** 最近操作摘要（来自会话内 `HistoryEntry.label`，不含补丁）。 */
  recentActions: string[];
  counts: {
    components: number;
    links: number;
    relations: number;
    assets: number;
    airfoils: number;
  };
  /** 校验摘要（`design.validate` 的只读产物），不写文档。 */
  warnings?: { code: string; message: string; refs?: CommandRefs }[];
}
