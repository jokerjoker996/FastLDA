/**
 * 右栏参数面板（03 §5.6 / P0-5）。
 *
 * 三条硬约束：
 * 1. **不缓存值**：每次渲染都从 `activeDoc()` 读（拖动中读的是候选文档，所以与视口一致、无跳数）。
 * 2. **显示参数来源**：手工可改；链接置灰 + 「断开链接」；规则置灰 + 规则徽标。
 * 3. **错误可定位**：命令失败的 `refs` 回写到对应字段下方，底栏只保留一行摘要（S-7）。
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Badge, Btn, Collapsible, PanelTitle, scrollArea } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { deriveFrameFields, deriveParams, formatParamValue } from '../params/deriveParams'
import {
  cloneCommands,
  deleteCommands,
  linkRemoveCommand,
  renameCommand,
  setFrameCommand,
  setParamCommand,
} from '../commands/builders'
import type { ComponentLike, FrameLike, ParamField, ParamSection } from '../ports'
import { WingTools } from './WingTools'
import { RotorAirfoilField } from './RotorAirfoilField'
import { BodySketch } from './BodySketch'

const TYPE_LABEL: Record<string, string> = {
  asm: '整机',
  body: '机身',
  arm: '机臂',
  wing: '翼面',
  rot: '旋翼',
  prop: '螺旋桨',
  duct: '涵道',
  motor: '电机',
  power: '动力组件',
  gear: '起落架',
  load: '载荷',
  tilt: '倾转组',
  misc: '其它',
}

export function ParamPanel(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const doc = store.activeDoc(snap)
  /** 分组开合：默认展开非高级组（S-3：默认展开 ≤ 2 组），用户操作记在 overrides 里。 */
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const primaryId = snap.selection[snap.selection.length - 1]
  const primary: ComponentLike | undefined = primaryId ? doc.components[primaryId] : undefined

  useEffect(() => {
    setOverrides({})
  }, [primaryId])

  const isOpen = (section: ParamSection): boolean => overrides[section.title] ?? !section.advanced

  const toggleSection = (section: ParamSection): void => {
    setOverrides({ ...overrides, [section.title]: !isOpen(section) })
  }

  const sections = useMemo(() => {
    if (!primary) return []
    const specs = store.ports.paramCatalog?.specsFor(primary) ?? []
    const invalid: Record<string, { message: string; helpAnchor?: string }> = {}
    for (const [key, value] of Object.entries(snap.fieldErrors)) {
      const [componentId, param] = key.split('::')
      if (componentId === primary.id && param) invalid[param] = value
    }
    const relationLabels: Record<string, string> = {}
    for (const [id, relation] of Object.entries(doc.relations ?? {})) {
      relationLabels[id] = relationKindLabel(relation.kind)
    }
    const linkLabels: Record<string, string> = {}
    for (const [id, link] of Object.entries(doc.links ?? {})) {
      const from = link.from
      const source = from.scope === 'component' ? `${doc.components[from.componentId]?.name ?? from.componentId}.${from.param}` : `${from.key}`
      linkLabels[id] = source
    }
    return [...deriveParams(primary, { specs, invalid, relationLabels, linkLabels }), deriveFrameFields(primary)]
  }, [doc, primary, snap.fieldErrors, store.ports.paramCatalog])

  const managedKeys = new Set(['airfoilId', ...(primary?.type === 'body' ? ['shape', 'sections', 'noseCap', 'tailCap'] : [])])
  const paramSections = sections.map(section => ({ ...section, fields: section.fields.filter(field => !managedKeys.has(field.key)) })).filter((s) => s.title !== '位置与朝向' && s.fields.length > 0)
  const frameSection = sections.find((s) => s.title === '位置与朝向')

  if (!primary) return null
  if (snap.selection.length > 1) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <PanelTitle>多选</PanelTitle>
        <div style={{ padding: SPACE.md, font: FONT.body, color: COLORS.textDim }}>
          已选 {snap.selection.length} 个部件
          <div style={{ marginTop: SPACE.md, display: 'flex', gap: SPACE.xs }}>
            <Btn label="复制" onClick={() => store.run(cloneCommands(snap.selection), '复制所选')} />
            <Btn label="删除" onClick={() => store.run(deleteCommands(snap.selection), '删除所选')} />
          </div>
          <div style={{ marginTop: SPACE.sm, font: FONT.aux, color: COLORS.textFaint }}>参数按最后选中的部件显示</div>
        </div>
      </div>
    )
  }

  const commitParam = (field: ParamField, value: number, merge: boolean): void => {
    if (!primary) return
    const mergeKey = `param:${primary.id}:${field.key}`
    if (field.key.startsWith('frame.')) {
      const nextFrame = frameWithValue(primary.frame, field.key, value)
      store.run([setFrameCommand(primary.id, nextFrame)], `调整 ${field.label}`, merge ? { mergeKey } : {})
      return
    }
    store.run([setParamCommand(primary.id, field.key, value)], `调整 ${field.label}`, merge ? { mergeKey } : {})
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <PanelTitle
        right={
          <div style={{ display: 'flex', gap: SPACE.xs }}>
            <Btn label="复制" subtle title="复制 Ctrl+D" onClick={() => store.run(cloneCommands([primary.id]), '复制')} />
            <Btn label="删除" subtle title="删除 Delete" onClick={() => store.run(deleteCommands([primary.id]), '删除')} />
          </div>
        }
      >
        {TYPE_LABEL[primary.type] ?? primary.type}
        {primary.role ? ` · ${roleLabel(primary.role)}` : ''}
      </PanelTitle>

      <div style={{ padding: `${SPACE.xs}px ${SPACE.md}px`, borderBottom: `1px solid ${COLORS.border}` }}>
        <input
          value={primary.name}
          onChange={(event) => {
            // 每次按键都提交，但带 mergeKey：内核在 mergeWindow 内合并为 1 个历史项（01 §5.5.1）。
            store.run([renameCommand(primary.id, event.target.value)], '重命名', { mergeKey: `rename:${primary.id}` })
          }}
          style={{
            width: '100%',
            background: COLORS.panelAlt,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 3,
            color: COLORS.text,
            font: FONT.body,
            padding: '2px 4px',
          }}
        />
        <div style={{ font: FONT.aux, color: COLORS.textFaint, marginTop: SPACE.xs, fontVariantNumeric: 'tabular-nums' }}>{primary.id}</div>
      </div>

      {snap.fairingRebuilds[primary.id] ? (
        <div role={snap.fairingRebuilds[primary.id]!.status === 'rebuild_failed' ? 'alert' : 'status'} style={{ padding: SPACE.md, borderBottom: `1px solid ${COLORS.border}`, font: FONT.body, color: snap.fairingRebuilds[primary.id]!.status === 'rebuild_failed' ? COLORS.error : COLORS.warning }}>
          <div>{({ stale: '源已变化 · 待重建', rebuilding: '正在重建 · 旧结果保留', rebuild_failed: '重建失败 · 旧结果保留', missing_source: '源缺失 · 旧结果保留', invalid: '配方无效 · 旧结果保留', ready: '已同步' } as Record<string, string>)[snap.fairingRebuilds[primary.id]!.status]}</div>
          <div style={{ marginTop: SPACE.sm, color: COLORS.textDim, overflowWrap: 'anywhere' }}>{snap.fairingRebuilds[primary.id]!.message}</div>
          {snap.fairingRebuilds[primary.id]!.status !== 'rebuilding' ? <Btn label="立即重建" onClick={() => { void store.rebuildFuseFillet(primary.id) }} disabled={snap.ai.mode === 'plan' || ['missing_source', 'invalid'].includes(snap.fairingRebuilds[primary.id]!.status)} /> : null}
        </div>
      ) : null}

      <div style={scrollArea}>
        {primary.type === 'body' ? <BodySketch key={primary.id} componentId={primary.id} /> : null}
        {primary.type === 'wing' ? <WingTools key={primary.id} componentId={primary.id} /> : null}
        {primary.type === 'rot' || primary.type === 'prop' ? <RotorAirfoilField component={primary} /> : null}
        {frameSection ? (
          <Collapsible
            title="位置与朝向"
            open={isOpen(frameSection)}
            onToggle={() => toggleSection(frameSection)}
            right={<Badge text="mm / deg" />}
          >
            {groupByAxis(frameSection.fields).map((group) => (
              <VectorRow key={group.label} label={group.label} fields={group.fields} onCommit={commitParam} />
            ))}
          </Collapsible>
        ) : null}

        {paramSections.map((section) => (
          <Collapsible key={section.title} title={section.title} open={isOpen(section)} onToggle={() => toggleSection(section)}>
            {section.fields.map((field) => (
              <FieldRow key={field.key} field={field} onCommit={commitParam} />
            ))}
          </Collapsible>
        ))}
      </div>
    </div>
  )
}

