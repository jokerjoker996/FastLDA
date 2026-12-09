/**
 * 模型客户端（04 §3.1 方案 A / §8 A6–A9）
 *
 * 用脚本化 fetch 覆盖：成功解析、四类错误分类、能力缺失学习、超时、重试、密钥不泄漏。
 */

import { describe, expect, it } from 'vitest'
import { AiError, createModelClient, parseCompletion } from '../src/index'
import {
  createFakeClock,
  createScriptedFetch,
  createSelectiveTimers,
  immediateTimers as alwaysFiringTimers,
  makeProfile,
  silentLogger,
} from './helpers'

/**
 * 默认替身：退避（250 ms）立即触发、请求超时（60 s）永不触发 ——
 * 这样 fetch 的真实结果（成功/各类错误）不会被超时计时器抢走。
 */
function client(fetchImpl: ReturnType<typeof createScriptedFetch>) {
  return createModelClient({
    fetch: fetchImpl,
    clock: createFakeClock(),
    timers: createSelectiveTimers(),
    logger: silentLogger,
  })
}

const okBody = {
  choices: [
    {
      message: { role: 'assistant', content: '{"ok":true}' },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 22 },
}

describe('成功路径', () => {
  it('解析正文与 tool_calls，并记录请求形态', async () => {
    const fetchImpl = createScriptedFetch([
      {
        body: {
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'call_1', type: 'function', function: { name: 'design.get_state', arguments: '{}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 6 },
        },
      },
    ])

    const result = await client(fetchImpl).chat({
      profile: makeProfile(),
      apiKey: null,
      messages: [{ role: 'user', content: '你好' }],
    })

    expect(result.toolCalls[0]?.function.name).toBe('design.get_state')
    expect(result.usage.promptTokens).toBe(5)
    expect(result.requestShape.sentTools).toBe(false)

    const request = fetchImpl.requests[0]
    expect(request?.url).toBe('http://127.0.0.1:11434/v1/chat/completions')
    expect(request?.body.model).toBe('test-model')
    expect(request?.body.stream).toBe(false)
    expect(request?.body.temperature).toBe(0.2)
    // 无密钥模式不得带 authorization
    expect(request?.headers.authorization).toBeUndefined()
  })

  it('DeepSeek high 思考强度进入实际请求并显式开启思考', async () => {
    const fetchImpl = createScriptedFetch([{ body: okBody }])
    const profile = makeProfile({
      model: 'deepseek-flash',
      params: { ...makeProfile().params, reasoningEffort: 'high' },
    })
    await client(fetchImpl).chat({ profile, apiKey: null, messages: [{ role: 'user', content: 'x' }] })
    expect(fetchImpl.requests[0]?.body.model).toBe('deepseek-flash')
    expect(fetchImpl.requests[0]?.body.reasoning_effort).toBe('high')
    expect(fetchImpl.requests[0]?.body.thinking).toEqual({ type: 'enabled' })
  })

  it('JSON Schema 缺省保持 strict=false，显式 true 才请求严格模式', async () => {
    const fetchImpl = createScriptedFetch([{ body: okBody }, { body: okBody }])
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: false }
    const modelClient = client(fetchImpl)

    await modelClient.chat({
      profile: makeProfile(), messages: [{ role: 'user', content: 'default' }],
      responseFormat: { name: 'default_schema', schema },
    })
    await modelClient.chat({
      profile: makeProfile(), messages: [{ role: 'user', content: 'strict' }],
      responseFormat: { name: 'strict_schema', schema, strict: true },
    })

    expect(fetchImpl.requests[0]?.body.response_format).toMatchObject({ json_schema: { strict: false } })
    expect(fetchImpl.requests[1]?.body.response_format).toMatchObject({ json_schema: { strict: true } })
  })

  it('json_object 使用独立线格式，结构化请求 400 映射为可回退能力缺失', async () => {
    const fetchImpl = createScriptedFetch([{ body: okBody }, { status: 400, body: { error: { message: 'invalid_request_error' } } }])
    const modelClient = client(fetchImpl)
    const result = await modelClient.chat({
      profile: makeProfile(), messages: [{ role: 'user', content: 'json mode' }],
      responseFormat: { name: 'json_mode', schema: {}, type: 'json_object' },
    })
    expect(fetchImpl.requests[0]?.body.response_format).toEqual({ type: 'json_object' })
    expect(result.requestShape.sentJsonSchema).toBe(false)
    await expect(modelClient.chat({
      profile: makeProfile(), messages: [{ role: 'user', content: 'schema mode' }],
      responseFormat: { name: 'schema_mode', schema: {}, strict: true },
    })).rejects.toMatchObject({ code: 'AI_E_CAPABILITY_MISSING', detail: { hintKey: 'help.ai.capability.jsonSchema' } })
  })

  it('透传 prompt_tokens_details.cached_tokens，旧响应缺字段时为 null', async () => {
    const cachedFetch = createScriptedFetch([{
      body: {
        ...okBody,
        usage: { prompt_tokens: 20, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 12 } },
      },
    }])
    const cached = await client(cachedFetch).chat({ profile: makeProfile(), messages: [{ role: 'user', content: 'x' }] })
    expect(cached.usage).toEqual({ promptTokens: 20, completionTokens: 8, cachedTokens: 12 })

    const legacy = await client(createScriptedFetch([{ body: okBody }])).chat({
      profile: makeProfile(), messages: [{ role: 'user', content: 'x' }],
    })
    expect(legacy.usage.cachedTokens).toBeNull()
  })

  it('只有声明支持 tool_choice 时才发送该字段（Ollama 会被拒）', async () => {
    const fetchImpl = createScriptedFetch([{ body: okBody }])
    const profile = makeProfile({
      capabilities: { tools: 'verified', toolChoice: 'none', jsonSchema: 'unverified', vision: 'unverified', streaming: 'unverified' },
    })
    await client(fetchImpl).chat({
      profile,
      apiKey: null,
      messages: [{ role: 'user', content: 'x' }],
      tools: [{ type: 'function', function: { name: 'design.get_state', description: 'x', parameters: {} } }],
      toolChoice: 'auto',
    })
    expect(fetchImpl.requests[0]?.body.tools).toBeDefined()
    expect(fetchImpl.requests[0]?.body.tool_choice).toBeUndefined()
  })

  it('bearer 密钥只出现在请求头里，不进错误消息与日志', async () => {
    const fetchImpl = createScriptedFetch([{ body: okBody }])
    const profile = makeProfile({ auth: { mode: 'bearer', secretRef: 'secret://prov_test0001/apiKey' } })
    await client(fetchImpl).chat({ profile, apiKey: 'sk-test-LEAKCANARY-0001', messages: [{ role: 'user', content: 'x' }] })
    expect(fetchImpl.requests[0]?.headers.authorization).toBe('Bearer sk-test-LEAKCANARY-0001')

    const failing = createScriptedFetch([{ status: 401, body: { error: { message: 'bad key sk-test-LEAKCANARY-0001' } } }])
    const error = await client(failing)
      .chat({ profile, apiKey: 'sk-test-LEAKCANARY-0001', messages: [{ role: 'user', content: 'x' }] })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AiError)
    expect((error as AiError).code).toBe('AI_E_AUTH')
    // 错误消息与详情里都不得出现密钥片段（04 §8 A7：不出现响应原文）
    const serialized = JSON.stringify({ message: (error as AiError).message, detail: (error as AiError).detail })
    expect(serialized).not.toContain('LEAKCANARY')
    expect(serialized).not.toContain('Bearer')
  })
})

