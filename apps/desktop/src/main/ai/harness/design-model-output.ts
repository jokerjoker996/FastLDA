/** 从真实模型输出恢复结构化候选；只识别，不生成、修补或放宽任何设计约束。 */
import type { AiTurnResult } from '@fastlda/ai'

function firstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (escaped) { escaped = false; continue }
    if (char === '\\' && quoted) { escaped = true; continue }
    if (char === '"') { quoted = !quoted; continue }
    if (quoted) continue
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          const value = JSON.parse(text.slice(start, index + 1)) as unknown
          return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
        } catch { return null }
      }
      if (depth < 0) return null
    }
  }
  return null
}

/** 接受直接生成树，或单个 doc.import_candidate 中明确包裹的生成树；其余文本一律不是候选。 */
export function structuredCandidateText(assistantText: string | undefined): string | null {
  if (!assistantText) return null
  const fromEnvelope = (parsed: Record<string, unknown> | null): string | null => {
    if (!parsed) return null
    if (parsed.schema === 'fastlda.design-tree-gen/v1') return JSON.stringify(parsed)
    if (parsed.schema !== 'fastlda.ai-plan/v1' || !Array.isArray(parsed.commands) || parsed.commands.length !== 1) return null
    const command = parsed.commands[0] as unknown
    if (typeof command !== 'object' || command === null) return null
    const { type, payload } = command as { type?: unknown; payload?: unknown }
    if (type !== 'doc.import_candidate' || typeof payload !== 'object' || payload === null) return null
    if ((payload as Record<string, unknown>).schema !== 'fastlda.design-tree-gen/v1') return null
    return JSON.stringify(payload)
  }
  const direct = fromEnvelope(firstJsonObject(assistantText))
  if (direct) return direct
  // 外层计划可能存在多余括号；只提取内部已经完整且类型正确的生成树，不修补任何字段。
  const marker = /"payload"\s*:\s*/.exec(assistantText)
  if (!marker || [...assistantText.matchAll(/"type"\s*:\s*"doc\.import_candidate"/g)].length !== 1) return null
  const nested = firstJsonObject(assistantText.slice(marker.index + marker[0].length))
  return nested?.schema === 'fastlda.design-tree-gen/v1' ? JSON.stringify(nested) : null
}

export function modelFailureDiagnostic(result: AiTurnResult): string {
  const issues = (result.issues ?? []).slice(0, 16).map(issue => ({
    code: issue.code, message: issue.message, ...(issue.refs ? { refs: issue.refs } : {}),
  }))
  return JSON.stringify({
    status: result.status,
    message: result.degraded?.message ?? '模型没有产生可提交的结构化产物',
    issues,
    output: {
      preview: Boolean(result.previewId), commandCount: result.commands?.length ?? 0,
      candidateCharacters: result.candidateText?.length ?? 0,
      requiresStructuredModelArtifact: true,
    },
  }).slice(0, 1800)
}
