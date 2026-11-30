/** 自研低阶混合求解器面板：工况、图层、载荷和收敛历史。 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditor, useEditorStore } from '../hooks/useEditor'
import { Btn, PanelTitle } from './common'
import { AeroViewport, type AeroLayers } from './AeroViewport'
import { AERO_COLORBAR_BACKGROUND } from './aeroColors'
import { parseAirfoilPolarFile } from '../aero/polar-file'
import type { AeroAirfoilPolarData, AeroResultData, AeroWorkspaceSetup } from '../ports'
import { COLORS, FONT, SPACE } from '../styles/tokens'

const SEA_LEVEL_CONDITIONS = {
  speedMps: 15,
  angleOfAttackDeg: 2,
  temperatureC: 15,
  pressureKpa: 101.325,
} as const
const SPECIFIC_GAS_CONSTANT_AIR = 287.05287

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function NumberField(props: {
  label: string
  value: number
  unit: string
  min: number
  max: number
  step: number
  disabled?: boolean
  onChange: (value: number) => void
}): ReactNode {
  const { label, value, unit, min, max, step, disabled, onChange } = props
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, font: FONT.body }}>
      <span style={{ flex: '1 1 auto' }}>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next)) onChange(next)
        }}
        onBlur={() => onChange(clamp(value, min, max))}
        style={{ width: 88 }}
      />
      <span style={{ width: 38, color: COLORS.textDim, font: FONT.aux }}>{unit}</span>
    </label>
  )
}

function ResidualChart({ history }: { history: number[] }): ReactNode {
  if (history.length === 0) return null
  const logs = history.map((value) => Math.log10(Math.max(value, 1e-8)))
  const min = Math.min(...logs)
  const max = Math.max(...logs)
  const points = logs.map((value, index) => {
    const x = 6 + 224 * index / Math.max(1, logs.length - 1)
    const y = 58 - 48 * (value - min) / Math.max(max - min, 1e-9)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
  return (
    <div>
      <div style={{ font: FONT.aux, color: COLORS.textDim }}>拉力残差（对数坐标）</div>
      <svg viewBox="0 0 236 66" width="100%" height="66" role="img" aria-label="耦合残差曲线">
        <line x1="6" y1="58" x2="230" y2="58" stroke={COLORS.border} />
        <polyline points={points} fill="none" stroke={COLORS.accent} strokeWidth="1.8" />
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', font: FONT.aux, color: COLORS.textFaint }}>
        <span>1</span><span>{history.length} 次</span>
      </div>
    </div>
  )
}

function robustCpRange(result: AeroResultData | null): { min: number; max: number } {
  if (!result || result.bodyPanels.length === 0) return { min: -1.25, max: 1 }
  const values = result.bodyPanels.map((panel) => panel.cp).sort((a, b) => a - b)
  const min = values[Math.floor((values.length - 1) * 0.05)]
  const max = values[Math.floor((values.length - 1) * 0.95)]
  return max - min > 1e-6 ? { min, max } : { min: min - 0.5, max: max + 0.5 }
}

function robustWingClRange(result: AeroResultData | null): number {
  if (!result || result.wingPanels.length === 0) return 0.5
  const values = result.wingPanels.map((panel) => Math.abs(panel.sectionCl)).sort((a, b) => a - b)
  return Math.max(0.05, values[Math.floor((values.length - 1) * 0.95)])
}

export function AeroLab(): ReactNode {
  const store = useEditorStore()
  const snap = useEditor()
  const workspace = store.ports.aeroWorkspace
  const shared = useSyncExternalStore(workspace ? workspace.subscribe : () => () => undefined, () => workspace?.getSnapshot() ?? null)
  const [localResult, setResult] = useState<AeroResultData | null>(null)
  const [localBusy, setBusy] = useState(false)
  const [localError, setError] = useState<string | null>(null)
  const [localRpm, localSetRpm] = useState(6000)
  const [localSpanwise, localSetSpanwise] = useState(6)
  const [localChordwise, localSetChordwise] = useState(3)
  const [localMeshQuality, localSetMeshQuality] = useState<'low' | 'medium' | 'high'>('low')
  const [localSolverMode, localSetSolverMode] = useState<'hybrid' | 'panel3d' | 'panel3d-lifting'>('hybrid')
  const [localUsePolars, localSetUsePolars] = useState(true)
  const [localNCrit, localSetNCrit] = useState(9)
  const [localPolars, localSetPolars] = useState<Record<string, AeroAirfoilPolarData> | null>(null)
  const [localPolarNotice, localSetPolarNotice] = useState<string | null>(null)
  const [localSpeed, localSetSpeed] = useState<number>(SEA_LEVEL_CONDITIONS.speedMps)
  const [localAlpha, localSetAlpha] = useState<number>(SEA_LEVEL_CONDITIONS.angleOfAttackDeg)
  const [localTemperature, localSetTemperature] = useState<number>(SEA_LEVEL_CONDITIONS.temperatureC)
  const [localPressure, localSetPressure] = useState<number>(SEA_LEVEL_CONDITIONS.pressureKpa)
  const updateSetup = (patch: Partial<AeroWorkspaceSetup>): void => { if (workspace) workspace.setSetup(patch) }
  const rpm = shared?.setup.rpm ?? localRpm
  const spanwisePanels = shared?.setup.spanwisePanels ?? localSpanwise
  const chordwisePanels = shared?.setup.chordwisePanels ?? localChordwise
  const meshQuality = shared?.setup.meshQuality ?? localMeshQuality
  const solverMode = shared?.setup.solverMode ?? localSolverMode
  const useAirfoilPolars = shared?.setup.useAirfoilPolars ?? localUsePolars
  const polarNCrit = shared?.setup.polarNCrit ?? localNCrit
  const speedMps = shared?.setup.speedMps ?? localSpeed
  const angleOfAttackDeg = shared?.setup.angleOfAttackDeg ?? localAlpha
  const temperatureC = shared?.setup.temperatureC ?? localTemperature
  const pressureKpa = shared?.setup.pressureKpa ?? localPressure
  const result = shared?.result ?? localResult
  const busy = shared?.busy ?? localBusy
  const error = localError ?? shared?.error ?? null
  const loadedPolars = shared?.loadedPolars ?? localPolars
  const polarNotice = shared?.polarNotice ?? localPolarNotice
  const setRpm = (value: number): void => workspace ? updateSetup({ rpm: value }) : localSetRpm(value)
  const setSpanwisePanels = (value: number): void => workspace ? updateSetup({ spanwisePanels: value }) : localSetSpanwise(value)
  const setChordwisePanels = (value: number): void => workspace ? updateSetup({ chordwisePanels: value }) : localSetChordwise(value)
  const setMeshQuality = (value: 'low' | 'medium' | 'high'): void => workspace ? updateSetup({ meshQuality: value }) : localSetMeshQuality(value)
  const setSolverMode = (value: 'hybrid' | 'panel3d' | 'panel3d-lifting'): void => workspace ? updateSetup({ solverMode: value }) : localSetSolverMode(value)
  const setUseAirfoilPolars = (value: boolean): void => workspace ? updateSetup({ useAirfoilPolars: value }) : localSetUsePolars(value)
  const setPolarNCrit = (value: number): void => workspace ? updateSetup({ polarNCrit: value }) : localSetNCrit(value)
  const setSpeedMps = (value: number): void => workspace ? updateSetup({ speedMps: value }) : localSetSpeed(value)
  const setAngleOfAttackDeg = (value: number): void => workspace ? updateSetup({ angleOfAttackDeg: value }) : localSetAlpha(value)
  const setTemperatureC = (value: number): void => workspace ? updateSetup({ temperatureC: value }) : localSetTemperature(value)
  const setPressureKpa = (value: number): void => workspace ? updateSetup({ pressureKpa: value }) : localSetPressure(value)
  const polarFileRef = useRef<HTMLInputElement | null>(null)
  const [layers, setLayers] = useState<AeroLayers>({ bodyCp: true, wingLift: true, filaments: true, downwash: true, wakes: true })
  const toggle = (key: keyof AeroLayers): void => setLayers((current) => ({ ...current, [key]: !current[key] }))
  const cpRange = robustCpRange(result)
  const wingClRange = robustWingClRange(result)
  const hasExtremeCp = result?.bodyPanels.some((panel) => Math.abs(panel.cp) > 3) ?? false
  const density = pressureKpa * 1000 / (SPECIFIC_GAS_CONSTANT_AIR * (temperatureC + 273.15))

  useEffect(() => {
    if (workspace) workspace.setLoadedPolars(null, null)
    else { localSetPolars(null); localSetPolarNotice(null) }
  }, [snap.document, workspace])

  const loadPolarFile = async (file: File): Promise<void> => {
    if (file.size > 20 * 1024 * 1024) {
      setError('极曲线文件超过 20 MB，请检查文件内容')
      return
    }
    try {
      const loaded = parseAirfoilPolarFile(await file.text(), snap.document)
      const notice = `已载入 ${Object.keys(loaded.polars).length} 个翼型的保存曲线${loaded.warnings.length ? `；${loaded.warnings.join('；')}` : ''}`
      if (workspace) workspace.setLoadedPolars(loaded.polars, notice)
      else { localSetPolars(loaded.polars); localSetPolarNotice(notice) }
      setError(null)
    } catch (reason) {
      if (workspace) workspace.setLoadedPolars(null, null)
      else localSetPolars(null)
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const useSeaLevelConditions = (): void => {
    setSpeedMps(SEA_LEVEL_CONDITIONS.speedMps)
    setAngleOfAttackDeg(SEA_LEVEL_CONDITIONS.angleOfAttackDeg)
    setTemperatureC(SEA_LEVEL_CONDITIONS.temperatureC)
    setPressureKpa(SEA_LEVEL_CONDITIONS.pressureKpa)
    setError(null)
  }

  const run = async (): Promise<void> => {
    if (workspace) {
      setError(null)
      try { await workspace.run(snap.document) }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
      return
    }
    const port = store.ports.aero
    if (!port) {
      setError('当前环境未接入自研混合求解器')
      return
    }
    const needsAirfoilData = solverMode !== 'panel3d' || Object.values(snap.document.components).some(component => component.type === 'rot' || component.type === 'prop')
    if (useAirfoilPolars && needsAirfoilData && Object.keys(snap.document.airfoils ?? {}).length === 0) {
      setError('当前项目没有翼型数据。请先在翼面参数中选择 NACA 翼型，或关闭“翼型弯度＋XFOIL 极曲线”进行无黏对照。')
      return
    }
    if (speedMps < 0.1 || speedMps > 100) {
      setError('来流速度应在 0.1～100 m/s 之间')
      return
    }
    if (angleOfAttackDeg < -20 || angleOfAttackDeg > 20) {
      setError('攻角应在 −20°～20° 之间；大攻角分离不在当前模型适用范围内')
      return
    }
    if (temperatureC <= -273.15 || pressureKpa <= 0 || !Number.isFinite(density) || density <= 0) {
      setError('请检查空气温度和气压，二者必须能换算出正的空气密度')
      return
    }
    setBusy(true); setError(null)
    try {
      const rotorRpm: Record<string, number> = {}
      for (const component of Object.values(snap.document.components)) {
        if (component.type === 'rot' || component.type === 'prop') rotorRpm[component.id] = rpm
      }
      const next = await port.run(snap.document, {
        freestream: [-speedMps, 0, 0], angleOfAttackDeg, density,
        spanwisePanels: Math.round(clamp(spanwisePanels, 2, 48)),
        chordwisePanels: Math.round(clamp(chordwisePanels, 1, 24)),
        meshQuality, solverMode, useAirfoilPolars, polarNCrit,
        ...(loadedPolars ? { airfoilPolars: loadedPolars } : {}),
        rotorRpm, maxIterations: 20, relaxation: 0.4, tolerance: 1e-3,
      })
      setResult(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: COLORS.panel, border: `1px solid ${COLORS.borderStrong}`, borderRadius: 8, overflow: 'hidden', boxShadow: '0 12px 40px rgba(32,41,50,.16)' }}>
      <PanelTitle right={<Btn label="关闭" subtle onClick={() => store.setPanels({ aeroOpen: false })} />}>混合求解器</PanelTitle>
      <div style={{ display: 'flex', flex: '1 1 auto', minHeight: 0 }}>
        <div style={{ width: 310, flex: '0 0 310px', padding: SPACE.md, borderRight: `1px solid ${COLORS.border}`, overflowY: 'auto' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.md }}>
            <div style={{ borderBottom: `1px solid ${COLORS.border}`, paddingBottom: SPACE.sm }}>
              <div style={{ font: FONT.body, fontWeight: 600, marginBottom: SPACE.sm }}>计算工况</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
                <NumberField label="来流速度" value={speedMps} unit="m/s" min={0.1} max={100} step={1} onChange={setSpeedMps} />
                <NumberField label="攻角（−20～20）" value={angleOfAttackDeg} unit="deg" min={-20} max={20} step={0.5} onChange={setAngleOfAttackDeg} />
                <NumberField label="旋翼转速" value={rpm} unit="RPM" min={100} max={100000} step={500} onChange={(value) => setRpm(clamp(value, 100, 100000))} />
              </div>
            </div>
            <div style={{ borderBottom: `1px solid ${COLORS.border}`, paddingBottom: SPACE.sm }}>
              <div style={{ font: FONT.body, fontWeight: 600, marginBottom: SPACE.sm }}>求解网格</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, font: FONT.body }}>
                  <span style={{ flex: '1 1 auto' }}>求解模式</span>
                  <select value={solverMode} onChange={(event) => setSolverMode(event.target.value as 'hybrid' | 'panel3d' | 'panel3d-lifting')}>
                    <option value="hybrid">混合快速（VLM＋实体）</option>
                    <option value="panel3d-lifting">全三维升力（涡环＋尾缘尾迹）</option>
                    <option value="panel3d">全三维面元（非升力绕流）</option>
                  </select>
                </label>
                <NumberField label="VLM 弦向 X" value={chordwisePanels} unit="格" min={1} max={24} step={1} disabled={solverMode === 'panel3d'} onChange={(value) => setChordwisePanels(Math.round(clamp(value, 1, 24)))} />
                <NumberField label="VLM 展向 Y" value={spanwisePanels} unit="格" min={2} max={48} step={1} disabled={solverMode === 'panel3d'} onChange={(value) => setSpanwisePanels(Math.round(clamp(value, 2, 48)))} />
                <label style={{ display: 'flex', alignItems: 'center', gap: SPACE.sm, font: FONT.body }}>
                  <span style={{ flex: '1 1 auto' }}>实体面元精度</span>
                  <select value={meshQuality} onChange={(event) => setMeshQuality(event.target.value as 'low' | 'medium' | 'high')}>
                    <option value="low">低（快速）</option>
                    <option value="medium">中（细分）</option>
                    <option value="high">高（最终网格）</option>
                  </select>
                </label>
                <div style={{ font: FONT.aux, color: COLORS.textFaint }}>
                  中／高精度会显著增加联立矩阵规模和求解时间；精细显示网格始终独立保留。
                </div>
                {solverMode === 'panel3d' ? (
                  <div style={{ font: FONT.aux, color: COLORS.warning, lineHeight: 1.5 }}>
                    所有非旋翼网格统一进入源面元，不需要翼面极曲线；旋翼如参与仍按 BEM 调用其翼型曲线。
                  </div>
                ) : null}
                {solverMode === 'panel3d-lifting' ? (
                  <div style={{ font: FONT.aux, color: COLORS.warning, lineHeight: 1.5 }}>
                    涡环＋显式尾缘刚性尾迹，旋翼仍只用 BEM；翼面 Cp、自由尾迹和实验精度尚未验证。
                  </div>
                ) : null}
                <label style={{ display: 'flex', gap: SPACE.sm, alignItems: 'center', font: FONT.body }}>
                  <input type="checkbox" disabled={solverMode === 'panel3d'} checked={useAirfoilPolars} onChange={() => setUseAirfoilPolars(!useAirfoilPolars)} />
                  翼型弯度＋XFOIL 极曲线{solverMode === 'panel3d' ? '（仅旋翼使用）' : ''}
                </label>
                {useAirfoilPolars ? <NumberField label="转捩 Ncrit" value={polarNCrit} unit="" min={1} max={15} step={1} onChange={(value) => setPolarNCrit(clamp(value, 1, 15))} /> : null}
                {useAirfoilPolars ? (
                  <>
                    <input
                      ref={polarFileRef} type="file" accept=".json" style={{ display: 'none' }}
                      onChange={event => {
                        const file = event.currentTarget.files?.[0]
                        if (file) void loadPolarFile(file)
                        event.currentTarget.value = ''
                      }}
                    />
                    <div style={{ display: 'flex', gap: SPACE.xs }}>
                      <Btn label="载入曲线" onClick={() => polarFileRef.current?.click()} />
                      <Btn
                        label="保存曲线" disabled={!result?.airfoilPolars && !loadedPolars}
                        onClick={() => void store.exportDesignData('airfoil-polars-json', result?.airfoilPolars ?? loadedPolars ?? undefined)}
                      />
                    </div>
                    {polarNotice ? <div style={{ font: FONT.aux, color: COLORS.textDim }}>{polarNotice}</div> : null}
                  </>
                ) : null}
              </div>
            </div>
            <div style={{ borderBottom: `1px solid ${COLORS.border}`, paddingBottom: SPACE.sm }}>
              <div style={{ font: FONT.body, fontWeight: 600, marginBottom: SPACE.sm }}>空气参数</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
                <NumberField label="温度" value={temperatureC} unit="℃" min={-100} max={100} step={0.5} onChange={setTemperatureC} />
                <NumberField label="气压" value={pressureKpa} unit="kPa" min={1} max={120} step={0.1} onChange={setPressureKpa} />
                <div style={{ font: FONT.aux, color: COLORS.textDim }}>
                  理想气体换算密度：{Number.isFinite(density) && density > 0 ? density.toFixed(4) : '无效'} kg/m³
                </div>
                <Btn label="使用低空海平面默认工况" subtle onClick={useSeaLevelConditions} />
                <div style={{ font: FONT.aux, color: COLORS.textFaint }}>15 m/s · 攻角 2° · 15 ℃ · 101.325 kPa</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: SPACE.xs }}>
              <Btn label={busy ? shared?.stage === 'polars' ? '生成翼型曲线…' : shared?.stage === 'visualize' ? '生成云图…' : '正在求解…' : '运行混合求解'} tone="accent" disabled={busy} onClick={() => { void run() }} />
              {busy && workspace ? <Btn label="取消" tone="danger" onClick={() => workspace.cancel()} /> : null}
            </div>
            {error ? <div style={{ color: COLORS.error, font: FONT.body, overflowWrap: 'anywhere' }}>{error}</div> : null}
            <div style={{ borderTop: `1px solid ${COLORS.border}`, paddingTop: SPACE.sm }}>
              {([
                ['bodyCp', '机身／涵道 Cp 云图'],
                ['wingLift', '翼面局部升力'],
                ['filaments', '马蹄涡与尾迹'],
                ['downwash', '诱导速度矢量（翼面近场）'],
                ['wakes', '旋翼／涵道连续滑流'],
              ] as [keyof AeroLayers, string][]).map(([key, label]) => (
                <label key={key} style={{ display: 'flex', gap: SPACE.sm, alignItems: 'center', font: FONT.body, lineHeight: 1.8 }}>
                  <input type="checkbox" checked={layers[key]} onChange={() => toggle(key)} />{label}
                </label>
              ))}
            </div>
            <div>
              <div style={{ font: FONT.aux, color: COLORS.textDim }}>实体 Cp</div>
              <div style={{ height: 10, borderRadius: 2, background: AERO_COLORBAR_BACKGROUND }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', font: FONT.aux }}>
                <span>{cpRange.min.toFixed(2)}</span><span>{((cpRange.min + cpRange.max) / 2).toFixed(2)}</span><span>{cpRange.max.toFixed(2)}</span>
              </div>
              <div style={{ font: FONT.aux, color: COLORS.textDim, marginTop: SPACE.sm }}>翼面 sectionCl</div>
              <div style={{ height: 10, borderRadius: 2, background: AERO_COLORBAR_BACKGROUND }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', font: FONT.aux }}>
                <span>{(-wingClRange).toFixed(3)}</span><span>0</span><span>{wingClRange.toFixed(3)}</span>
              </div>
            </div>
            {hasExtremeCp ? <div style={{ font: FONT.aux, color: COLORS.warning, lineHeight: 1.5 }}>检测到 |Cp|＞3 的尖边／近场奇异；极值仅用于诊断，不代表真实压力。</div> : null}
            {result ? (
              <div style={{ font: FONT.numeric, color: COLORS.text, lineHeight: 1.75, borderTop: `1px solid ${COLORS.border}`, paddingTop: SPACE.sm }}>
                <div>工况：{result.conditions.speed.toFixed(1)} m/s · α {result.conditions.angleOfAttackDeg.toFixed(1)}° · ρ {result.conditions.density.toFixed(4)}</div>
                <div>模式：{result.conditions.solverMode === 'panel3d' ? '全三维非升力绕流' : result.conditions.solverMode === 'panel3d-lifting' ? '全三维涡环升力（实验）' : '混合快速'}</div>
                <div>VLM：{result.wingPanels.length} 格 · 实体：{result.bodyPanels.length} 格</div>
                <div>显示网格：{Math.round(result.displayMeshes.reduce((sum, mesh) => sum + mesh.indices.length / 3, 0)).toLocaleString()} 三角形</div>
                <div>CL：{result.conditions.solverMode === 'panel3d' ? '不适用（无尾缘环量模型）' : result.summary.cl.toFixed(5)}</div>
                <div>升力：{result.summary.lift.toFixed(3)} N</div>
                {result.summary.profileDrag !== undefined ? (
                  <>
                    <div>翼型阻力：{result.summary.profileDrag.toFixed(3)} N</div>
                    <div>失速面元：{result.summary.stalledPanels ?? 0} · 缺数据面元：{result.summary.polarMissingPanels ?? 0}</div>
                  </>
                ) : null}
                <div>实体 Cp：{result.summary.bodyCpMin.toFixed(3)} ～ {result.summary.bodyCpMax.toFixed(3)}</div>
                <div>边界残差：{result.summary.maxNormalResidual.toExponential(2)}</div>
                <div>迭代：{result.iterations} 次 · {result.converged ? '已收敛' : '未收敛'}</div>
                {result.rotorModels.filter(model => model.result).map(model => (
                  <div key={model.componentId}>{model.name}：拉力 {model.result!.thrust.toFixed(3)} N · 功率 {model.result!.power.toFixed(1)} W</div>
                ))}
              </div>
            ) : null}
            {result ? <ResidualChart history={result.residualHistory} /> : null}
            {result && [...result.warnings]
              .sort((a, b) => Number(!/失速|负拉力|负功率|缺数据|失败|异常/.test(a)) - Number(!/失速|负拉力|负功率|缺数据|失败|异常/.test(b)))
              .slice(0, 4).map((warning, index) => (
              <div key={index} style={{ font: FONT.aux, color: COLORS.warning, lineHeight: 1.5 }}>{warning}</div>
            ))}
          </div>
        </div>
        {result ? <AeroViewport result={result} layers={layers} cpRange={cpRange} wingClRange={wingClRange} /> : (
          <div style={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', color: COLORS.textDim, padding: SPACE.xl, textAlign: 'center' }}>
            设置工况后运行混合求解。这里将显示 Cp 云图、翼面环量、下洗、马蹄涡和旋翼滑流。
          </div>
        )}
      </div>
    </div>
  )
}
