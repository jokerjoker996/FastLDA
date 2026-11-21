/**
 * 渲染进程入口。
 *
 * 只做三件事：挂 React 根、装配端口、把错误显示成一行而不是白屏。
 * 渲染进程**不得**引入 Node 的 fs / path 模块（06 R-E）：文件与导出只经 preload IPC。
 */

import { createRoot } from 'react-dom/client'
import { App } from './App'

const container = document.getElementById('root')
if (!container) {
  throw new Error('缺少 #root 容器')
}

const root = createRoot(container)
try {
  root.render(<App />)
} catch (error) {
  // 启动失败也必须给出可读信息（不允许白屏，S-7）。
  container.textContent = `界面启动失败：${error instanceof Error ? error.message : String(error)}`
}
