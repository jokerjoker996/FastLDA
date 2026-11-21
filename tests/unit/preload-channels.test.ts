/**
 * 通道 ↔ preload 暴露面的一致性用例（06 §5.1 / §5.4）。
 *
 * 这条用例防的是一类**极难发现**的漏洞：某个领域在 `channels.ts` 里申请了新通道、
 * 主进程也注册了处理器，但 preload 忘了加对应方法——结果是"主进程能力存在，界面永远用不上"。
 * 因为没有报错，通常会以"这个按钮没反应"的形式漂到用户手里。
 *
 * 断言方式刻意用"源码里必须出现该常量名"：preload 是 sandbox 下的 CJS bundle，
 * 在纯 node 测试里无法真正 import（会拉进 electron），所以只能做静态一致性检查。
 * 运行时的行为由 tests/e2e 的 A16 用例负责（见 tests/e2e/README.md）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CHANNEL_OWNERS, IPC_CHANNELS, IPC_CHANNEL_LIST } from '../../apps/desktop/src/main/public/channels'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const preloadSource = readFileSync(
  join(repoRoot, 'apps', 'desktop', 'src', 'preload', 'index.ts'),
  'utf8'
)
const apiSource = readFileSync(
  join(repoRoot, 'apps', 'desktop', 'src', 'preload', 'api.ts'),
  'utf8'
)

/** 七个领域名（归属字段只允许取这些值，拼错会让"缺模块提示"指向不存在的领域） */
const KNOWN_DOMAINS = new Set([
  '工程交付',
  '核心契约',
  '部件几何',
  '固定翼布局',
  '界面交互',
  'AI接入',
  '交换校验'
])

describe('通道 → preload 覆盖', () => {
  it.each(Object.keys(IPC_CHANNELS))('preload 暴露了 %s', (key) => {
    expect(preloadSource).toContain(key)
  })

  it('通道总数与 preload 引用数一致（防止"声明了却没暴露"）', () => {
    const declared = Object.keys(IPC_CHANNELS)
    const exposed = declared.filter((key) => preloadSource.includes(key))
    expect(exposed).toHaveLength(IPC_CHANNEL_LIST.length)
    expect(declared).toHaveLength(IPC_CHANNEL_LIST.length)
  })
})

describe('通道归属', () => {
  it('每个通道的归属都是七个领域之一', () => {
    for (const channel of IPC_CHANNEL_LIST) {
      const owner = CHANNEL_OWNERS[channel]
      expect(KNOWN_DOMAINS.has(owner), `通道 ${channel} 的归属 "${owner}" 不是已知领域`).toBe(true)
    }
  })

  it('工程交付只认领 app/help 两个通道，不越界认领领域业务', () => {
    const mine = IPC_CHANNEL_LIST.filter((channel) => CHANNEL_OWNERS[channel] === '工程交付')
    expect(mine.sort()).toEqual(['fastlda:app.info', 'fastlda:help.open'])
  })
})

describe('preload API 形状', () => {
  it('四个领域分组都在 API 类型里声明（app / help / design / io / ai）', () => {
    for (const group of ['app:', 'help:', 'design:', 'io:', 'ai:']) {
      expect(apiSource).toContain(group)
    }
  })

  it('统一信封带稳定错误码字段（界面按码分支，不按文案分支）', () => {
    expect(apiSource).toContain('IpcEnvelope')
    expect(apiSource).toContain('code: string')
    expect(apiSource).toContain('message: string')
  })

  it('API 类型里不出现任何密钥字段（密钥只在主进程）', () => {
    // 允许出现 "setCredential" 这类动作名，但不允许出现承载明文密钥的字段声明
    expect(apiSource).not.toMatch(/apiKey\s*:/i)
    expect(apiSource).not.toMatch(/secret\s*:\s*string/i)
    expect(apiSource).not.toMatch(/password\s*:\s*string/i)
  })
})
