/**
 * 会话状态（`fastlda.session/v1`）—— **不入历史、不进设计文档**（决策 D11）。
 *
 * 落盘边界：
 * - `hiddenIds` / `camera` / `panel` / `tiltState` → 可存 `ui.json`
 * - `selection` → **不落盘**（崩溃恢复不恢复选择，避免恢复后误编辑上次选中的对象）
 *
 * 倾转的"当前显示到哪个命名姿态"是纯视图状态；改**设计姿态**要走 `relation.update_rule`。
 */
import type { ComponentId, DocumentId, RelationId } from './ids.js';
import type { Vec3 } from './units.js';
import { SESSION_SCHEMA } from './design.js';

export interface SessionCamera {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  projection: 'persp' | 'ortho';
}

export interface SessionPanel {
  activeTab?: string;
  collapsedGroups?: string[];
}

export interface TiltDisplayState {
  state?: string;
  overrideDeg?: number;
}

export interface UiSessionState {
  schema: typeof SESSION_SCHEMA;
  documentId: DocumentId;
  /** 与所对应文档 revision 对齐，仅用于崩溃恢复时的"选哪个恢复点"。 */
  basedOnRevision: number;
  /** 仅内存：不进历史、不落盘；作为命令参数快照与 AI 上下文使用。 */
  selection: ComponentId[];
  /** 落盘（ui.json）：隐藏是视图状态，H 不改变工程几何。 */
  hiddenIds: ComponentId[];
  isolatedIds?: ComponentId[];
  camera: SessionCamera;
  panel: SessionPanel;
  /** 倾转显示态：只影响渲染用的 tilt 角，不改 `relations[].rule.tiltAngleDeg`。 */
  tiltState?: Record<RelationId, TiltDisplayState>;
}

export const DEFAULT_CAMERA: SessionCamera = {
  position: [1400, -1800, 1100],
  target: [0, 0, 0],
  up: [0, 0, 1],
  projection: 'persp',
};

export function createDefaultSessionState(
  documentId: DocumentId,
  revision = 0,
): UiSessionState {
  return {
    schema: SESSION_SCHEMA,
    documentId,
    basedOnRevision: revision,
    selection: [],
    hiddenIds: [],
    camera: { ...DEFAULT_CAMERA, position: [...DEFAULT_CAMERA.position] as Vec3, target: [...DEFAULT_CAMERA.target] as Vec3, up: [...DEFAULT_CAMERA.up] as Vec3 },
    panel: {},
  };
}

/**
 * 落盘版本（D11）：剔除 `selection`；其余字段原样保留。
 * `ui.json` 允许丢弃——解析失败就重建默认，绝不因为 UI 状态坏了而阻塞打开项目。
 */
export function toPersistedSession(state: UiSessionState): Omit<UiSessionState, 'selection'> {
  const { selection: _selection, ...rest } = state;
  return rest;
}

export function applyPersistedSession(
  persisted: Partial<Omit<UiSessionState, 'selection'>>,
  fallbackDocumentId: DocumentId,
): UiSessionState {
  const base = createDefaultSessionState(fallbackDocumentId, persisted.basedOnRevision ?? 0);
  return {
    ...base,
    ...persisted,
    schema: SESSION_SCHEMA,
    documentId: persisted.documentId ?? fallbackDocumentId,
    selection: [],
  };
}
