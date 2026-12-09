/**
 * 顶部工具栏（S-3：可点目标 ≤ 12 个）。
 *
 * 菜单里的动作全部是"意图"：文件类走 store 的 IPC 包装，编辑类走命令层，
 * 视图类只改会话状态（相机/显示开关不入历史）。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn, Row } from './common'
import { COLORS, FONT, SPACE, SIZE } from '../styles/tokens'
import type { GizmoMode } from '../interaction/transform'
import { OperationForm, type OperationKind } from './OperationForm'
import { BooleanOperationForm } from './BooleanOperationForm'
import { FairingForm } from './FairingForm'
import { relationUpsertCommand } from '../commands/builders'

type MenuId = 'project' | 'view' | 'operations' | null
type ToolbarOperation = OperationKind | 'union' | 'subtract' | 'fairing'

export interface ToolbarProps {
  onFitView: () => void
  onNewFromTemplate: (templateId: string) => void
}

export function Toolbar({ onFitView, onNewFromTemplate }: ToolbarProps): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const [menu, setMenu] = useState<MenuId>(null)
  const [operation, setOperation] = useState<ToolbarOperation | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menu) return
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) setMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menu])

  const chooseOperation = (kind: ToolbarOperation): void => {
    if (kind === 'union' || kind === 'subtract') {
      if (snap.selection.length < 2) {
        store.notice({ text: '请至少选择两个部件', tone: 'info' }, false)
        return
      }
    } else if (kind === 'fairing') {
      if (snap.selection.length !== 2) {
        store.notice({ text: '光顺融合请恰好选择两个部件', tone: 'info' }, false)
        return
      }
    } else if (snap.selection.length !== 1) return
    setOperation(kind)
    setMenu('operations')
  }

  const modeButtons: { mode: GizmoMode; label: string }[] = [
    { mode: 'translate', label: '移动' },
    { mode: 'rotate', label: '旋转' },
    { mode: 'scale', label: '缩放' },
  ]

  return (
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: SPACE.sm,
        height: SIZE.toolbarHeight,
        flex: '0 0 auto',
        padding: `0 ${SPACE.md}px`,
        borderBottom: `1px solid ${COLORS.border}`,
        background: COLORS.panel,
      }}
    >
      <Btn label="项目 ▾" active={menu === 'project'} onClick={() => setMenu(menu === 'project' ? null : 'project')} />
      <Divider />
      <Btn label="撤销" title="撤销 Ctrl+Z" disabled={!snap.canUndo} onClick={() => store.undo()} />
      <Btn label="重做" title="重做 Ctrl+Y" disabled={!snap.canRedo} onClick={() => store.redo()} />
      <Divider />
      {modeButtons.map((m) => (
        <Btn key={m.mode} label={m.label} active={snap.transformMode === m.mode} onClick={() => store.setMode(m.mode)} />
      ))}
      <Btn
        label={snap.transformSpace === 'world' ? '世界' : '局部'}
        title="切换世界 / 局部坐标 X"
        onClick={() => store.setSpace(snap.transformSpace === 'world' ? 'local' : 'world')}
      />
      <Btn
        label={snap.transformScope === 'component' ? '单部件' : '整组'}
        title="切换单部件隔离编辑 / 含子级整组操作"
        active={snap.transformScope === 'component'}
        onClick={() => store.setTransformScope(snap.transformScope === 'component' ? 'assembly' : 'component')}
      />
      <Btn label="适应" title="适应视图 F" onClick={onFitView} />
      <Divider />
      <Btn label="视图 ▾" active={menu === 'view'} onClick={() => { setOperation(null); setMenu(menu === 'view' ? null : 'view') }} />
      <Btn label="操作 ▾" active={menu === 'operations'} onClick={() => { setOperation(null); setMenu(menu === 'operations' ? null : 'operations') }} />
      <div style={{ flex: '1 1 auto' }} />
      <Btn
        label="混合求解器"
        active={snap.panels.aeroOpen}
        title="自研低阶混合求解与云图"
        onClick={() => store.setPanels({ aeroOpen: !snap.panels.aeroOpen })}
      />
      <Btn
        label="Copilot"
        tone="accent"
        active={snap.panels.aiOpen && !snap.panels.agentWorkspaceOpen}
        title="Copilot 设计助手 Ctrl+K"
        onClick={() => store.setPanels({ aiOpen: !snap.panels.aiOpen })}
      />
      <Btn
        label="Agent 工作台"
        active={snap.panels.agentWorkspaceOpen}
        title={snap.panels.agentWorkspaceOpen ? '返回设计，保留当前会话' : '打开全页 Agent 会话工作台'}
        onClick={() => snap.panels.agentWorkspaceOpen ? store.closeAgentWorkspace() : store.openAgentWorkspace()}
      />
      <Btn label="帮助" title="帮助 F1" onClick={() => store.toggleHelp(null)} />

      {menu === 'project' ? (
        <Menu>
          <MenuRow
            label="新建（四旋翼模板）"
            onClick={() => {
              onNewFromTemplate('multirotor_quad_x')
              setMenu(null)
            }}
          />
          <MenuRow
            label="打开项目…"
            onClick={() => {
              void store.open()
              setMenu(null)
            }}
          />
          <MenuRow
            label="保存 Ctrl+S"
            onClick={() => {
              void store.save()
              setMenu(null)
            }}
          />
          <MenuRow
            label="导出 GLB Ctrl+E"
            onClick={() => {
              void store.exportGlb()
              setMenu(null)
            }}
          />
          <MenuRow
            label="导出 STL"
            onClick={() => {
              void store.exportStl()
              setMenu(null)
            }}
          />
          <MenuRow
            label="导出 STEP（实验）"
            onClick={() => {
              void store.exportStep()
              setMenu(null)
            }}
          />
          <MenuRow
            label="导出完整设计 JSON"
            onClick={() => {
              void store.exportDesignData('document-json')
              setMenu(null)
            }}
          />
          <MenuRow
            label="导出设计树 JSON"
            onClick={() => {
              void store.exportDesignData('tree-json')
              setMenu(null)
            }}
          />
          <MenuRow
            label="导出部件参数 CSV"
            onClick={() => {
              void store.exportDesignData('components-csv')
              setMenu(null)
            }}
          />
        </Menu>
      ) : null}

      {menu === 'view' ? (
        <Menu>
          <MenuRow label="前视 1" onClick={() => store.applyStandardView('front')} />
          <MenuRow label="右视 3" onClick={() => store.applyStandardView('right')} />
          <MenuRow label="顶视 7" onClick={() => store.applyStandardView('top')} />
          <MenuRow label="轴测 5" onClick={() => store.applyStandardView('iso')} />
          <MenuRow label={`线框 ${snap.view.wireframe ? '✓' : ''}`} onClick={() => store.setViewFlag('wireframe')} />
          <MenuRow label={`半透明 ${snap.view.transparent ? '✓' : ''}`} onClick={() => store.setViewFlag('transparent')} />
          <MenuRow label={`安装点 ${snap.view.showAnchors ? '✓' : ''}`} onClick={() => store.setViewFlag('showAnchors')} />
          <MenuRow label={`地面参考 ${snap.view.showGround ? '✓' : ''}`} onClick={() => store.setViewFlag('showGround')} />
        </Menu>
      ) : null}

      {menu === 'operations' ? (
        <Menu>
          {operation ? (
            operation === 'fairing'
              ? <FairingForm onClose={() => { setOperation(null); setMenu(null) }} />
              : operation === 'union' || operation === 'subtract'
                ? <BooleanOperationForm operation={operation} onClose={() => { setOperation(null); setMenu(null) }} />
                : <OperationForm key={`${operation}:${snap.selection[0] ?? ''}`} operation={operation} onClose={() => { setOperation(null); setMenu(null) }} />
          ) : (
            <>
              <MenuRow label="数值旋转…" onClick={() => chooseOperation('rotate')} />
              <MenuRow label="镜像复制…" onClick={() => chooseOperation('mirror')} />
              <MenuRow label="布尔并集…" onClick={() => chooseOperation('union')} />
              <MenuRow label="布尔减集…" onClick={() => chooseOperation('subtract')} />
              <MenuRow label="光顺融合（两部件）…" onClick={() => chooseOperation('fairing')} />
              <MenuRow label="环形阵列…" onClick={() => chooseOperation('array')} />
              <MenuRow label="共轴复制…" onClick={() => chooseOperation('coaxial')} />
              <MenuRow label="倾转" onClick={() => {
                if (snap.selection.length === 0) return
                store.run([relationUpsertCommand('tilt', snap.selection, {
                  tiltAxis: [0, 1, 0], pivotLocal: [0, 0, 0], tiltAngleDeg: 0,
                  neutralDeg: 0, minDeg: -90, maxDeg: 90,
                })], '应用倾转')
                setMenu(null)
              }} />
            </>
          )}
        </Menu>
      ) : null}
    </div>
  )
}

function Divider(): ReactNode {
  return <div style={{ width: 1, height: 18, background: COLORS.border }} />
}

function Menu({ children }: { children: ReactNode }): ReactNode {
  return (
    <div
      style={{
        position: 'absolute',
        top: SIZE.toolbarHeight - 4,
        left: SPACE.md,
        minWidth: 180,
        padding: `${SPACE.xs}px 0`,
        background: COLORS.panelAlt,
        border: `1px solid ${COLORS.border}`,
        borderRadius: 4,
        boxShadow: '0 6px 18px rgba(32,41,50,0.14)',
        zIndex: 20,
      }}
    >
      {children}
    </div>
  )
}

function MenuRow({ label, onClick }: { label: string; onClick: () => void }): ReactNode {
  const [hover, setHover] = useState(false)
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onClick()
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        padding: `4px ${SPACE.lg}px`,
        font: FONT.body,
        color: COLORS.text,
        background: hover ? COLORS.accentDim : 'transparent',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </div>
  )
}
