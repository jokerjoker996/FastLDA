import type { ModelCostEstimate, TokenUsage } from '../types'

interface PriceRule {
  uncachedInput: number
  cachedInput: number
  output: number
}

/** 公开按量参考价，元／百万 tokens；不是科研专属账户的实际账单。 */
export const MODEL_PRICE_TABLE: Readonly<Record<string, PriceRule>> = {
  'step-5': { uncachedInput: 7, cachedInput: 0.70, output: 20 },
  'step-5-preview': { uncachedInput: 7, cachedInput: 0.70, output: 20 },
  'step-3.7-flash': { uncachedInput: 1.35, cachedInput: 0.27, output: 8.1 },
  'step-3.5-flash': { uncachedInput: 0.70, cachedInput: 0.14, output: 2.1 },
  'step-3.5-flash-2603': { uncachedInput: 0.70, cachedInput: 0.14, output: 2.1 },
  'step-1o-turbo-vision': { uncachedInput: 2.5, cachedInput: 0.5, output: 8 },
}

const SOURCE = 'stepfun-public-payg-2026-12-07'
const URL = 'https://platform.stepfun.com/docs/zh/guides/pricing/details.md'
const round = (value: number): number => Math.round(value * 100_000_000) / 100_000_000
const valid = (value: number | null): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

export function estimateModelCost(input: { requestedModel: string | null; actualModel: string | null; usage: TokenUsage | null }): ModelCostEstimate {
  const actual = input.actualModel?.trim() || null
  const requested = input.requestedModel?.trim() || null
  const model = actual ?? requested
  const base = {
    currency: 'CNY' as const,
    model,
    modelBasis: actual ? 'actual' as const : 'requested' as const,
    pricingSource: SOURCE,
    pricingUrl: URL,
  }
  if (!model || !MODEL_PRICE_TABLE[model]) return { ...base, status: 'unavailable', totalCny: null, uncachedInputCny: null, cachedInputCny: null, outputCny: null, reason: '实际模型未报告或没有公开价格规则' }
  if (!input.usage) return { ...base, status: 'unavailable', totalCny: null, uncachedInputCny: null, cachedInputCny: null, outputCny: null, reason: '服务未返回 token 用量' }
  const { promptTokens, completionTokens, cachedTokens } = input.usage
  if ((promptTokens !== null && !valid(promptTokens)) || (completionTokens !== null && !valid(completionTokens)) || (cachedTokens !== null && !valid(cachedTokens))) {
    return { ...base, status: 'unavailable', totalCny: null, uncachedInputCny: null, cachedInputCny: null, outputCny: null, reason: 'token 用量包含负数或非法数值' }
  }
  if (promptTokens !== null && cachedTokens !== null && cachedTokens > promptTokens) {
    return { ...base, status: 'unavailable', totalCny: null, uncachedInputCny: null, cachedInputCny: null, outputCny: null, reason: '缓存 token 大于输入 token，无法估算' }
  }
  const rule = MODEL_PRICE_TABLE[model]
  const uncachedInputCny = promptTokens !== null && cachedTokens !== null ? round((promptTokens - cachedTokens) / 1_000_000 * rule.uncachedInput) : null
  const cachedInputCny = cachedTokens !== null ? round(cachedTokens / 1_000_000 * rule.cachedInput) : null
  const outputCny = completionTokens !== null ? round(completionTokens / 1_000_000 * rule.output) : null
  const complete = uncachedInputCny !== null && cachedInputCny !== null && outputCny !== null
  return {
    ...base,
    status: complete ? 'estimated' : 'partial',
    totalCny: complete ? round(uncachedInputCny + cachedInputCny + outputCny) : null,
    uncachedInputCny,
    cachedInputCny,
    outputCny,
    reason: complete ? null : '部分 token 字段缺失，不能给出完整费用',
  }
}