describe('错误分类', () => {
  async function expectCode(status: number, body: unknown, expected: string): Promise<void> {
    const fetchImpl = createScriptedFetch([{ status, body }])
    const profile = makeProfile({ params: { ...makeProfile().params, maxRetries: 0 } })
    const error = await client(fetchImpl)
      .chat({ profile, apiKey: null, messages: [{ role: 'user', content: 'x' }] })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AiError)
    expect((error as AiError).code).toBe(expected)
  }

  it('401 → AI_E_AUTH', async () => {
    await expectCode(401, { error: { message: 'invalid api key' } }, 'AI_E_AUTH')
  })

  it('404 且提到 model → AI_E_MODEL_NOT_FOUND', async () => {
    await expectCode(404, { error: { message: 'model test-model not found' } }, 'AI_E_MODEL_NOT_FOUND')
  })

  it('400 且提到 tool_choice → AI_E_CAPABILITY_MISSING（并带能力提示）', async () => {
    const fetchImpl = createScriptedFetch([{ status: 400, body: { error: { message: 'unsupported field tool_choice' } } }])
    const profile = makeProfile({ params: { ...makeProfile().params, maxRetries: 0 } })
    const error = (await client(fetchImpl)
      .chat({ profile, apiKey: null, messages: [{ role: 'user', content: 'x' }] })
      .catch((caught: unknown) => caught)) as AiError
    expect(error.code).toBe('AI_E_CAPABILITY_MISSING')
    expect(error.detail.hintKey).toBe('help.ai.capability.toolChoice')
  })

  it('429 → AI_E_RATE_LIMIT；503 → AI_E_SERVER', async () => {
    await expectCode(429, { error: { message: 'rate limited' } }, 'AI_E_RATE_LIMIT')
    await expectCode(503, { error: { message: 'boom' } }, 'AI_E_SERVER')
  })

  it('非 JSON 响应 → AI_E_BAD_RESPONSE', async () => {
    const fetchImpl = createScriptedFetch([{ status: 200, body: {}, rawText: '<html>proxy error</html>' }])
    const profile = makeProfile({ params: { ...makeProfile().params, maxRetries: 0 } })
    const error = await client(fetchImpl)
      .chat({ profile, apiKey: null, messages: [{ role: 'user', content: 'x' }] })
      .catch((caught: unknown) => caught)
    expect((error as AiError).code).toBe('AI_E_BAD_RESPONSE')
  })

  it('网络异常 → AI_E_NETWORK；超时 → AI_E_TIMEOUT', async () => {
    // 网络异常：超时计时器必须**不**抢答（真实定时器 60 s 内不会触发）
    const networkClient = createModelClient({
      fetch: async () => {
        const error = new Error('fetch failed')
        ;(error as { code?: string }).code = 'ECONNREFUSED'
        throw error
      },
      clock: createFakeClock(),
      timers: createSelectiveTimers(),
      logger: silentLogger,
    })
    const profile = makeProfile({ params: { ...makeProfile().params, maxRetries: 0 } })
    const networkError = await networkClient
      .chat({ profile, apiKey: null, messages: [{ role: 'user', content: 'x' }] })
      .catch((caught: unknown) => caught)
    expect((networkError as AiError).code).toBe('AI_E_NETWORK')

    // 永不返回的 fetch + 到点即触发的计时器 → 判定超时（A9）
    const hangingClient = createModelClient({
      fetch: () => new Promise<never>(() => undefined),
      clock: createFakeClock(),
      timers: alwaysFiringTimers,
      logger: silentLogger,
    })
    const timeoutError = await hangingClient
      .chat({ profile, apiKey: null, messages: [{ role: 'user', content: 'x' }] })
      .catch((caught: unknown) => caught)
    expect((timeoutError as AiError).code).toBe('AI_E_TIMEOUT')
  })
})

