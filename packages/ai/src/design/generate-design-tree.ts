/** 空文档生成树通道：结构化输出 → 本地编译与干跑 → 至多一次完整修复。 */

import {
  compileDesignTreeGen,
  createDesignTreeGenSchema,
  parseLlmDesignText,
  validateDesignCandidate,
  type CandidateIssue,
} from '@fastlda/io'
import { asAiError } from '../errors'
import type { AiPlanIssue, ChatCompletionResult, ChatMessage, JsonSchemaResponseFormat } from '../types'

export interface DesignTreeChatRequest {
  messages: ChatMessage[]
  responseFormat?: JsonSchemaResponseFormat
}

export interface GenerateDesignTreeInput {
  chat(request: DesignTreeChatRequest): Promise<ChatCompletionResult>
  messages: ChatMessage[]
  sessionId: string
  appVersion: string
  baseRevision: number
  repairAttempts: number
}

export interface GeneratedDesignTreeTurn {
  candidateText: string
  ok: boolean
  repairAttemptsUsed: number
  issues: AiPlanIssue[]
}

function publicIssues(issues: readonly CandidateIssue[]): AiPlanIssue[] {
  return issues.filter(issue => issue.severity === 'error').slice(0, 24).map(issue => ({
    code: issue.code as AiPlanIssue['code'],
    severity: 'error',
    message: `${issue.path || '$'}: ${issue.message}${issue.repairHint ? `；${issue.repairHint}` : ''}`,
  }))
}

/**
 * 只返回文本候选，不接触命令网关。模型与修复循环均没有预览接受权限。
 * 修复请求只带原候选、必要错误和当前 schemaHash，不携带密钥或本地路径。
 */
export async function generateDesignTree(input: GenerateDesignTreeInput): Promise<GeneratedDesignTreeTurn> {
  const schemaInfo = createDesignTreeGenSchema()
  let jsonSchemaAvailable = true
  const request = async (messages: ChatMessage[]): Promise<ChatCompletionResult> => {
    if (jsonSchemaAvailable) {
      try {
        return await input.chat({
          messages,
          responseFormat: { name: 'fastlda_design_tree_gen', schema: schemaInfo.schema, strict: true },
        })
      } catch (error) {
        const aiError = asAiError(error, 'AI_E_SERVER')
        if (aiError.code !== 'AI_E_CAPABILITY_MISSING' || aiError.detail.hintKey !== 'help.ai.capability.jsonSchema') throw error
        jsonSchemaAvailable = false
      }
    }
    return input.chat({ messages })
  }
  const messages: ChatMessage[] = [
    ...input.messages,
    { role: 'system', content: [
      '当前是空文档。请只输出一个完整的 fastlda.design-tree-gen/v1 JSON 对象，不要输出命令计划。',
      '每个部件使用短 ref；不得提供正式 ID、documentId、revision、时间、哈希、事务或 mesh。参数、模板与枚举必须来自以下 schema。',
      '缺省参数可以省略，由宿主补齐。acceptance 使用部件 ref；不要声称自己已通过本地几何检查。',
      JSON.stringify(schemaInfo.schema),
    ].join('\n') },
  ]
  const repairLimit = Math.max(0, Math.min(1, Math.floor(input.repairAttempts)))
  let repairAttemptsUsed = 0
  let candidateText = ''

  while (true) {
    const completion = await request(messages)
    candidateText = completion.content
    let issues: AiPlanIssue[] = []
    try {
      const parsed = parseLlmDesignText(candidateText, { mode: 'design-tree-gen' })
      const compiled = compileDesignTreeGen(parsed.value, {
        seed: input.sessionId,
        appVersion: input.appVersion,
        createdAtMs: 0,
        baseRevision: input.baseRevision,
        sourceHash: parsed.sourceHash,
      })
      issues = publicIssues(compiled.issues)
      if (compiled.ok && compiled.document) {
        const validation = validateDesignCandidate(compiled.document, { acceptance: compiled.acceptance, idMap: compiled.idMap, validationMode: 'strict' })
        const failedChecks: CandidateIssue[] = validation.checks.filter(check => check.status === 'failed').map(check => ({
          code: 'E_REQUIREMENT_FAILED', severity: 'error', path: check.path, message: check.message,
          repairHint: '修正生成树中的对应部件或验收条件，并返回完整生成树。',
        }))
        issues = publicIssues([...validation.issues, ...failedChecks])
      }
    } catch (error) {
      const source = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
      const code = typeof source.code === 'string' ? source.code : 'AI_E_PLAN_INVALID'
      const path = typeof source.path === 'string' ? source.path : '$'
      const message = error instanceof Error ? error.message : String(error)
      issues = [{ code: code as AiPlanIssue['code'], severity: 'error', message: `${path}: ${message}` }]
    }
    if (issues.length === 0) return { candidateText, ok: true, repairAttemptsUsed, issues: [] }
    if (repairAttemptsUsed >= repairLimit) return { candidateText, ok: false, repairAttemptsUsed, issues }

    repairAttemptsUsed += 1
    messages.push(
      { role: 'assistant', content: candidateText.slice(0, 512_000) },
      { role: 'user', content: JSON.stringify({
        repairSchemaVersion: 1,
        instruction: '返回修正后的完整 fastlda.design-tree-gen/v1 对象；不要只给建议，不要省略未修改部件。',
        candidate: candidateText.slice(0, 512_000),
        errors: issues.slice(0, 16),
        schemaHash: schemaInfo.schemaHash,
        allowedChanges: ['name', 'roots', 'relations', 'links', 'globals', 'acceptance'],
      }) },
    )
  }
}
