import { useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { computeAirfoilHash, generateNaca4, NACA4_LICENSE, parseNaca4Code, parseAirfoilFile, toAirfoilAsset, type AirfoilGeometry } from '@fastlda/geometry'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { WingSketch } from './WingSketch'
import { ToolErrorBoundary } from './ToolErrorBoundary'
import { parsePlanarFile } from '../wing/planImport'
import { sectionsFromPlanformOutline, type PlanPoint } from '../wing/planform'
import type { SketchSection } from '../wing/sketch'
import { Btn } from './common'
import { COLORS, FONT, SPACE } from '../styles/tokens'

const inputStyle = {
  width: '100%', height: 24, boxSizing: 'border-box', background: COLORS.panel,
  border: `1px solid ${COLORS.border}`, borderRadius: 4, color: COLORS.text,
  font: FONT.body, padding: `0 ${SPACE.sm}px`,
} as const

export function WingTools({ componentId }: { componentId: string }): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const planRef = useRef<HTMLInputElement | null>(null)
  const [sketchOpen, setSketchOpen] = useState(false)
  const [sketchRevision, setSketchRevision] = useState(0)
  const [pendingPlan, setPendingPlan] = useState<{ sections: SketchSection[]; outline: PlanPoint[] } | null>(null)
  const [imported, setImported] = useState<{ geometry: AirfoilGeometry; filename: string; source: 'selig' | 'lednicer' | 'vsp' } | null>(null)
  const [nacaCode, setNacaCode] = useState('2412')
  const [license, setLicense] = useState('')
  const [sourceUri, setSourceUri] = useState('')
  const [error, setError] = useState('')

  const openSketch = (): void => {
    setPendingPlan(null)
    setSketchRevision(value => value + 1)
    setSketchOpen(true)
  }

  const readFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    const result = parseAirfoilFile(await file.text(), { filename: file.name })
    if (!result.ok || !result.geometry || !result.origin) {
      setError(result.error?.message ?? result.issues[0]?.message ?? '翼型文件无法解析')
      return
    }
    if (result.origin.format === 'naca4' || result.origin.format === 'cst') {
      setError('请选择坐标翼型文件')
      return
    }
    setImported({ geometry: result.geometry, filename: file.name, source: result.origin.format })
    setSourceUri(file.name)
  }

  const readPlanFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    try {
      const contours = parsePlanarFile(await file.text(), file.name)
      const closed = contours.filter(contour => contour.points.length >= 3 && (contour.closed || Math.hypot(contour.points[0]![0] - contour.points[contour.points.length - 1]![0], contour.points[0]![1] - contour.points[contour.points.length - 1]![1]) < 1e-6))
      const candidates = closed.length > 0 ? closed : contours.filter(contour => contour.points.length >= 3)
      const area = (contour: typeof contours[number]): number => Math.abs(contour.points.reduce((sum, point, index) => {
        const next = contour.points[(index + 1) % contour.points.length]!
        return sum + point[0] * next[1] - next[0] * point[1]
      }, 0)) / 2
      const contour = candidates.sort((a, b) => area(b) - area(a))[0]
      if (!contour) throw new Error('未找到可用于机翼的闭合轮廓')
      setPendingPlan({ sections: sectionsFromPlanformOutline(contour.points, 8), outline: contour.points })
      setSketchRevision(value => value + 1)
      setSketchOpen(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '平面轮廓导入失败')
    }
  }

  const applyImport = (): void => {
    if (!imported || !license) return
    const hash = computeAirfoilHash(imported.geometry).replace(/[^A-Za-z0-9]/g, '')
    const id = `af_${hash.slice(-16)}`
    const asset = toAirfoilAsset(imported.geometry, {
      id, name: imported.filename.replace(/\.[^.]+$/, ''), source: imported.source,
      license: { name: license }, sourceUri: sourceUri || imported.filename,
    })
    const existing = snap.document.airfoils?.[id]
    const commands = [
      {
        type: existing ? 'airfoil.replace' : 'airfoil.register',
        payload: existing ? { airfoilId: id, airfoil: asset, componentId } : { airfoil: asset, componentId },
      },
    ]
    const result = store.run(commands, '导入翼型')
    if (result?.ok) {
      setImported(null)
      setLicense('')
      setSourceUri('')
    } else if (result?.error?.message) {
      setError(result.error.message)
    }
  }

  const generateNaca = (): void => {
    setError('')
    try {
      const params = parseNaca4Code(nacaCode)
      const geometry = generateNaca4(params)
      const id = `af_${'0'.repeat(22)}${params.code}`
      const asset = toAirfoilAsset(geometry, {
        id,
        name: `NACA ${params.code}`,
        source: 'naca4',
        license: NACA4_LICENSE,
        sourceUri: `naca4:${params.code}`,
        generator: { kind: 'naca4', m: params.m, p: params.p, t: params.t },
      })
      const existing = snap.document.airfoils?.[id]
      const result = store.run([{
        type: existing ? 'airfoil.replace' : 'airfoil.register',
        payload: existing ? { airfoilId: id, airfoil: asset, componentId } : { airfoil: asset, componentId },
      }], `生成 NACA ${params.code}`)
      if (result?.ok) {
        setNacaCode(params.code)
        openSketch()
      } else if (result?.error?.message) {
        setError(result.error.message)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'NACA 翼型生成失败')
    }
  }

  return (
    <div style={{ borderBottom: `1px solid ${COLORS.border}`, padding: SPACE.md }}>
      <input ref={fileRef} type="file" accept=".dat,.txt,.af" style={{ display: 'none' }} onChange={event => void readFile(event)} />
      <input ref={planRef} type="file" accept=".dxf,.svg,.CATDrawing" style={{ display: 'none' }} onChange={event => void readPlanFile(event)} />
      <div style={{ display: 'flex', gap: SPACE.xs, marginBottom: SPACE.sm }}>
        <input aria-label="NACA 四位翼型" value={nacaCode} placeholder="如 2412" inputMode="numeric" onChange={event => setNacaCode(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') generateNaca() }} style={{ ...inputStyle, width: 150 }} />
        <Btn label="生成并使用" tone="accent" onClick={generateNaca} />
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: SPACE.xs }}>
        <Btn label="导入翼型" onClick={() => fileRef.current?.click()} />
        <Btn label="导入平面轮廓" title="导入 DXF / SVG，单位 mm" onClick={() => planRef.current?.click()} />
        <Btn label="编辑平面形状" onClick={() => { if (sketchOpen) setSketchOpen(false); else openSketch() }} active={sketchOpen} />
      </div>
      {imported ? (
        <div style={{ marginTop: SPACE.md, display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
          <AirfoilPreview geometry={imported.geometry} />
          <input aria-label="来源" value={sourceUri} onChange={event => setSourceUri(event.target.value)} style={inputStyle} />
          <select aria-label="许可" value={license} onChange={event => setLicense(event.target.value)} style={inputStyle}>
            <option value="">选择许可</option>
            <option value="项目自有">项目自有</option>
            <option value="CC0-1.0">CC0-1.0</option>
            <option value="CC-BY-4.0">CC-BY-4.0（需署名）</option>
            <option value="仅内部使用">仅内部使用</option>
          </select>
          <div style={{ display: 'flex', gap: SPACE.xs, justifyContent: 'flex-end' }}>
            <Btn label="取消" onClick={() => setImported(null)} />
            <Btn label="入库并使用" tone="accent" disabled={!license} onClick={applyImport} />
          </div>
        </div>
      ) : null}
      {error ? <div style={{ marginTop: SPACE.sm, font: FONT.body, color: COLORS.error }}>{error}</div> : null}
      {sketchOpen ? <ToolErrorBoundary key={sketchRevision} label="翼面草图数据无法读取"><WingSketch componentId={componentId} initialSections={pendingPlan?.sections} initialOutline={pendingPlan?.outline} onClose={() => setSketchOpen(false)} /></ToolErrorBoundary> : null}
    </div>
  )
}

function AirfoilPreview({ geometry }: { geometry: AirfoilGeometry }): ReactNode {
  const points = [...geometry.upper, ...[...geometry.lower].reverse()]
  const ys = points.map(point => point[1])
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const scale = Math.min(260, 90 / Math.max(maxY - minY, 0.01))
  const offsetY = 60 + (maxY + minY) * scale / 2
  const path = points.map(point => `${20 + point[0] * scale},${offsetY - point[1] * scale}`).join(' ')
  return (
    <svg aria-label="翼型预览" viewBox="0 0 300 120" style={{ width: '100%', height: 110, background: COLORS.bg, border: `1px solid ${COLORS.border}` }}>
      <polygon points={path} fill={COLORS.selectionFill} stroke={COLORS.accent} strokeWidth={1.5} />
    </svg>
  )
}
