/**
 * FastLDA IPC 通道白名单（**唯一来源**）。
 *
 * 归属：工程交付。渲染进程与主进程之间只允许出现本文件列出的通道名，
 * preload 只按这份清单逐个透出方法，不做 `ipcRenderer` 直通（06 §5.4 / R11）。
 *
 * 命名规范：`fastlda:<域>.<动作>`，域取值 `app | design | io | ai | help`。
 * 新增通道 = 跨领域接口变更（06 §6.4.1 的 L2 级），必须在进度板广播，
 * 并同时更新 preload 的方法表与 `docs/ENGINEERING.md` 的通道清单。
 */

export const IPC_CHANNELS = {
  /** 应用信息：版本、Electron/Node/Chromium 版本、构建时间（"关于"面板用） */
  APP_INFO: 'fastlda:app.info',
  /** 打开帮助内容所在的本地目录（离线 docs） */
  HELP_OPEN: 'fastlda:help.open',

  /** 设计文档：另存为（弹出保存对话框 + 主进程写盘） */
  DESIGN_SAVE_PROJECT: 'fastlda:design.saveProject',
  /** 设计文档：打开（弹出打开对话框 + 主进程读盘 + 结构校验） */
  DESIGN_OPEN_PROJECT: 'fastlda:design.openProject',
  /** 自动保存：把快照写进 userData/sessions/<documentId>/（**绝不写主文件**） */
  DESIGN_AUTOSAVE: 'fastlda:design.autosave',
  /** 崩溃恢复：列出可恢复快照 */
  DESIGN_LIST_RECOVERY: 'fastlda:design.listRecovery',
  /** 崩溃恢复：读取某个快照 */
  DESIGN_LOAD_RECOVERY: 'fastlda:design.loadRecovery',
  /** 崩溃恢复：丢弃某设计的所有快照（主保存成功后调用） */
  DESIGN_DISCARD_RECOVERY: 'fastlda:design.discardRecovery',

  /** 导出：渲染进程序列化好的字节交给主进程写盘（唯一写盘者） */
  IO_EXPORT_BINARY: 'fastlda:io.exportBinary',
  /** 实验 STEP：渲染侧 B-Rep 序列化，主进程校验并写盘 */
  IO_EXPORT_STEP: 'fastlda:io.exportStep',
  /** 设计数据：完整设计 JSON / 设计树 JSON / 部件参数 CSV */
  IO_EXPORT_DESIGN_DATA: 'fastlda:io.exportDesignData',
  /** 导入：用户选一个 GLB/STL，主进程读字节回传（解析在渲染/纯逻辑侧） */
  IO_IMPORT_BINARY: 'fastlda:io.importBinary',
  /** 交换校验：对若干文件做格式级回读校验 */
  IO_VERIFY_FILES: 'fastlda:io.verifyFiles',
  /** 项目/几何校验入口（安装关系、单位一致性） */
  IO_VALIDATE_DESIGN: 'fastlda:io.validateDesign',

  /** AI：查询配置状态（**只回布尔与模型名，绝不回密钥**） */
  AI_STATUS: 'fastlda:ai.status',
  /** AI：写入密钥（走 safeStorage 异步加密后落盘，明文只存在于本次进程内存） */
  AI_SET_CREDENTIAL: 'fastlda:ai.setCredential',
  /** AI：清除密钥 */
  AI_CLEAR_CREDENTIAL: 'fastlda:ai.clearCredential',
  /** AI：生成设计命令（返回**命令数据**，由渲染进程走统一命令系统提交） */
  AI_SUGGEST_COMMANDS: 'fastlda:ai.suggestCommands',
  /** Harness：能力清单、审批、取消与本地扩展管理 */
  AI_CAPABILITIES: 'fastlda:ai.capabilities',
  AI_TEST_CONNECTION: 'fastlda:ai.testConnection',
  AI_EVENTS: 'fastlda:ai.events',
  AI_NATIVE_RESPONSE: 'fastlda:ai.nativeResponse',
  AI_SESSION: 'fastlda:ai.session',
  AI_CHECKPOINTS: 'fastlda:ai.checkpoints',
  AI_MCP: 'fastlda:ai.mcp',
  AI_PLAN: 'fastlda:ai.plan',
  AI_TERMINAL: 'fastlda:ai.terminal',
  AI_AGENTS: 'fastlda:ai.agents',
  AI_MEMORY: 'fastlda:ai.memory',
  AI_APPROVE: 'fastlda:ai.approve',
  AI_CANCEL: 'fastlda:ai.cancel',
  AI_SET_WORKSPACE: 'fastlda:ai.setWorkspace',
  AI_SET_EXTENSION: 'fastlda:ai.setExtension',
  AI_INSTALL_SKILL: 'fastlda:ai.installSkill',
  AI_INSTALL_PLUGIN: 'fastlda:ai.installPlugin',
  /** Copilot 附件收件箱：选择文件并读取受限字节 */
  AI_IMPORT_ATTACHMENTS: 'fastlda:ai.importAttachments'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

/** 通道名 -> 归属领域（用于缺模块时的可读报错与调试） */
export const CHANNEL_OWNERS: Record<IpcChannel, string> = {
  [IPC_CHANNELS.APP_INFO]: '工程交付',
  [IPC_CHANNELS.HELP_OPEN]: '工程交付',
  [IPC_CHANNELS.DESIGN_SAVE_PROJECT]: '交换校验',
  [IPC_CHANNELS.DESIGN_OPEN_PROJECT]: '交换校验',
  [IPC_CHANNELS.DESIGN_AUTOSAVE]: '交换校验',
  [IPC_CHANNELS.DESIGN_LIST_RECOVERY]: '交换校验',
  [IPC_CHANNELS.DESIGN_LOAD_RECOVERY]: '交换校验',
  [IPC_CHANNELS.DESIGN_DISCARD_RECOVERY]: '交换校验',
  [IPC_CHANNELS.IO_EXPORT_BINARY]: '交换校验',
  [IPC_CHANNELS.IO_EXPORT_STEP]: '交换校验',
  [IPC_CHANNELS.IO_EXPORT_DESIGN_DATA]: '交换校验',
  [IPC_CHANNELS.IO_IMPORT_BINARY]: '交换校验',
  [IPC_CHANNELS.IO_VERIFY_FILES]: '交换校验',
  [IPC_CHANNELS.IO_VALIDATE_DESIGN]: '交换校验',
  [IPC_CHANNELS.AI_STATUS]: 'AI接入',
  [IPC_CHANNELS.AI_SET_CREDENTIAL]: 'AI接入',
  [IPC_CHANNELS.AI_CLEAR_CREDENTIAL]: 'AI接入',
  [IPC_CHANNELS.AI_SUGGEST_COMMANDS]: 'AI接入',
  [IPC_CHANNELS.AI_CAPABILITIES]: 'AI接入',
  [IPC_CHANNELS.AI_TEST_CONNECTION]: 'AI接入',
  [IPC_CHANNELS.AI_EVENTS]: 'AI接入',
  [IPC_CHANNELS.AI_NATIVE_RESPONSE]: 'AI接入',
  [IPC_CHANNELS.AI_SESSION]: 'AI接入',
  [IPC_CHANNELS.AI_CHECKPOINTS]: 'AI接入',
  [IPC_CHANNELS.AI_MCP]: 'AI接入',
  [IPC_CHANNELS.AI_PLAN]: 'AI接入',
  [IPC_CHANNELS.AI_TERMINAL]: 'AI接入',
  [IPC_CHANNELS.AI_AGENTS]: 'AI接入',
  [IPC_CHANNELS.AI_MEMORY]: 'AI接入',
  [IPC_CHANNELS.AI_APPROVE]: 'AI接入',
  [IPC_CHANNELS.AI_CANCEL]: 'AI接入',
  [IPC_CHANNELS.AI_SET_WORKSPACE]: 'AI接入',
  [IPC_CHANNELS.AI_SET_EXTENSION]: 'AI接入',
  [IPC_CHANNELS.AI_INSTALL_SKILL]: 'AI接入',
  [IPC_CHANNELS.AI_INSTALL_PLUGIN]: 'AI接入',
  [IPC_CHANNELS.AI_IMPORT_ATTACHMENTS]: 'AI接入'
}

/** 全部通道的只读清单（preload 与测试共同使用） */
export const IPC_CHANNEL_LIST: readonly IpcChannel[] = Object.values(IPC_CHANNELS)

/**
 * IPC 载荷上限（06 §5.4 / 05 §6.4）。
 * 超限时不抛异常中断会话，而是回一个可读错误码，让界面提示"分部件导出"。
 */
export const IPC_LIMITS = {
  /** 单文件上限：128 MB；实验 STEP 的三角面 B-Rep 可能明显大于同源 STL。 */
  MAX_SINGLE_FILE_BYTES: 128 * 1024 * 1024,
  /** 单次 IPC 调用所有载荷合计上限：256 MB */
  MAX_INVOCATION_BYTES: 256 * 1024 * 1024
} as const
