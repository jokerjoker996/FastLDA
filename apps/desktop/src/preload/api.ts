/**
 * preload 暴露给渲染进程的**唯一** API 形状（`window.fastlda`）。
 *
 * 分工边界（06 §5.4 / R11）：
 * - 通道名在这里**不重复定义**，一律从 `main/public/channels.ts` 取（那才是唯一来源）；
 * - 本文件是**纯类型**模块，可以被渲染进程 `import type` 而不把 electron 拖进去；
 * - 载荷/返回值的业务字段由各领域定义（`packages/contracts`，或 `packages/io` 的 `ipc/payloads.ts`），
 *   这里**不做**第二份语义。为了不把 preload 绑死在某个领域实现上，领域通道统一接受 `unknown`，
 *   由调用方用泛型标注**领域返回类型**：
 *
 *   ⚠️ **两层 `ok` 的区别（最容易漏的一处）**——本文件返回的是 IPC 信封，而有的领域处理器
 *   **自己又返回一层结果对象**（例如 io 的 `IoResult<T>`：业务失败回 `{ok:false,error:{code}}`，
 *   为的是让界面拿到 `E_DISK_FULL` / `E_FILE_BUSY`，而不会被路由收敛成 `E_HANDLER_FAILED`）。
 *   于是渲染侧看到的是 `IpcEnvelope<IoResult<ExportBinaryResponse>>`：
 *     ① `env.ok`          —— IPC 层（通道不存在 / 载荷过大）
 *     ② `env.value.ok`    —— 领域层（磁盘满 / 文件被占用 / 校验失败 / 快照过期）
 *     ③ `env.value.value` —— 真正的数据
 *   **泛型必须标成领域返回类型本身**（如 `exportBinary<IoResult<ExportBinaryResponse>>`）：
 *   标成 `ExportBinaryResponse` 时编译器会以为 `env.value` 已是数据，运行期却在读一层不存在的字段——
 *   "泛型标错"比普通类型错误更难发现，因为类型检查是绿的。
 *
 *   **io 领域的层数是恒定两层（稳定契约，可直接依赖）**：`io.*` 的 10 条通道
 *   （saveProject / openProject / autosave / listRecovery / loadRecovery / discardRecovery /
 *   exportBinary / importBinary / verifyFiles / validateDesign）**一律**返回 `IoResult<T>`，
 *   没有例外，也不会出现"直接回数据"的通道。所以更省心的写法是用 io 导出的压平函数，
 *   不必手写 `env.value.value`：
 *
 *     const r = unwrapIoEnvelope(await window.fastlda.io.exportBinary<IoResult<ExportBinaryResponse>>(req))
 *     if (!r.ok) { 按 r.error.code 分支 }  else { 用 r.value }
 *
 *   压平后**通道级**错误码（`E_CHANNEL_NOT_IMPLEMENTED` / `E_PAYLOAD_TOO_LARGE` /
 *   `E_HANDLER_FAILED`）仍然出现在 `r.error.code` 里，因此 `switch (code)` 依旧成立；
 *   其中 `E_PAYLOAD_TOO_LARGE` 要提示"分部件导出"（06 §5.4 / A24），不能只报"失败"。
 *   其他领域**没有**这条保证（将来可能变成"直接回数据"），所以默认仍用 `unknown` + 调用方标注。
 *
 * 需要新增通道时的流程（L2 级接口变更）：改 `main/public/channels.ts` → 本文件加方法
 * → 在进度板广播 → 更新 `docs/ENGINEERING.md` 的通道清单。
 */

/** 与 `main/public/ipc-router.ts` 的信封同构；此处独立声明，避免 preload 依赖主进程实现文件 */
export type IpcEnvelope<T> =
  | { ok: true; value: T }
  | { ok: false; error: IpcErrorPayload }

export interface IpcErrorPayload {
  /** 稳定错误码：界面按**码**分支，不按文案分支 */
  code: string
  message: string
  details?: unknown
}

/** `fastlda:app.info` 的返回快照（字段与 `main/bootstrap.ts` 的 registerBuiltinHandlers 对齐） */
export interface AppInfoSnapshot {
  appVersion: string
  electron: string
  chrome: string
  node: string
  v8: string
  platform: string
  arch: string
  isDev: boolean
  paths: { userData: string; docs: string; sessions: string }
  credentialBackend:
    | { available: true; backend: string }
    | { available: false; reason: 'not-ready' | 'no-os-keyring' | 'unsupported-platform' }
  channels: ReadonlyArray<{ channel: string; owner: string; registered: boolean }>
}

/** `fastlda:help.open` 的返回 */
export interface HelpOpenResult {
  opened: boolean
  path: string
  error?: string
}

export interface FastLdaApi {
  /** 已允许的通道清单（只读快照，供"帮助/关于"面板做能力自检） */
  readonly channels: readonly string[]
  /**
   * 白名单内的通用调用入口。
   * 传入未在白名单里的通道会**在 preload 内直接拒绝**，不会打到主进程。
   */
  invoke<T = unknown>(channel: string, payload?: unknown): Promise<IpcEnvelope<T>>

  readonly app: {
    /** 版本、Electron/Chromium/Node 版本、各路径、加密后端可用性、通道注册情况 */
    info(): Promise<IpcEnvelope<AppInfoSnapshot>>
  }

  readonly help: {
    /** 打开随包分发的离线帮助目录（不引 CDN、不开内嵌浏览器） */
    open(): Promise<IpcEnvelope<HelpOpenResult>>
  }

  /** 设计文档落盘（归属：交换校验）。载荷语义见 `packages/contracts`。 */
  readonly design: {
    saveProject<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    openProject<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    autosave<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    listRecovery<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    loadRecovery<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    discardRecovery<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
  }

  /** 交换与校验（归属：交换校验）。序列化在渲染侧，**写盘只在主进程**。 */
  readonly io: {
    exportBinary<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    exportStep<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    exportDesignData<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    importBinary<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    verifyFiles<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    validateDesign<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
  }

  /** AI 接入（归属：AI接入）。密钥只在主进程；这里**永远**拿不到明文密钥。 */
  readonly ai: {
    status<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    setCredential<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    clearCredential<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    suggestCommands<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    capabilities<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    testConnection<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    approve<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    cancel<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    setWorkspace<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    setExtension<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    installSkill<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    installPlugin<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    importAttachments<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    /** 拉取并清空主进程中的有界 harness 事件队列。 */
    events<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    nativeResponse<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    session<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    checkpoints<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    mcp<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    plan<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    terminal<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    agents<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
    memory<T = unknown>(payload?: unknown): Promise<IpcEnvelope<T>>
  }
}