describe('重试与探测', () => {
  it('可重试错误按 maxRetries 重试一次后成功', async () => {
    const fetchImpl = createScriptedFetch([{ status: 503, body: { error: { message: 'x' } } }, { body: okBody }])
    const result = await client(fetchImpl).chat({
      profile: makeProfile(),
      apiKey: null,
      messages: [{ role: 'user', content: 'x' }],
    })
    expect(result.content).toBe('{"ok":true}')
    expect(fetchImpl.requests).toHaveLength(2)
  })

  it('探测成功/失败都给可读分类（A6–A8）', async () => {
    const success = await client(createScriptedFetch([{ body: okBody }])).probe(makeProfile(), null)
    expect(success.ok).toBe(true)
    expect(success.message).toContain('连接正常')

    const failure = await client(createScriptedFetch([{ status: 401, body: {} }])).probe(
      makeProfile({ params: { ...makeProfile().params, maxRetries: 0 } }),
      'sk-test',
    )
    expect(failure.ok).toBe(false)
    expect(failure.errorCode).toBe('AI_E_AUTH')
  })

  it('parseCompletion 容忍数组 content，并区分实际响应模型与请求模型', () => {
    const parsed = parseCompletion(
      JSON.stringify({ model: 'step-5-response', choices: [{ message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }, finish_reason: 'stop' }] }),
      'requested-model',
    )
    expect(parsed.content).toBe('ab')
    expect(parsed.responseModel).toBe('step-5-response')
    expect(parseCompletion(JSON.stringify(okBody), 'requested-model').responseModel).toBeNull()
  })
})
