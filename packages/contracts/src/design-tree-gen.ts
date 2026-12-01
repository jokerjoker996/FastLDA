/** LLM 生成树契约：短符号引用只在一次生成任务内有效。 */

export const DESIGN_TREE_GEN_SCHEMA = 'fastlda.design-tree-gen/v1' as const
export const DESIGN_TREE_GEN_SCHEMA_VERSION = 1 as const

export interface DesignTreeGenFrame {
  position?: [number, number, number]
  rotationDeg?: [number, number, number]
  scale?: [number, number, number]
}

export interface DesignTreeGenNode {
  ref: string
  type: string
  name?: string
  geometry: { templateId: string; generatorVersion?: string }
  params?: Record<string, unknown>
  frame?: DesignTreeGenFrame
  children?: DesignTreeGenNode[]
  role?: string
  tags?: string[]
  notes?: string[]
}

export interface DesignTreeGenInput {
  schema: typeof DESIGN_TREE_GEN_SCHEMA
  name?: string
  roots: DesignTreeGenNode[]
  relations?: unknown[]
  links?: unknown[]
  globals?: Record<string, number | string | boolean>
  acceptance?: unknown[]
}

/** 编译上下文由宿主注入；模型不得提供这些字段。 */
export interface DesignTreeCompileContext {
  seed: string
  appVersion: string
  createdAtMs?: number
  documentId?: string
  baseRevision?: number
  /** parseLlmDesignText 的原文哈希；缺省时编译器计算规范化输入哈希。 */
  sourceHash?: string
}
