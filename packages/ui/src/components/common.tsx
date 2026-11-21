/**
 * 通用界面原件（自绘，不引入 UI 框架：S-1/S-6 要求首屏克制、颜色角色 ≤ 5 类）。
 *
 * 所有交互原件都只发"意图"，不直接改数据：按钮上挂的是 store 的方法或命令构造结果。
 */

import { useCallback, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { COLORS, FONT, SPACE } from '../styles/tokens'

export interface BtnProps {
  label: string
  onClick?: () => void
  title?: string
  disabled?: boolean
  active?: boolean
  /** 次要按钮（无边框、仅悬停显现）。 */
  subtle?: boolean
  tone?: 'default' | 'accent' | 'danger'
  children?: ReactNode
  style?: CSSProperties
}

export function Btn({ label, onClick, title, disabled, active, subtle, tone = 'default', style }: BtnProps): ReactNode {
  const [hover, setHover] = useState(false)
  const bg = disabled
    ? 'transparent'
    : active
      ? COLORS.accentDim
      : hover && !subtle
        ? COLORS.panelAlt
        : 'transparent'
  const color = disabled ? COLORS.textFaint : tone === 'accent' ? COLORS.accent : tone === 'danger' ? COLORS.error : COLORS.text
  return (
    <button
      type="button"
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: SPACE.xs,
        height: 24,
        padding: `0 ${SPACE.md}px`,
        background: bg,
        color,
        border: `1px solid ${active ? COLORS.accentDim : 'transparent'}`,
        borderRadius: 4,
        font: FONT.body,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {label}
    </button>
  )
}

export function PanelTitle({ children, right }: { children: ReactNode; right?: ReactNode }): ReactNode {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        height: 28,
        padding: `0 ${SPACE.md}px`,
        borderBottom: `1px solid ${COLORS.border}`,
        font: FONT.panelTitle,
        color: COLORS.textDim,
        flex: '0 0 auto',
      }}
    >
      <span>{children}</span>
      {right}
    </div>
  )
}

export function Row({ children, style }: { children: ReactNode; style?: CSSProperties }): ReactNode {
  return <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, ...style }}>{children}</div>
}

export function Hint({ children }: { children: ReactNode }): ReactNode {
  return <div style={{ font: FONT.aux, color: COLORS.textFaint, padding: `${SPACE.sm}px ${SPACE.md}px` }}>{children}</div>
}

export function Empty({ text, action }: { text: string; action?: ReactNode }): ReactNode {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: SPACE.md,
        padding: SPACE.xl,
        color: COLORS.textDim,
        font: FONT.body,
        textAlign: 'center',
      }}
    >
      <div>{text}</div>
      {action}
    </div>
  )
}

/** 可拖分隔条（只允许左右两栏与底栏三处，不做任意停靠布局）。 */
export function Splitter({ orientation, onDelta }: { orientation: 'vertical' | 'horizontal'; onDelta: (delta: number) => void }): ReactNode {
  const last = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    ;(event.target as HTMLDivElement).setPointerCapture(event.pointerId)
    last.current = orientation === 'vertical' ? event.clientX : event.clientY
    setDragging(true)
  }, [orientation])
  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (last.current === null) return
      const current = orientation === 'vertical' ? event.clientX : event.clientY
      const delta = current - last.current
      last.current = current
      if (delta !== 0) onDelta(delta)
    },
    [onDelta, orientation],
  )
  const stop = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    ;(event.target as HTMLDivElement).releasePointerCapture?.(event.pointerId)
    last.current = null
    setDragging(false)
  }, [])
  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      style={{
        flex: '0 0 4px',
        cursor: orientation === 'vertical' ? 'col-resize' : 'row-resize',
        background: dragging ? COLORS.accentDim : COLORS.border,
        transition: 'background 120ms',
      }}
    />
  )
}

/** 折叠分组（参数面板与检查详情共用）。 */
export function Collapsible({
  title,
  open,
  onToggle,
  right,
  children,
}: {
  title: string
  open: boolean
  onToggle: () => void
  right?: ReactNode
  children: ReactNode
}): ReactNode {
  return (
    <div style={{ borderBottom: `1px solid ${COLORS.border}` }}>
      <button
        type="button"
        onClick={onToggle}
        style={{
          display: 'flex',
          width: '100%',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 26,
          padding: `0 ${SPACE.md}px`,
          background: 'transparent',
          border: 'none',
          color: COLORS.textDim,
          font: FONT.panelTitle,
          cursor: 'pointer',
        }}
      >
        <span>
          {open ? '▾' : '▸'} {title}
        </span>
        {right}
      </button>
      {open ? <div style={{ paddingBottom: SPACE.sm }}>{children}</div> : null}
    </div>
  )
}

/** 徽标（来源标记 / 证据分级 / 警告）。中性灰 + 文字，不与 severity 三色抢语义。 */
export function Badge({ text, tone = 'neutral', title }: { text: string; tone?: 'neutral' | 'accent' | 'warning' | 'error' | 'ai'; title?: string }): ReactNode {
  const color =
    tone === 'accent' ? COLORS.accent : tone === 'warning' ? COLORS.warning : tone === 'error' ? COLORS.error : tone === 'ai' ? COLORS.ai : COLORS.textDim
  return (
    <span
      title={title ?? text}
      style={{
        display: 'inline-block',
        padding: '0 4px',
        border: `1px solid ${color}`,
        borderRadius: 3,
        color,
        font: FONT.aux,
        lineHeight: '14px',
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  )
}

export const scrollArea: CSSProperties = { overflowY: 'auto', overflowX: 'hidden', flex: '1 1 auto', minHeight: 0 }
