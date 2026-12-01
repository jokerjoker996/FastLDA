/** 从严格树或 LLM 编译结果创建新设计；不是现有项目的合并器。 */

import { FastLDAError, type FastLDADocument } from '@fastlda/contracts'
import { loadDesignDocument } from '../persistence.js'
import { isEmptyDocument } from '../document.js'
import { deepClone } from '../structural.js'
import type { CommandSpec } from './spec.js'
import { payloadEnum, payloadObject, payloadString } from './spec.js'

export interface CandidateImportPayload {
  candidate: Record<string, unknown>
  sourceFormat: 'design-tree' | 'design-tree-gen'
  contentHash: string
  schemaHash: string
}

function noPersistentMesh(value: unknown, path: string): void {
  if (Array.isArray(value)) { value.forEach((item, index) => noPersistentMesh(item, `${path}[${index}]`)); return }
  if (typeof value !== 'object' || value === null) return
  for (const [key, child] of Object.entries(value)) {
    if (key === 'mesh') throw new FastLDAError({ code: 'E_SCHEMA', message: `${path}.mesh 不允许模型直接提供持久网格；请走受控资产流程` })
    noPersistentMesh(child, `${path}.${key}`)
  }
}

export const candidateImport: CommandSpec<CandidateImportPayload> = {
  type: 'doc.import_candidate',
  parsePayload(payload) {
    return {
      candidate: payloadObject(payload, 'candidate'),
      sourceFormat: payloadEnum(payload, 'sourceFormat', ['design-tree', 'design-tree-gen'] as const),
      contentHash: payloadString(payload, 'contentHash'),
      schemaHash: payloadString(payload, 'schemaHash'),
    }
  },
  validate(document, payload) {
    if (!isEmptyDocument(document)) throw new FastLDAError({ code: 'E_INVARIANT', message: 'LLM 候选首版只能创建新设计；已有项目请另存后新建，不支持隐式整树覆盖或合并' })
    noPersistentMesh(payload.candidate, 'candidate')
    const loaded = loadDesignDocument(payload.candidate)
    if (!loaded.ok) throw new FastLDAError({ code: loaded.error?.code ?? 'E_SCHEMA', message: loaded.error?.message ?? '候选未通过核心加载', refs: loaded.error?.refs })
  },
  apply(draft, payload) {
    const candidate = deepClone(payload.candidate)
    for (const key of Object.keys(draft)) delete draft[key as keyof FastLDADocument]
    Object.assign(draft, candidate)
  },
  affected(_document, payload) { return Object.keys(payload.candidate.components ?? {}) },
  describe(payload) { return `从${payload.sourceFormat === 'design-tree-gen' ? '生成树' : '设计树'}创建 ${Object.keys(payload.candidate.components ?? {}).length} 个部件` },
}
