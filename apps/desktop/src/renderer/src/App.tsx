/**
 * 渲染进程的装配点：把内核总线、模板、几何检查、AI、文件桥组合成 `EditorPorts`，交给 `EditorApp`。
 *
 * 这里**没有**状态管理与业务逻辑：所有交互都在 `@fastlda/ui`，所有文档写入都在命令层。
 *
 * 三处接线值得注意：
 * 1. **打开项目**：主进程回一份设计文档；换文档意味着换总线（历史不跨项目，01 决策 D10），
 *    所以包一层 `openProject`，成功时把内核换成新文档，界面随后 `reloadFromPort()`。
 * 2. **几何检查**：`createChecksPort()` 直接复用 `@fastlda/io` 的 `validateDesign`（纯函数、零 I/O），
 *    帮助锚点来自 `checker.registry`，界面不硬编码。
 * 3. **GLB 导出**：序列化在渲染进程（`bridge/exchange.ts` → `@fastlda/io` 的 `buildGlb`），
 *    主进程只做回读校验与写盘（05 §6.4 / 06 §5.4 R-F）。
 */

import { useEffect, useMemo, type ReactNode } from 'react'
import { EditorApp, type DesktopPort, type EditorPorts } from '@fastlda/ui'
import { createCoreBackend, type CoreBackend } from './bridge/core'
import { createChecksPort } from './bridge/checks'
import { createAiPort, createDesktopPort, primeDesktopBridge } from './bridge/desktop'
import { createBooleanGeometryPort } from './bridge/boolean'
import { createFairingGeometryPort } from './bridge/fairing-port'
import { createAeroPort } from './bridge/aero'
import { createAeroWorkspace } from './bridge/aero-workspace'

function withDocumentSwap(base: DesktopPort, backend: CoreBackend): DesktopPort {
  return {
    ...base,
    async openProject() {
      const result = await base.openProject()
      if (result.ok && !result.canceled && result.document) {
        backend.loadDocument(result.document)
      }
      return result
    },
  }
}

export function App(): ReactNode {
  const ports = useMemo<EditorPorts>(() => {
    const backend = createCoreBackend()
    const aero = createAeroPort()
    const aeroWorkspace = createAeroWorkspace(aero)
    return {
      bus: backend.commandBus,
      document: backend.document,
      templates: backend.templates,
      checks: createChecksPort(),
      ai: createAiPort(backend),
      desktop: withDocumentSwap(createDesktopPort(), backend),
      booleanGeometry: createBooleanGeometryPort(),
      fairingGeometry: createFairingGeometryPort(),
      aero,
      aeroWorkspace,
      paramCatalog: {
        specsFor(component) {
          return component.type === 'rot' || component.type === 'prop'
            ? [{ key: 'bladeCount', label: '桨叶数量', mode: 'regenerate', unit: 'ea', min: 2, max: 6, step: 1, precision: 0, group: '主要尺寸' }]
            : []
        },
      },
    }
  }, [])

  // 预热桥能力（应用版本、AI 是否已配置）。失败不阻塞界面：底栏会按需提示。
  useEffect(() => {
    void primeDesktopBridge()
  }, [])

  return <EditorApp ports={ports} />
}