function groupByAxis(fields: ParamField[]): { label: string; fields: ParamField[] }[] {
  const out: { label: string; fields: ParamField[] }[] = []
  for (const field of fields) {
    const label = field.label.replace(/\s[XYZ]$/, '')
    const existing = out.find((g) => g.label === label)
    if (existing) existing.fields.push(field)
    else out.push({ label, fields: [field] })
  }
  return out
}

function VectorRow({
  label,
  fields,
  onCommit,
}: {
  label: string
  fields: ParamField[]
  onCommit: (field: ParamField, value: number, merge: boolean) => void
}): ReactNode {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.xs, padding: `1px ${SPACE.md}px` }}>
      <div style={{ width: 64, font: FONT.body, color: COLORS.textDim }}>{label}</div>
      {fields.map((field) => (
        <div key={field.key} style={{ flex: '1 1 0', minWidth: 0 }}>
          <NumberField field={field} onCommit={onCommit} compact />
        </div>
      ))}
    </div>
  )
}

function FieldRow({ field, onCommit }: { field: ParamField; onCommit: (field: ParamField, value: number, merge: boolean) => void }): ReactNode {
  const store = useEditorStore()
  const isLink = field.source === 'link' && field.sourceRef?.linkId
  return (
    <div style={{ padding: `1px ${SPACE.md}px` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.xs }}>
        <div style={{ width: 96, font: FONT.body, color: field.editable ? COLORS.textDim : COLORS.textFaint }} title={field.label}>
          {field.label}
        </div>
        <div style={{ flex: '1 1 0', minWidth: 0 }}>
          <NumberField field={field} onCommit={onCommit} />
        </div>
        <div style={{ width: 46, display: 'flex', justifyContent: 'flex-end' }}>
          {field.source === 'link' ? (
            <button
              type="button"
              title={`${field.sourceLabel}（点击断开链接）`}
              onClick={() => {
                if (field.sourceRef?.linkId) store.run([linkRemoveCommand(field.sourceRef.linkId)], '断开链接')
              }}
              style={{ background: 'transparent', border: 'none', color: COLORS.accent, font: FONT.aux, cursor: 'pointer' }}
            >
              断链
            </button>
          ) : field.source === 'rule' ? (
            <Badge text={field.sourceLabel.replace(/^规则：?/, '') || '规则'} title={field.sourceLabel} />
          ) : null}
        </div>
      </div>
      {field.invalid ? (
        <div style={{ display: 'flex', gap: SPACE.xs, paddingLeft: 96, font: FONT.aux, color: COLORS.error }}>
          <span>{field.invalid.message}</span>
          {field.invalid.helpAnchor ? (
            <button
              type="button"
              onClick={() => store.toggleHelp(field.invalid?.helpAnchor ?? null)}
              style={{ background: 'transparent', border: 'none', color: COLORS.accent, font: FONT.aux, cursor: 'pointer', padding: 0 }}
            >
              帮助
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 数值输入（03 §5.6 / P0-5）：
 * - Enter 提交、失焦提交、上下键步进；
 * - 左侧拖柄上下拖动 = scrub，连续变化带 `mergeKey`，由内核合并为 1 个历史项；
 * - 非法值不发命令，本地即时报错（最终判定仍在命令层）。
 */
function NumberField({
  field,
  onCommit,
  compact,
}: {
  field: ParamField
  onCommit: (field: ParamField, value: number, merge: boolean) => void
  compact?: boolean
}): ReactNode {
  const [text, setText] = useState(() => formatParamValue(field))
  const [focused, setFocused] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrubRef = useRef<{ startY: number; startValue: number; lastValue: number } | null>(null)

  useEffect(() => {
    if (!focused) {
      setText(formatParamValue(field))
      setError(null)
    }
  }, [field, focused])

  const numeric = typeof field.value === 'number' ? field.value : 0
  const disabled = !field.editable || field.mode === 'bool' || field.mode === 'vector' || field.mode === 'text'

  const commitText = (): void => {
    const value = Number(text.trim().replace(',', '.'))
    if (!Number.isFinite(value)) {
      setError('请输入数值')
      setText(formatParamValue(field))
      return
    }
    if (field.min !== undefined && value < field.min) {
      setError(`不得小于 ${field.min}`)
      return
    }
    if (field.max !== undefined && value > field.max) {
      setError(`不得大于 ${field.max}`)
      return
    }
    setError(null)
    if (Math.abs(value - numeric) < 1e-9) return
    onCommit(field, value, false)
  }

  const stepBy = (direction: 1 | -1): void => {
    const step = field.step || 1
    const next = roundTo(numeric + direction * step, field.precision)
    setText(next.toFixed(field.precision))
    onCommit(field, next, true)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (disabled) return
    event.preventDefault()
    ;(event.target as HTMLDivElement).setPointerCapture(event.pointerId)
    scrubRef.current = { startY: event.clientY, startValue: numeric, lastValue: numeric }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const scrub = scrubRef.current
    if (!scrub) return
    const dy = scrub.startY - event.clientY
    const step = field.step || 1
    const raw = scrub.startValue + dy * step * 0.5
    const next = roundTo(raw, field.precision)
    if (Math.abs(next - scrub.lastValue) < 1e-9) return
    scrub.lastValue = next
    setText(next.toFixed(field.precision))
    onCommit(field, next, true)
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    scrubRef.current = null
    ;(event.target as HTMLDivElement).releasePointerCapture?.(event.pointerId)
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        title="上下拖动调整"
        style={{ width: compact ? 6 : 8, height: 16, cursor: disabled ? 'default' : 'ns-resize', color: COLORS.textFaint, font: FONT.aux, textAlign: 'center', lineHeight: '16px', opacity: disabled ? 0.3 : 1 }}
      >
        ⋮
      </div>
      <input
        value={text}
        disabled={disabled}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          commitText()
        }}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur()
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            stepBy(1)
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            stepBy(-1)
          } else if (event.key === 'Escape') {
            setText(formatParamValue(field))
            event.currentTarget.blur()
          }
        }}
        style={{
          flex: '1 1 0',
          minWidth: 0,
          height: 18,
          padding: '0 4px',
          background: disabled ? COLORS.panel : COLORS.panelAlt,
          border: `1px solid ${error ? COLORS.error : COLORS.border}`,
          borderRadius: 3,
          color: disabled ? COLORS.textFaint : COLORS.text,
          font: FONT.numeric,
          textAlign: 'right',
          fontVariantNumeric: 'tabular-nums',
        }}
      />
      {field.unit ? <span style={{ width: 22, font: FONT.aux, color: COLORS.textFaint }}>{field.unit}</span> : null}
      {error ? <span style={{ font: FONT.aux, color: COLORS.error }}>{error}</span> : null}
    </div>
  )
}

function roundTo(value: number, precision: number): number {
  const f = 10 ** Math.max(precision, 0)
  return Math.round(value * f) / f
}

function frameWithValue(frame: FrameLike, key: string, value: number): FrameLike {
  const next: FrameLike = {
    position: [frame.position[0], frame.position[1], frame.position[2]],
    rotationDeg: [frame.rotationDeg[0], frame.rotationDeg[1], frame.rotationDeg[2]],
  }
  if (frame.scale) next.scale = [frame.scale[0], frame.scale[1], frame.scale[2]]
  if (key === 'frame.scale') {
    next.scale = [value, value, value]
    return next
  }
  const axis = key.endsWith('.x') ? 0 : key.endsWith('.y') ? 1 : 2
  if (key.startsWith('frame.position')) next.position[axis] = value
  else if (key.startsWith('frame.rotationDeg')) next.rotationDeg[axis] = value
  return next
}

function relationKindLabel(kind: string): string {
  return kind === 'mirror' ? '对称' : kind === 'array' ? '阵列' : kind === 'coaxial' ? '共轴' : kind === 'tilt' ? '倾转' : kind
}

function roleLabel(role: string): string {
  const map: Record<string, string> = {
    main_wing: '主翼',
    h_tail: '平尾',
    v_tail: '垂尾',
    canard: '鸭翼',
    winglet: '翼梢小翼',
    strut: '撑杆',
  }
  return map[role] ?? role
}
