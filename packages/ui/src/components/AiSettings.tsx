import { useState, type CSSProperties, type ReactNode } from 'react'
import { useEditorStore } from '../hooks/useEditor'
import { COLORS, FONT, SPACE } from '../styles/tokens'
import { Btn } from './common'

const inputStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  background: COLORS.panelAlt,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 4,
  color: COLORS.text,
  font: FONT.body,
  padding: SPACE.sm,
}

export function AiSettings(): ReactNode {
  const store = useEditorStore()
  const configured = store.ports.ai?.isConfigured() ?? false
  const [open, setOpen] = useState(!configured)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async (): Promise<void> => {
    const configure = store.ports.ai?.configure
    if (!configure || saving) return
    setSaving(true)
    setError('')
    try {
      const result = await configure({ baseUrl: baseUrl.trim(), model: model.trim(), secret })
      if (result.ok) {
        setSecret('')
        setOpen(false)
      } else {
        setError(result.message)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
      {configured ? <Btn label={open ? '收起设置' : '模型设置'} subtle onClick={() => setOpen(!open)} /> : null}
      {(open || !configured) ? (
        <>
          <input aria-label="API 地址" placeholder="API 地址" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} style={inputStyle} />
          <input aria-label="模型名称" placeholder="模型名称" value={model} onChange={event => setModel(event.target.value)} style={inputStyle} />
          <input aria-label="API 密钥" placeholder="API 密钥（可选）" type="password" autoComplete="off" value={secret} onChange={event => setSecret(event.target.value)} style={inputStyle} />
          <Btn label={saving ? '保存中…' : '保存并使用'} tone="accent" disabled={saving || !baseUrl.trim() || !model.trim()} onClick={() => void save()} />
          {error ? <div style={{ font: FONT.aux, color: COLORS.warning }}>{error}</div> : null}
        </>
      ) : null}
    </div>
  )
}
