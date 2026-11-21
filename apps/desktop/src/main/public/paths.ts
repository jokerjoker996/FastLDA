/**
 * 应用落盘路径约定（01 §6.6.1 / 06 §6.1 第 19 项）。
 *
 * 硬规则：**`app.getPath('userData')` 只在 `src/main/index.ts` 出现一次**，
 * 之后所有模块只拿到已经算好的 `AppPaths`。这样 E2E 用例可以注入一个临时根，
 * 断言"自动保存没有覆盖主文件"这类不变量（A12/A31）。
 *
 * 目录结构（不要改，改了就是契约变更）：
 *   <userData>/sessions/<documentId>/
 *     latest.json           恢复指针
 *     design.<revision>.json 滚动快照（上限 5）
 *     design.latest.json    兜底副本
 *     ui.json               会话状态（可丢弃）
 *     session.lock          单写者锁
 *     tmp/                  原子写中转区
 */

import { join } from 'node:path'

export interface AppPaths {
  /** Electron userData 根（唯一一次 app.getPath 的结果） */
  readonly userData: string
  /** 日志目录 */
  readonly logs: string
  /** 崩溃恢复根：<userData>/sessions */
  readonly sessions: string
  /** 密钥目录：<userData>/secrets（与项目、日志物理隔离） */
  readonly secrets: string
  /** 随包分发的只读资产根（asar 内） */
  readonly assets: string
  /** 随包分发的离线帮助（<resources>/docs） */
  readonly docs: string
  /** 本次启动的日志文件 */
  readonly logFile: string
}

export interface AppPathsInit {
  userData: string
  /** 资源根：dev 下是仓库根，打包后是 process.resourcesPath */
  resourcesRoot: string
  /** 构建时间戳等运行时标志不建议写这里 */
  docsDirName?: string
}

/** 恢复快照保留份数（01 §6.6.1：5 份） */
export const RECOVERY_SNAPSHOT_LIMIT = 5

/** 构造路径表。纯函数，便于测试直接断言目录布局。 */
export function createAppPaths(init: AppPathsInit): AppPaths {
  const userData = init.userData
  const logs = join(userData, 'logs')
  const sessions = join(userData, 'sessions')
  return {
    userData,
    logs,
    sessions,
    secrets: join(userData, 'secrets'),
    assets: join(init.resourcesRoot, 'assets'),
    docs: join(init.resourcesRoot, init.docsDirName ?? 'docs'),
    logFile: join(logs, 'main.log')
  }
}

/** 单个设计的恢复目录：<userData>/sessions/<documentId> */
export function sessionDir(paths: AppPaths, documentId: string): string {
  return join(paths.sessions, sanitizeDocumentId(documentId))
}

/** 原子写中转区：<sessions>/<documentId>/tmp */
export function sessionTmpDir(paths: AppPaths, documentId: string): string {
  return join(sessionDir(paths, documentId), 'tmp')
}

export function latestPointerPath(paths: AppPaths, documentId: string): string {
  return join(sessionDir(paths, documentId), 'latest.json')
}

export function snapshotPath(paths: AppPaths, documentId: string, revision: number): string {
  return join(sessionDir(paths, documentId), `design.${revision}.json`)
}

export function latestSnapshotPath(paths: AppPaths, documentId: string): string {
  return join(sessionDir(paths, documentId), 'design.latest.json')
}

export function uiStatePath(paths: AppPaths, documentId: string): string {
  return join(sessionDir(paths, documentId), 'ui.json')
}

export function sessionLockPath(paths: AppPaths, documentId: string): string {
  return join(sessionDir(paths, documentId), 'session.lock')
}

/** Windows 保留设备名（不区分大小写；带扩展名同样保留，例如 `con.txt` 也是设备） */
const WINDOWS_RESERVED_DEVICE = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i

/**
 * documentId 会被直接拼进路径，因此必须过滤路径分隔符与 Windows 保留字符，
 * 否则一个恶意/异常的 documentId 就能把文件写到 sessions/ 之外（路径穿越）。
 *
 * 三类真实风险（2026 轮由 Vitest 用例暴露后补全，对应 06 §9.1 K14「Windows 路径差异」）：
 * 1) **路径穿越**：`..` 只有在成为**独立路径段**时才危险。分隔符已被替换成 `_`，
 *    所以清理结果不可能多出一级；`__.._evil` 这种"含点号的普通文件名"是安全的。
 * 2) **Windows 保留设备名**：`CON`/`NUL`/`COM1`/`PRN`… 无法作为文件名（带扩展名同样如此）。
 *    不处理会造成"打开某个项目后自动保存永远失败"，而错误信息完全看不出原因。前缀 `_` 中性化。
 * 3) **结尾点号/空格**：Windows 在文件系统层会吃掉结尾的 `.` 与空格，
 *    `evil.` 与 `evil` 落到同一个目录 → 两个不同 documentId 的恢复数据互相覆盖。
 */
export function sanitizeDocumentId(documentId: string): string {
  const cleaned = documentId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_')
  const trimmed = cleaned.replace(/[. ]+$/g, '')
  const bounded = trimmed.length > 0 ? trimmed.slice(0, 128) : '_unnamed'
  const stem = bounded.split('.')[0] ?? ''
  return stem !== '' && WINDOWS_RESERVED_DEVICE.test(stem) ? `_${bounded}` : bounded
}
