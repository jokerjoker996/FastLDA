import { describe, expect, it } from 'vitest'
import { estimateModelCost } from '../src/index'

describe('模型公开按量估算 · AAA', () => {
  it('AAA: step-5 按缓存未命中、命中和输出分别计费', () => {
    // Arrange / Act
    const result = estimateModelCost({ requestedModel: 'step-5', actualModel: 'step-5', usage: { promptTokens: 1_000_000, completionTokens: 100_000, cachedTokens: 250_000 } })
    // Assert
    expect(result.status).toBe('estimated')
    expect(result.uncachedInputCny).toBe(5.25)
    expect(result.cachedInputCny).toBe(0.175)
    expect(result.outputCny).toBe(2)
    expect(result.totalCny).toBe(7.425)
    expect(result.currency).toBe('CNY')
    expect(result.modelBasis).toBe('actual')
  })

  it('AAA: 缺少缓存字段或全部用量时不能伪造完整总价', () => {
    // Arrange / Act
    const partial = estimateModelCost({ requestedModel: 'step-5', actualModel: null, usage: { promptTokens: 1000, completionTokens: 100, cachedTokens: null } })
    const missing = estimateModelCost({ requestedModel: 'step-5', actualModel: null, usage: null })
    // Assert
    expect(partial.status).toBe('partial')
    expect(partial.totalCny).toBeNull()
    expect(partial.outputCny).toBe(0.002)
    expect(partial.modelBasis).toBe('requested')
    expect(missing.status).toBe('unavailable')
    expect(missing.totalCny).toBeNull()
  })

  it('AAA: 实际模型价格未知时不套用请求模型价格', () => {
    // Arrange / Act
    const result = estimateModelCost({ requestedModel: 'step-5', actualModel: 'vendor-routed-unknown', usage: { promptTokens: 1000, completionTokens: 100, cachedTokens: 0 } })
    // Assert
    expect(result.status).toBe('unavailable')
    expect(result.totalCny).toBeNull()
    expect(result.reason).toContain('没有公开价格规则')
  })

  it('AAA: 缓存大于输入或负用量被视为无效计量', () => {
    // Arrange / Act
    const overflow = estimateModelCost({ requestedModel: 'step-5', actualModel: 'step-5', usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 11 } })
    const negative = estimateModelCost({ requestedModel: 'step-5', actualModel: 'step-5', usage: { promptTokens: -1, completionTokens: 5, cachedTokens: 0 } })
    // Assert
    expect(overflow.status).toBe('unavailable')
    expect(overflow.totalCny).toBeNull()
    expect(negative.status).toBe('unavailable')
    expect(negative.totalCny).toBeNull()
  })
})
