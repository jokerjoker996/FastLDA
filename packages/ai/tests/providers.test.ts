/**
 * 服务配置（04 §4.2）与能力降级（04 §3.2 / §4.3）
 */

import { describe, expect, it } from 'vitest'
import {
  AiError,
  PROVIDER_PRESETS,
  canonicalizeBaseUrl,
  capabilitiesFromToggles,
  createMemoryConfigFile,
  createProviderProfile,
  createProviderStore,
  decideGenerationMode,
  degradeFromError,
  describeGenerationMode,
  isSecretRef,
  secretRefFor,
  toProviderDto,
  updateProviderProfile,
  validateProviderProfile,
} from '../src/index'
import type { ProviderCapabilities } from '../src/index'
import { createFakeClock, createFakeIds, makeProfile, silentLogger } from './helpers'

describe('baseUrl 规范化', () => {
  it('接受带/不带 /v1，并补齐 scheme 与尾斜杠', () => {
    expect(canonicalizeBaseUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434/v1')
    expect(canonicalizeBaseUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434/v1')
    expect(canonicalizeBaseUrl('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434/v1')
    expect(canonicalizeBaseUrl('127.0.0.1:11434')).toBe('http://127.0.0.1:11434/v1')
    expect(canonicalizeBaseUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1')
    expect(canonicalizeBaseUrl(' https://gw.example.com/openai ')).toBe('https://gw.example.com/openai/v1')
  })

  it('拒绝空、带空白、带 query、非 http(s)', () => {
    expect(() => canonicalizeBaseUrl('')).toThrow(AiError)
    expect(() => canonicalizeBaseUrl('http://a b/v1')).toThrow(AiError)
    expect(() => canonicalizeBaseUrl('http://x/v1?token=1')).toThrow(AiError)
    expect(() => canonicalizeBaseUrl('ftp://x/v1')).toThrow(AiError)
  })
})

describe('ProviderProfile', () => {
  it('预设覆盖三种本地后端与一种在线服务', () => {
    const keys = PROVIDER_PRESETS.map((preset) => preset.key)
    expect(keys).toContain('ollama')
    expect(keys).toContain('lmstudio')
    expect(keys).toContain('vllm')
    // Ollama 明确不支持 tool_choice（04 §2.2a）→ 预设里必须体现
    const ollama = PROVIDER_PRESETS.find((preset) => preset.key === 'ollama')
    expect(ollama?.capabilities.toolChoice).toBe('none')
  })

  it('合法配置通过校验；密钥模式的 secretRef 必填', () => {
    expect(validateProviderProfile(makeProfile()).ok).toBe(true)

    const invalid = makeProfile({ auth: { mode: 'bearer', secretRef: null } })
    const result = validateProviderProfile(invalid)
    expect(result.ok).toBe(false)
    expect(result.issues.map((issue) => issue.path)).toContain('auth.secretRef')
  })

  it('配置里出现密钥字段即校验失败（只允许 secretRef）', () => {
    const withSecret = { ...makeProfile(), apiKey: 'sk-test-LEAKCANARY' }
    const result = validateProviderProfile(withSecret)
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result.issues)).toContain('密钥字段')
  })

  it('默认值符合 04 §4.2：图像关闭、并行工具调用关闭、超时 60s、重试 1 次', () => {
    const clock = createFakeClock()
    const profile = createProviderProfile(
      { name: '本地 Ollama', baseUrl: '127.0.0.1:11434', model: 'qwen3:8b' },
      { ids: createFakeIds(), clock },
    )
    expect(profile.schema).toBe('fastlda.ai.provider/v1')
    expect(profile.baseUrl).toBe('http://127.0.0.1:11434/v1')
    expect(profile.ui.imageSendingAllowed).toBe(false)
    expect(profile.params.parallelToolCalls).toBe(false)
    expect(profile.params.timeoutMs).toBe(60_000)
    expect(profile.params.maxRetries).toBe(1)
    expect(profile.createdAtMs).toBe(clock.now())
    expect(profile.auth.secretRef).toBeNull()
  })

  it('bearer 模式自动生成 secretRef，且引用不含密钥本体', () => {
    const clock = createFakeClock()
    const profile = createProviderProfile(
      { name: 'vLLM', baseUrl: 'http://10.0.0.12:8000', model: 'Qwen2.5-14B-Instruct', authMode: 'bearer' },
      { ids: createFakeIds(), clock },
    )
    expect(profile.auth.mode).toBe('bearer')
    expect(profile.auth.secretRef).toBe(secretRefFor(profile.id))
    expect(isSecretRef(profile.auth.secretRef)).toBe(true)
    expect(JSON.stringify(profile)).not.toContain('sk-')
  })

  it('更新不改 id / createdAtMs，且刷新 updatedAtMs', () => {
    const clock = createFakeClock()
    const profile = makeProfile()
    clock.advance(1000)
    const updated = updateProviderProfile(profile, { model: 'other-model' }, { clock })
    expect(updated.id).toBe(profile.id)
    expect(updated.createdAtMs).toBe(profile.createdAtMs)
    expect(updated.updatedAtMs).toBeGreaterThan(profile.updatedAtMs)
    expect(updated.model).toBe('other-model')
  })

  it('渲染进程 DTO 携带 hasSecret 布尔值，绝不携带密钥', () => {
    const profile = makeProfile({ auth: { mode: 'bearer', secretRef: 'secret://prov_test0001/apiKey' } })
    const dto = toProviderDto(profile, true)
    expect(dto.hasSecret).toBe(true)
    expect(dto.profile.auth.secretRef).toBe('secret://prov_test0001/apiKey')
    expect(JSON.stringify(dto)).not.toContain('sk-')
  })
})

describe('Step 5 推理档位与旧配置兼容', () => {
  it('接受 low/medium/high/xhigh/max 五档，并保留旧服务 none', () => {
    for (const reasoningEffort of ['low', 'medium', 'high', 'xhigh', 'max', 'none'] as const) {
      const profile = makeProfile({ params: { ...makeProfile().params, reasoningEffort } })
      expect(validateProviderProfile(profile)).toEqual({ ok: true, issues: [] })
    }

    const invalid = makeProfile({
      params: { ...makeProfile().params, reasoningEffort: 'extreme' as 'high' },
    })
    const result = validateProviderProfile(invalid)
    expect(result.ok).toBe(false)
    expect(result.issues.map(issue => issue.path)).toContain('params.reasoningEffort')
  })

  it('读取没有 reasoningEffort 字段的旧配置，不要求重写原文件', async () => {
    const legacy = makeProfile()
    const legacyParams: Record<string, unknown> = { ...legacy.params }
    delete legacyParams.reasoningEffort
    const content = JSON.stringify({
      schema: 'fastlda.ai.providers/v1',
      defaultProviderId: legacy.id,
      providers: [{ ...legacy, params: legacyParams }],
    })
    const file = createMemoryConfigFile(content)
    const store = createProviderStore({ file, clock: createFakeClock(), ids: createFakeIds(), logger: silentLogger })

    const profiles = await store.list()
    expect(profiles).toHaveLength(1)
    expect(profiles[0]?.params.reasoningEffort).toBeUndefined()
    expect(store.isCorrupt()).toBe(false)
    expect(file.snapshot()).toBe(content)
  })
})

describe('ProviderStore', () => {
  it('增删改查 + 默认项 + 落盘内容不含密钥', async () => {
    const file = createMemoryConfigFile()
    const clock = createFakeClock()
    const store = createProviderStore({ file, clock, ids: createFakeIds(), logger: silentLogger })

    const created = await store.add({ name: '本地 Ollama', baseUrl: '127.0.0.1:11434', model: 'qwen3:8b' })
    expect(await store.getDefaultId()).toBe(created.id)
    expect((await store.list()).length).toBe(1)

    const content = file.snapshot() ?? ''
    expect(content).toContain('fastlda.ai.providers/v1')
    expect(content).not.toContain('apiKey"')
    expect(content).not.toContain('sk-')

    const updated = await store.update(created.id, { model: 'qwen3:14b' })
    expect(updated.model).toBe('qwen3:14b')

    expect(await store.remove(created.id)).toBe(true)
    expect(await store.list()).toEqual([])
    expect(await store.getDefaultId()).toBeNull()
  })

  it('配置文件损坏时降级为空列表且不覆盖用户文件', async () => {
    const file = createMemoryConfigFile('{ this is not json')
    const store = createProviderStore({ file, clock: createFakeClock(), ids: createFakeIds(), logger: silentLogger })
    expect(await store.list()).toEqual([])
    expect(store.isCorrupt()).toBe(true)
    // 不写回：用户原文件保持不变，便于人工修复
    expect(file.snapshot()).toBe('{ this is not json')
  })
})

describe('能力矩阵与降级', () => {
  const base: ProviderCapabilities = {
    tools: 'unverified',
    toolChoice: 'none',
    jsonSchema: 'unverified',
    vision: 'unverified',
    streaming: 'unverified',
  }

  it('三通道判定：工具调用 → JSON 计划 → 只读建议', () => {
    expect(decideGenerationMode({ ...base, tools: 'verified', toolChoice: 'auto' })).toBe('tool_calls')
    expect(decideGenerationMode(base)).toBe('json_plan')
    expect(decideGenerationMode({ ...base, jsonSchema: 'unsupported' })).toBe('text_only')
    expect(decideGenerationMode({ ...base, jsonSchema: 'unsupported', tools: 'verified' })).toBe('tool_calls')
    expect(describeGenerationMode('json_plan')).toContain('JSON')
  })

  it('失败学习：tool_choice 被拒 → 降级并切到 JSON 计划', () => {
    const error = new AiError('AI_E_CAPABILITY_MISSING', '该服务不支持强制工具选择（tool_choice）', {
      hintKey: 'help.ai.capability.toolChoice',
    })
    const result = degradeFromError({ ...base, tools: 'verified', toolChoice: 'auto' }, error)
    expect(result.capabilities.toolChoice).toBe('none')
    expect(result.changed).toEqual(['toolChoice'])
    expect(result.message).toContain('JSON')
  })

  it('非能力类错误不改变能力矩阵', () => {
    const result = degradeFromError(base, new AiError('AI_E_AUTH', '密钥无效'))
    expect(result.changed).toEqual([])
    expect(result.capabilities).toEqual(base)
  })

  it('复选框只把能力提升到 verified，不擅自标 unsupported', () => {
    // 未声明 tool_choice 支持情况（unverified）→ 勾选"支持工具调用"后允许发送 tool_choice: auto
    const caps = capabilitiesFromToggles(
      { ...base, toolChoice: 'unverified' },
      { tools: true, jsonSchema: true, vision: false },
    )
    expect(caps.tools).toBe('verified')
    expect(caps.toolChoice).toBe('auto')
    expect(caps.jsonSchema).toBe('verified')
    expect(caps.vision).toBe('unverified')

    // 04 §2.2a：`toolChoice: 'none'` 表示该服务**明确不支持** tool_choice（如 Ollama 预设）。
    // 勾选"支持工具调用"不得把它翻回 auto，否则必然收到 400。
    const ollamaLike = capabilitiesFromToggles(base, { tools: true, jsonSchema: false, vision: false })
    expect(ollamaLike.tools).toBe('verified')
    expect(ollamaLike.toolChoice).toBe('none')
  })
})
