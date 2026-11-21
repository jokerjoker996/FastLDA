/**
 * 安全基线源码断言（06 §5.4 / R11 / A16）。
 *
 * 为什么用"读源码断字符串"这种笨办法：安全默认值是**一旦被改就再也没人注意**的一类代码。
 * 单纯靠人工评审，某次"先关掉 sandbox 调试一下"很容易被顺手提交；而真正跑 Playwright 去断言
 * `window.require === undefined` 需要完整打包产物（本机目前做不到）。
 * 所以这里用最低成本的方式把它钉住：**窗口选项里必须有这三个值**。
 *
 * 这不是替代 A16，而是它的第一道闸：源码里都没有的值，运行时一定不会有。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const srcRoot = join(repoRoot, 'apps', 'desktop', 'src')

function read(relativePath: string): string {
  return readFileSync(join(srcRoot, relativePath), 'utf8')
}

describe('主窗口安全基线', () => {
  const windowSource = read('main/window.ts')

  it('contextIsolation 必须为 true（渲染进程与 preload 隔离）', () => {
    expect(windowSource).toMatch(/contextIsolation:\s*true/)
    expect(windowSource).not.toMatch(/contextIsolation:\s*false/)
  })

  it('nodeIntegration 必须为 false（渲染进程拿不到 require/process）', () => {
    expect(windowSource).toMatch(/nodeIntegration:\s*false/)
    expect(windowSource).not.toMatch(/nodeIntegration:\s*true/)
  })

  it('sandbox 必须为 true，且 preload 指向 CJS 产物', () => {
    expect(windowSource).toMatch(/sandbox:\s*true/)
    expect(windowSource).toMatch(/index\.cjs/)
  })

  it('webview 与外部导航都必须被拒绝', () => {
    expect(windowSource).toContain('setWindowOpenHandler')
    expect(windowSource).toMatch(/action:\s*'deny'/)
    expect(windowSource).toContain('will-navigate')
    expect(windowSource).toContain('will-attach-webview')
  })
})

describe('preload 暴露面', () => {
  const preloadSource = read('preload/index.ts')

  it('只通过 contextBridge 暴露，且不直通 ipcRenderer', () => {
    expect(preloadSource).toContain('contextBridge.exposeInMainWorld')
    // 不允许把 ipcRenderer 本身或裸 send 暴露给渲染进程
    expect(preloadSource).not.toMatch(/exposeInMainWorld\(\s*['"]ipcRenderer/)
    expect(preloadSource).not.toMatch(/ipcRenderer\.on\(/)
  })

  it('通道白名单在 preload 内被强制（不是只依赖主进程校验）', () => {
    expect(preloadSource).toContain('IPC_CHANNEL_LIST')
    expect(preloadSource).toContain('ALLOWED')
  })

  it('preload 不引入任何 Node 内置模块（sandbox 下会直接崩）', () => {
    expect(preloadSource).not.toMatch(/from\s+['"]node:/)
    expect(preloadSource).not.toMatch(/from\s+['"]fs['"]/)
  })
})

describe('主进程组装', () => {
  const indexSource = read('main/index.ts')

  it('app.getPath("userData") 在**代码**里只出现一次（注释不算；恢复目录必须可注入）', () => {
    // 上一轮的真实误判来源：本文件的方法注释里也写着 app.getPath('userData')，
    // 对整个源文件做正则会把注释一并算进来（实测 3 次 → 断言失败）。
    // 这里先剔除行注释与块注释行，再统计；判据比原来更严（还禁止出现别的 getPath key）。
    const code = indexSource
      .split(/\r?\n/)
      .filter((line) => {
        const trimmed = line.trim()
        return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
      })
      .join('\n')

    expect(code.match(/app\.getPath\(/g) ?? []).toHaveLength(1)
    expect(code).toContain("app.getPath('userData')")
    // 不允许再取别的路径 key（userData 只该在这一层派生一次，其余走 AppPaths）
    expect(code).not.toMatch(/app\.getPath\((?!'userData'\))/)
  })

  it('单实例锁与 whenReady 的顺序正确（safeStorage 必须在 ready 之后）', () => {
    expect(indexSource).toContain('requestSingleInstanceLock')
    expect(indexSource.indexOf('await app.whenReady()')).toBeGreaterThan(0)
    expect(indexSource.indexOf('await app.whenReady()')).toBeLessThan(
      indexSource.indexOf('await bootstrap(')
    )
  })
})
