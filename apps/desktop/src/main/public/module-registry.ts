/**
 * 主进程模块注册点（**预留 AI / IO 接入位**）。
 *
 * 并行开发期的真实问题：`apps/desktop/src/main/ai/**` 与 `.../io/**` 由另外两个角色写，
 * 我这边不能假设它们一定存在、更不能用静态 import 把它们写死——静态 import 一个还不存在的
 * 文件会让 `tsc` 与 `vite build` 直接失败，整条主链路都起不来。
 *
 * 做法：用**计算出的模块说明符**做动态 import（`./io/index.js` 这种字面量仍会被 tsc 解析，
 * 因此这里把字符串拼出来），加载失败只记录一条降级日志，应用照常启动；
 * 对应 IPC 通道回 `E_CHANNEL_NOT_IMPLEMENTED` 并带上归属领域名。
 *
 * 约定（AI接入 / 交换校验 两个角色照此实现即可自动挂上）：
 *   apps/desktop/src/main/ai/index.ts  导出 `mainModule: MainModule`（或 `registerMainModule`）
 *   apps/desktop/src/main/io/index.ts  导出 `mainModule: MainModule`（或 `registerMainModule`）
 * 模块在 `register(ctx)` 里用 `ctx.router.register(IPC_CHANNELS.X, handler)` 挂通道，
 * **不得**自己 `ipcMain.handle`，否则绕过白名单与统一信封（06 §5.1 / R11）。
 */

import type { IpcRouter } from './ipc-router'
import type { Logger } from './logger'
import type { AppPaths } from './paths'
import type { SecretStore } from './safe-secret-store'

/** 上下文：主进程里能拿到的全部"公共设施"，模块只需这一份就能工作 */
export interface MainModuleContext {
  router: IpcRouter
  paths: AppPaths
  logger: Logger
  /** 密钥端口（只有 AI 模块需要，其它模块不应使用） */
  secrets: SecretStore
  appVersion: string
  isDev: boolean
  /** 当前主窗口；窗口重建后仍然有效（不要在 register 时缓存引用） */
  getMainWindow(): MainWindowLike | null
}

/** 只暴露模块真正需要的窗口能力，避免把 BrowserWindow 类型泄进各领域模块 */
export interface MainWindowLike {
  readonly id: number
  isDestroyed(): boolean
  show(): void
  focus(): void
  webContents: { send(channel: string, ...args: unknown[]): void }
}

export interface MainModule {
  /** 模块标识，用于日志与"哪个模块占用了哪个通道"的排查 */
  readonly id: string
  register(ctx: MainModuleContext): void | Promise<void>
}

export interface ModuleSpec {
  /** 模块标识，同时决定产物入口名：`out/main/<id>.js`（见 electron.vite.config.ts 第 5 条） */
  id: string
  /**
   * 相对路径片段，**仅用于日志与文档**。
   * 真正的运行时说明符由 `id` 推导（`./<id>.js`，回退 `./<id>/index.js`），
   * 因为说明符是相对产物目录计算的，不是相对源码目录。
   */
  pathSegments: readonly string[]
}

export interface ModuleLoadResult {
  id: string
  loaded: boolean
  registeredChannels: string[]
  error?: string
}

export const OPTIONAL_MODULES: readonly ModuleSpec[] = [
  { id: 'io', pathSegments: ['io', 'index.js'] },
  { id: 'ai', pathSegments: ['ai', 'index.js'] }
]

/**
 * 从任意模块导出里捞出注册函数。
 * 支持三种写法，避免为了"少写一行"让两个并行角色反复返工：
 *   export const mainModule = { id, register }
 *   export function registerMainModule(ctx) {}
 *   export default { id, register }
 */
export function resolveModuleRegistrar(
  loaded: unknown
): { id?: string; register: (ctx: MainModuleContext) => void | Promise<void> } | null {
  if (typeof loaded !== 'object' || loaded === null) return null
  const bag = loaded as Record<string, unknown>

  const candidate = bag['mainModule'] ?? bag['default']
  if (typeof candidate === 'object' && candidate !== null) {
    const mod = candidate as Record<string, unknown>
    if (typeof mod['register'] === 'function') {
      return {
        id: typeof mod['id'] === 'string' ? (mod['id'] as string) : undefined,
        register: mod['register'] as (ctx: MainModuleContext) => void | Promise<void>
      }
    }
  }
  if (typeof bag['registerMainModule'] === 'function') {
    return { register: bag['registerMainModule'] as (ctx: MainModuleContext) => void | Promise<void> }
  }
  if (typeof bag['register'] === 'function') {
    return { register: bag['register'] as (ctx: MainModuleContext) => void | Promise<void> }
  }
  return null
}

/**
 * 依次加载可选模块。**任一模块失败都不抛出**——主窗口必须先能开起来。
 * @param importer 注入点：默认 `(specifier) => import(specifier)`，测试可替换
 */
export async function loadOptionalModules(
  ctx: MainModuleContext,
  specs: readonly ModuleSpec[] = OPTIONAL_MODULES,
  importer: (specifier: string) => Promise<unknown> = (specifier) => import(/* @vite-ignore */ specifier)
): Promise<ModuleLoadResult[]> {
  const results: ModuleLoadResult[] = []

  for (const spec of specs) {
    const before = new Set(ctx.router.listRegistered())
    // **相对说明符**，且必须带 `./`：主进程产物是 out/main/index.js，可选模块各自是一个
    // 构建入口（见 electron.vite.config.ts 第 5 条），产物名为 out/main/<id>.js。
    // 旧写法 `io/index.js`（无 ./ 前缀）会被 Node 当成 npm 包名去 node_modules 里找，
    // 永远解析不到 → 模块静默挂不上（只有一条 warn 日志，界面上表现为"永远未接入"）。
    // 两个候选依次尝试，兼容以后有人把入口改成目录形式（out/main/<id>/index.js）。
    const candidates = [`./${spec.id}.cjs`, `./${spec.id}.js`, `./${spec.id}/index.cjs`, `./${spec.id}/index.js`]
    let specifier = candidates[0] ?? `./${spec.id}.js`
    try {
      let loaded: unknown
      let lastError: unknown
      for (const candidate of candidates) {
        try {
          loaded = await importer(candidate)
          specifier = candidate
          lastError = undefined
          break
        } catch (err) {
          lastError = err
        }
      }
      if (loaded === undefined) {
        throw lastError ?? new Error(`可选模块入口不存在：${candidates.join(' | ')}`)
      }
      const registrar = resolveModuleRegistrar(loaded)
      if (!registrar) {
        ctx.logger.warn(`主进程模块 ${spec.id} 没有导出 register/mainModule，已跳过`, {
          specifier
        })
        results.push({ id: spec.id, loaded: false, registeredChannels: [], error: 'no-registrar' })
        continue
      }
      await registrar.register(ctx)
      const added = ctx.router.listRegistered().filter((channel) => !before.has(channel))
      ctx.logger.info(`主进程模块已接入：${registrar.id ?? spec.id}`, { channels: added })
      results.push({ id: spec.id, loaded: true, registeredChannels: added })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      ctx.logger.warn(`主进程模块 ${spec.id} 加载失败，相关入口将显示'尚未接入'`, {
        specifier,
        error: message
      })
      results.push({ id: spec.id, loaded: false, registeredChannels: [], error: message })
    }
  }

  return results
}
